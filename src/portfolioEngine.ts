import {
  buildNonRepaintingMtfAlignment,
  compileStrategyFunction,
  floorToStep,
  runBacktestSync,
  TIMEFRAME_MS,
} from './backtestEngine';
import { INDICATORS } from './indicators';
import type {
  AssetBreakdownRow,
  BacktestConfig,
  BacktestMetrics,
  BuyOptions,
  Candle,
  EntryPriorityMode,
  EquityPoint,
  ExchangeSymbolRules,
  ExecutionMarker,
  ExitReason,
  MtfContextView,
  PortfolioAllocationMode,
  PortfolioBacktestResult,
  PortfolioSymbolChartData,
  PositionSnapshot,
  SellOptions,
  SeriesView,
  StrategyContext,
  Timeframe,
  Trade,
} from './types';
import { sliceInSampleMtfCandles } from './utils/splitValidation';

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

export interface SymbolMarketData {
  symbol: string;
  candles: readonly Candle[];
  exchangeRules: ExchangeSymbolRules;
  mtfCandles?: Partial<Record<Timeframe, readonly Candle[]>>;
}

export interface RunPortfolioBacktestParams {
  config: BacktestConfig;
  assets: readonly SymbolMarketData[];
  compiledCode: string;
  /**
   * Optional UTC openTime (ms). Bars with openTime < tradeStartTimestamp warm up indicators
   * and MTF series cleanly; cash, positions, per-symbol state, trades, and equity start
   * strictly from openTime >= tradeStartTimestamp.
   */
  tradeStartTimestamp?: number;
}

/**
 * Builds a deduplicated, chronologically sorted UTC openTime timeline across all assets.
 */
export function buildUnifiedTimeline(assets: readonly SymbolMarketData[]): number[] {
  const tsSet = new Set<number>();
  for (const asset of assets) {
    for (let i = 0; i < asset.candles.length; i++) {
      tsSet.add(asset.candles[i].openTime);
    }
  }
  return Array.from(tsSet).sort((a, b) => a - b);
}

/**
 * Strictly clips every symbol's base and MTF candles so no data at or after splitTimestamp
 * can ever enter the In-Sample portfolio simulation (zero leakage).
 */
export function sliceInSamplePortfolioAssets(
  assets: readonly SymbolMarketData[],
  splitTimestamp: number
): SymbolMarketData[] {
  const isCutoffCloseTime = splitTimestamp - 1;
  return assets.map((asset) => {
    const isBase = asset.candles.filter((c) => c.openTime < splitTimestamp);
    const maxBaseClose =
      isBase.length > 0 ? Math.min(isCutoffCloseTime, isBase[isBase.length - 1].closeTime) : isCutoffCloseTime;
    const isMtf = asset.mtfCandles
      ? sliceInSampleMtfCandles(asset.mtfCandles, maxBaseClose)
      : {};
    return {
      symbol: asset.symbol,
      candles: isBase,
      exchangeRules: asset.exchangeRules,
      mtfCandles: isMtf,
    };
  });
}

/**
 * Computes a strictly causal, zero-look-ahead entry priority score using ONLY closed bar
 * `closedBarIdx` and earlier bars (`<= closedBarIdx`). Never reads bar `closedBarIdx + 1`.
 */
export function computeEntryPriorityScore(
  candles: readonly Candle[],
  closedBarIdx: number,
  volumeSma20: readonly number[],
  atr14: readonly number[],
  mode: EntryPriorityMode
): number {
  if (closedBarIdx < 0 || closedBarIdx >= candles.length) {
    return Number.NEGATIVE_INFINITY;
  }

  const prevVol = candles[closedBarIdx].volume;
  const smaVol = volumeSma20[closedBarIdx];
  const relVol =
    Number.isFinite(smaVol) && smaVol > 0 && Number.isFinite(prevVol) ? prevVol / smaVol : null;

  if (mode === 'relative_volume') {
    return relVol !== null ? relVol : -1;
  }

  if (closedBarIdx < 20) {
    return Number.NEGATIVE_INFINITY;
  }

  const cNow = candles[closedBarIdx].close;
  const cPrev20 = candles[closedBarIdx - 20].close;
  if (!Number.isFinite(cNow) || cNow <= 0 || !Number.isFinite(cPrev20) || cPrev20 <= 0) {
    return Number.NEGATIVE_INFINITY;
  }

  const ret20 = (cNow - cPrev20) / cPrev20;

  if (mode === 'risk_adjusted') {
    const atrVal = atr14[closedBarIdx];
    if (!Number.isFinite(atrVal) || atrVal <= 0) {
      return Number.NEGATIVE_INFINITY;
    }
    const atrPct = atrVal / cNow;
    return atrPct > 0 ? ret20 / atrPct : Number.NEGATIVE_INFINITY;
  }

  // Default: 'trend_efficiency'
  // 20-bar normalized return * Kaufman Efficiency Ratio (20 bars) * bounded relative volume boost
  const netMove = Math.abs(cNow - cPrev20);
  let pathLen = 0;
  for (let k = closedBarIdx - 19; k <= closedBarIdx; k++) {
    pathLen += Math.abs(candles[k].close - candles[k - 1].close);
  }
  const efficiencyRatio = pathLen > 0 ? netMove / pathLen : 0;
  const volBoost = relVol !== null ? Math.min(2, Math.max(0.5, relVol)) : 1;
  return ret20 * efficiencyRatio * volBoost;
}

function createBoundedArrayView<T>(arr: readonly T[], getLimit: () => number): readonly T[] {
  return new Proxy(arr, {
    get(target, prop, receiver) {
      if (prop === 'length') {
        return getLimit() + 1;
      }
      if (typeof prop === 'string') {
        const idx = Number(prop);
        if (Number.isInteger(idx) && idx >= 0 && String(idx) === prop) {
          return idx <= getLimit() ? target[idx] : undefined;
        }
      }
      if (prop === 'slice') {
        return (start?: number, end?: number) => {
          const maxLen = getLimit() + 1;
          const clampedEnd =
            end === undefined ? maxLen : Math.min(end < 0 ? maxLen + end : end, maxLen);
          const clampedStart =
            start === undefined ? 0 : start < 0 ? Math.max(0, maxLen + start) : start;
          return target.slice(clampedStart, clampedEnd);
        };
      }
      if (prop === 'at') {
        return (index: number) => {
          const maxLen = getLimit() + 1;
          const resolved = index < 0 ? maxLen + index : index;
          return resolved >= 0 && resolved < maxLen ? target[resolved] : undefined;
        };
      }
      if (prop === Symbol.iterator) {
        return function* () {
          const maxLen = getLimit() + 1;
          for (let k = 0; k < maxLen; k++) yield target[k];
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

function buildSeriesData(candles: readonly Candle[]): SeriesView {
  const n = candles.length;
  const opens = new Array<number>(n);
  const highs = new Array<number>(n);
  const lows = new Array<number>(n);
  const closes = new Array<number>(n);
  const volumes = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const c = candles[i];
    opens[i] = c.open;
    highs[i] = c.high;
    lows[i] = c.low;
    closes[i] = c.close;
    volumes[i] = c.volume;
  }
  return { candles, opens, highs, lows, closes, volumes };
}

interface PendingOrder {
  type: 'BUY' | 'SELL';
  buyOptions?: BuyOptions;
  sellOptions?: SellOptions;
}

interface PositionInternal {
  qty: number;
  avgRawEntryPrice: number;
  avgEntryPrice: number;
  totalEntryCostUsd: number;
  totalEntryFeesAndSlippageUsd: number;
  entryIndex: number;
  entryTime: number;
  stopLoss: number | null;
  takeProfit: number | null;
  trailingStopPct: number | null;
  trailingStopOffset: number | null;
  highestSinceEntry: number;
  entriesCount: number;
}

interface PreparedMtf {
  fullSeries: SeriesView;
  alignment: Int32Array;
  cache: Map<string, unknown>;
  currentHtfIndex: number;
  boundedCandles: readonly Candle[];
  boundedOpens: readonly number[];
  boundedHighs: readonly number[];
  boundedLows: readonly number[];
  boundedCloses: readonly number[];
  boundedVolumes: readonly number[];
}

interface AssetRuntime {
  symbol: string;
  candles: readonly Candle[];
  exchangeRules: ExchangeSymbolRules;
  stepSize: number;
  minNotional: number;
  timeToIndex: Map<number, number>;
  baseSeriesFull: SeriesView;
  volumeSma20: number[];
  atr14: number[];
  currentBarIndex: number;
  hasCandleThisBar: boolean;
  currentCandle: Candle | null;
  boundedCandles: readonly Candle[];
  boundedOpens: readonly number[];
  boundedHighs: readonly number[];
  boundedLows: readonly number[];
  boundedCloses: readonly number[];
  boundedVolumes: readonly number[];
  baseIndicatorCache: Map<string, unknown>;
  mtfPrepared: Map<Timeframe, PreparedMtf>;
  pos: PositionInternal;
  orderQueue: { next: PendingOrder | null };
  strategyState: Record<string, unknown>;
  lastKnownPrice: number;
  firstActiveCandleIdx: number;
  lastActiveCandleIdx: number;
  bhFirstOpen: number;
  bhLastClose: number;
  bhHasStarted: boolean;
  trades: Trade[];
  markers: ExecutionMarker[];
  feesAndSlippagePaid: number;
}

function createEmptyPosition(): PositionInternal {
  return {
    qty: 0,
    avgRawEntryPrice: 0,
    avgEntryPrice: 0,
    totalEntryCostUsd: 0,
    totalEntryFeesAndSlippageUsd: 0,
    entryIndex: -1,
    entryTime: 0,
    stopLoss: null,
    takeProfit: null,
    trailingStopPct: null,
    trailingStopOffset: null,
    highestSinceEntry: 0,
    entriesCount: 0,
  };
}

function resetPosition(pos: PositionInternal) {
  pos.qty = 0;
  pos.avgRawEntryPrice = 0;
  pos.avgEntryPrice = 0;
  pos.totalEntryCostUsd = 0;
  pos.totalEntryFeesAndSlippageUsd = 0;
  pos.entryIndex = -1;
  pos.entryTime = 0;
  pos.stopLoss = null;
  pos.takeProfit = null;
  pos.trailingStopPct = null;
  pos.trailingStopOffset = null;
  pos.highestSinceEntry = 0;
  pos.entriesCount = 0;
}

function getActiveTrailingStopLevel(pos: PositionInternal): number | null {
  let trailLevel: number | null = null;
  if (pos.trailingStopPct !== null && pos.trailingStopPct > 0) {
    trailLevel = pos.highestSinceEntry * (1 - pos.trailingStopPct / 100);
  }
  if (pos.trailingStopOffset !== null && pos.trailingStopOffset > 0) {
    const offsetLevel = pos.highestSinceEntry - pos.trailingStopOffset;
    trailLevel = trailLevel === null ? offsetLevel : Math.max(trailLevel, offsetLevel);
  }
  return trailLevel;
}

function getEffectiveStop(pos: PositionInternal): { level: number | null; reason: ExitReason } {
  const fixed = pos.stopLoss;
  const trail = getActiveTrailingStopLevel(pos);
  if (fixed !== null && trail !== null) {
    return trail >= fixed
      ? { level: trail, reason: 'Trailing Stop' }
      : { level: fixed, reason: 'Stop Loss' };
  }
  if (trail !== null) return { level: trail, reason: 'Trailing Stop' };
  if (fixed !== null) return { level: fixed, reason: 'Stop Loss' };
  return { level: null, reason: 'Stop Loss' };
}

function computeSharpeRatio(equityCurve: readonly EquityPoint[], timeframe: Timeframe): number {
  if (equityCurve.length < 2) return 0;
  const returns: number[] = [];
  for (let i = 1; i < equityCurve.length; i++) {
    const prev = equityCurve[i - 1].equity;
    const curr = equityCurve[i].equity;
    if (prev > 0) {
      returns.push((curr - prev) / prev);
    }
  }
  if (returns.length < 2) return 0;
  const mean = returns.reduce((acc, r) => acc + r, 0) / returns.length;
  let variance = 0;
  for (const r of returns) {
    const diff = r - mean;
    variance += diff * diff;
  }
  variance /= returns.length - 1;
  const stdDev = Math.sqrt(variance);
  if (stdDev <= 1e-12) return 0;
  const periodsPerYear = YEAR_MS / TIMEFRAME_MS[timeframe];
  return (mean / stdDev) * Math.sqrt(periodsPerYear);
}

function computePortfolioMetricsAndBreakdown(params: {
  initialCapital: number;
  timeframe: Timeframe;
  equityCurve: readonly EquityPoint[];
  trades: readonly Trade[];
  totalFeesAndSlippagePaid: number;
  rejectedOrders: number;
  maxDrawdownUsd: number;
  maxDrawdownPct: number;
  buyAndHoldPct: number;
  assetSummaries: ReadonlyArray<{
    symbol: string;
    trades: readonly Trade[];
    feesAndSlippageUsd: number;
    buyAndHoldPct: number;
    candlesCount: number;
  }>;
}): { metrics: BacktestMetrics; assetBreakdown: AssetBreakdownRow[] } {
  const {
    initialCapital,
    timeframe,
    equityCurve,
    trades,
    totalFeesAndSlippagePaid,
    rejectedOrders,
    maxDrawdownUsd,
    maxDrawdownPct,
    buyAndHoldPct,
    assetSummaries,
  } = params;

  const finalEquity =
    equityCurve.length > 0 ? equityCurve[equityCurve.length - 1].equity : initialCapital;
  const netProfitUsd = finalEquity - initialCapital;
  const netProfitPct = (netProfitUsd / initialCapital) * 100;

  const totalTrades = trades.length;
  let winningTrades = 0;
  let losingTrades = 0;
  let sumWins = 0;
  let sumLosses = 0;
  let totalNetPnl = 0;

  for (const t of trades) {
    totalNetPnl += t.netPnl;
    if (t.netPnl > 0) {
      winningTrades++;
      sumWins += t.netPnl;
    } else if (t.netPnl < 0) {
      losingTrades++;
      sumLosses += Math.abs(t.netPnl);
    }
  }

  const winRatePct = totalTrades > 0 ? (winningTrades / totalTrades) * 100 : 0;
  const profitFactor =
    totalTrades === 0
      ? 0
      : sumLosses === 0
        ? sumWins > 0
          ? null
          : 0
        : sumWins / sumLosses;
  const expectancyUsd = totalTrades > 0 ? totalNetPnl / totalTrades : 0;
  const avgWinUsd = winningTrades > 0 ? sumWins / winningTrades : 0;
  const avgLossUsd = losingTrades > 0 ? -sumLosses / losingTrades : 0;
  const sharpeRatio = computeSharpeRatio(equityCurve, timeframe);

  const metrics: BacktestMetrics = {
    netProfitUsd,
    netProfitPct,
    buyAndHoldPct,
    winRatePct,
    profitFactor,
    maxDrawdownPct,
    maxDrawdownUsd,
    sharpeRatio,
    expectancyUsd,
    totalTrades,
    winningTrades,
    losingTrades,
    avgWinUsd,
    avgLossUsd,
    totalFeesAndSlippageUsd: totalFeesAndSlippagePaid,
    finalEquity,
    rejectedOrders,
  };

  // Compute Per-Asset Breakdown rows
  const rawAssetNetPnls = assetSummaries.map((a) =>
    a.trades.reduce((acc, t) => acc + t.netPnl, 0)
  );
  const sumNetPnlAbs = Math.abs(rawAssetNetPnls.reduce((acc, v) => acc + v, 0));
  const sumIndividualAbs = rawAssetNetPnls.reduce((acc, v) => acc + Math.abs(v), 0);
  const shareDenom = sumNetPnlAbs > 1e-6 ? sumNetPnlAbs : sumIndividualAbs;

  const assetBreakdown: AssetBreakdownRow[] = assetSummaries.map((a, idx) => {
    const aNetPnl = rawAssetNetPnls[idx];
    let aWins = 0;
    let aLosses = 0;
    let aSumWins = 0;
    let aSumLosses = 0;
    for (const t of a.trades) {
      if (t.netPnl > 0) {
        aWins++;
        aSumWins += t.netPnl;
      } else if (t.netPnl < 0) {
        aLosses++;
        aSumLosses += Math.abs(t.netPnl);
      }
    }
    const aTradesCount = a.trades.length;
    const aWinRate = aTradesCount > 0 ? (aWins / aTradesCount) * 100 : 0;
    const aPf =
      aTradesCount === 0
        ? 0
        : aSumLosses === 0
          ? aSumWins > 0
            ? null
            : 0
          : aSumWins / aSumLosses;
    const aAvgWin = aWins > 0 ? aSumWins / aWins : 0;
    const aAvgLoss = aLosses > 0 ? -aSumLosses / aLosses : 0;
    const pnlSharePct = shareDenom > 1e-9 ? (aNetPnl / shareDenom) * 100 : 0;

    return {
      symbol: a.symbol,
      trades: aTradesCount,
      winningTrades: aWins,
      losingTrades: aLosses,
      winRatePct: aWinRate,
      netPnlUsd: aNetPnl,
      pnlSharePct,
      profitFactor: aPf,
      avgWinUsd: aAvgWin,
      avgLossUsd: aAvgLoss,
      feesAndSlippageUsd: a.feesAndSlippageUsd,
      buyAndHoldPct: a.buyAndHoldPct,
      candlesCount: a.candlesCount,
    };
  });

  return { metrics, assetBreakdown };
}

/**
 * Shared Pool synchronized multi-asset Spot simulation engine.
 * Zero look-ahead, strictly isolated per-symbol runtime state, deterministic priority.
 */
function runSharedPoolPortfolioSync(
  params: RunPortfolioBacktestParams,
  startPerf: number
): PortfolioBacktestResult {
  const { config, assets, compiledCode, tradeStartTimestamp } = params;

  const feeRate = config.feePct / 100;
  const slippageRate = config.slippagePct / 100;
  const maxOpenPositions = Math.max(1, Math.min(50, Math.floor(config.maxOpenPositions ?? 5)));
  const maxAllocationPct = Math.max(5, Math.min(100, config.maxAllocationPct ?? 25));
  const entryPriority: EntryPriorityMode = config.entryPriority ?? 'trend_efficiency';

  // Compile strategy ONCE and reuse across all symbols
  const onCandle = compileStrategyFunction(compiledCode);

  const fullTimeline = buildUnifiedTimeline(assets);
  if (fullTimeline.length === 0) {
    throw new Error('No historical candles available across the selected portfolio symbols.');
  }

  let startTlIdx = 0;
  if (typeof tradeStartTimestamp === 'number' && Number.isFinite(tradeStartTimestamp)) {
    startTlIdx = fullTimeline.findIndex((ts) => ts >= tradeStartTimestamp);
    if (startTlIdx < 0) {
      throw new Error('No portfolio candles found at or after the Out-of-Sample split timestamp.');
    }
  }
  const activeTimeline = fullTimeline.slice(startTlIdx);
  const activeStartMs = activeTimeline[0];

  const loadedTimeframesSet = new Set<Timeframe>([config.timeframe]);

  // Build strictly isolated runtime for each symbol
  const runtimes: AssetRuntime[] = assets.map((asset) => {
    const baseSeriesFull = buildSeriesData(asset.candles);
    const timeToIndex = new Map<number, number>();
    let firstActiveCandleIdx = -1;
    let lastActiveCandleIdx = -1;

    for (let i = 0; i < asset.candles.length; i++) {
      const ot = asset.candles[i].openTime;
      timeToIndex.set(ot, i);
      if (ot >= activeStartMs) {
        if (firstActiveCandleIdx === -1) firstActiveCandleIdx = i;
        lastActiveCandleIdx = i;
      }
    }

    const volumeSma20 = INDICATORS.SMA(baseSeriesFull.volumes, 20);
    const atr14 = INDICATORS.ATR(asset.candles, 14);
    const mtfPrepared = new Map<Timeframe, PreparedMtf>();
    const mtfCandles = asset.mtfCandles ?? {};

    for (const [tfKey, htfArr] of Object.entries(mtfCandles) as [
      Timeframe,
      readonly Candle[] | undefined,
    ][]) {
      if (!htfArr || htfArr.length === 0 || tfKey === config.timeframe) continue;
      loadedTimeframesSet.add(tfKey);
      const fullSeries = buildSeriesData(htfArr);
      const alignment = buildNonRepaintingMtfAlignment(asset.candles, htfArr);
      const entry: PreparedMtf = {
        fullSeries,
        alignment,
        cache: new Map<string, unknown>(),
        currentHtfIndex: -1,
        boundedCandles: [],
        boundedOpens: [],
        boundedHighs: [],
        boundedLows: [],
        boundedCloses: [],
        boundedVolumes: [],
      };
      entry.boundedCandles = createBoundedArrayView(
        fullSeries.candles,
        () => entry.currentHtfIndex
      );
      entry.boundedOpens = createBoundedArrayView(fullSeries.opens, () => entry.currentHtfIndex);
      entry.boundedHighs = createBoundedArrayView(fullSeries.highs, () => entry.currentHtfIndex);
      entry.boundedLows = createBoundedArrayView(fullSeries.lows, () => entry.currentHtfIndex);
      entry.boundedCloses = createBoundedArrayView(fullSeries.closes, () => entry.currentHtfIndex);
      entry.boundedVolumes = createBoundedArrayView(
        fullSeries.volumes,
        () => entry.currentHtfIndex
      );
      mtfPrepared.set(tfKey, entry);
    }

    const runtime: AssetRuntime = {
      symbol: asset.symbol,
      candles: asset.candles,
      exchangeRules: asset.exchangeRules,
      stepSize: asset.exchangeRules.stepSize > 0 ? asset.exchangeRules.stepSize : 0.00001,
      minNotional: Math.max(5, asset.exchangeRules.minNotional > 0 ? asset.exchangeRules.minNotional : 5),
      timeToIndex,
      baseSeriesFull,
      volumeSma20,
      atr14,
      currentBarIndex: -1,
      hasCandleThisBar: false,
      currentCandle: null,
      boundedCandles: [],
      boundedOpens: [],
      boundedHighs: [],
      boundedLows: [],
      boundedCloses: [],
      boundedVolumes: [],
      baseIndicatorCache: new Map<string, unknown>(),
      mtfPrepared,
      pos: createEmptyPosition(),
      orderQueue: { next: null },
      strategyState: {},
      lastKnownPrice: 0,
      firstActiveCandleIdx,
      lastActiveCandleIdx,
      bhFirstOpen: firstActiveCandleIdx >= 0 ? asset.candles[firstActiveCandleIdx].open : 0,
      bhLastClose: 0,
      bhHasStarted: false,
      trades: [],
      markers: [],
      feesAndSlippagePaid: 0,
    };

    runtime.boundedCandles = createBoundedArrayView(
      baseSeriesFull.candles,
      () => runtime.currentBarIndex
    );
    runtime.boundedOpens = createBoundedArrayView(
      baseSeriesFull.opens,
      () => runtime.currentBarIndex
    );
    runtime.boundedHighs = createBoundedArrayView(
      baseSeriesFull.highs,
      () => runtime.currentBarIndex
    );
    runtime.boundedLows = createBoundedArrayView(
      baseSeriesFull.lows,
      () => runtime.currentBarIndex
    );
    runtime.boundedCloses = createBoundedArrayView(
      baseSeriesFull.closes,
      () => runtime.currentBarIndex
    );
    runtime.boundedVolumes = createBoundedArrayView(
      baseSeriesFull.volumes,
      () => runtime.currentBarIndex
    );

    return runtime;
  });

  const activeBhRuntimes = runtimes.filter((r) => r.firstActiveCandleIdx >= 0 && r.bhFirstOpen > 0);
  const bhWeightUsd =
    activeBhRuntimes.length > 0 ? config.initialCapital / activeBhRuntimes.length : 0;

  let cash = config.initialCapital;
  let skippedBySlotOrCashCap = 0;
  let skippedByMinNotional = 0;
  let totalFeesAndSlippagePaid = 0;
  let nextTradeId = 1;
  const allTrades: Trade[] = [];
  const equityCurve: EquityPoint[] = [];

  let peakEquity = config.initialCapital;
  let maxDrawdownUsd = 0;
  let maxDrawdownPct = 0;
  let sumOpenPositions = 0;
  let peakOpenPositions = 0;
  let sumCapitalUtilization = 0;

  function computePortfolioEquityAtOpen(): number {
    let total = cash;
    for (let k = 0; k < runtimes.length; k++) {
      const r = runtimes[k];
      if (r.pos.qty > 0) {
        const mark = r.hasCandleThisBar && r.currentCandle ? r.currentCandle.open : r.lastKnownPrice;
        total += r.pos.qty * mark;
      }
    }
    return total;
  }

  function computePortfolioEquityAtClose(): {
    totalEquity: number;
    investedValue: number;
    openPositionsCount: number;
  } {
    let investedValue = 0;
    let openPositionsCount = 0;
    for (let k = 0; k < runtimes.length; k++) {
      const r = runtimes[k];
      if (r.pos.qty > 0) {
        openPositionsCount++;
        investedValue += r.pos.qty * r.lastKnownPrice;
      }
    }
    return {
      totalEquity: cash + investedValue,
      investedValue,
      openPositionsCount,
    };
  }

  function countOpenPositions(): number {
    let count = 0;
    for (let k = 0; k < runtimes.length; k++) {
      if (runtimes[k].pos.qty > 0) count++;
    }
    return count;
  }

  function executeAssetBuy(
    asset: AssetRuntime,
    barIndex: number,
    rawFillPrice: number,
    options: BuyOptions = {}
  ) {
    const pos = asset.pos;
    const isOpen = pos.qty > 0;
    if (isOpen) {
      if (!options.allowPyramid) return;
      if (typeof options.maxPyramids === 'number' && pos.entriesCount >= options.maxPyramids) {
        return;
      }
    } else {
      if (countOpenPositions() >= maxOpenPositions) {
        skippedBySlotOrCashCap++;
        return;
      }
    }

    if (!Number.isFinite(rawFillPrice) || rawFillPrice <= 0) {
      skippedByMinNotional++;
      return;
    }

    if (cash < asset.minNotional) {
      skippedBySlotOrCashCap++;
      return;
    }

    const execPrice = rawFillPrice * (1 + slippageRate);
    const portfolioEquity = computePortfolioEquityAtOpen();
    const maxAllocUsd = portfolioEquity * (maxAllocationPct / 100);

    let requestedNotional = portfolioEquity;
    if (typeof options.qty === 'number' && Number.isFinite(options.qty) && options.qty > 0) {
      requestedNotional = options.qty * execPrice * (1 + feeRate);
    } else if (
      typeof options.usdtAmount === 'number' &&
      Number.isFinite(options.usdtAmount) &&
      options.usdtAmount > 0
    ) {
      requestedNotional = options.usdtAmount;
    } else if (
      typeof options.equityPct === 'number' &&
      Number.isFinite(options.equityPct) &&
      options.equityPct > 0
    ) {
      const pct = Math.min(100, Math.max(0, options.equityPct)) / 100;
      requestedNotional = portfolioEquity * pct;
    } else if (
      typeof options.cashPct === 'number' &&
      Number.isFinite(options.cashPct) &&
      options.cashPct > 0
    ) {
      const pct = Math.min(100, Math.max(0, options.cashPct)) / 100;
      requestedNotional = cash * pct;
    }

    const effectiveAllocCap = isOpen
      ? Math.max(0, maxAllocUsd - pos.qty * rawFillPrice)
      : maxAllocUsd;

    const finalNotional = Math.min(requestedNotional, effectiveAllocCap, cash);

    if (finalNotional < asset.minNotional) {
      if (requestedNotional < asset.minNotional) {
        skippedByMinNotional++;
      } else {
        skippedBySlotOrCashCap++;
      }
      return;
    }

    const maxGrossNotional = finalNotional / (1 + feeRate);
    const rawQty = maxGrossNotional / execPrice;
    const qty = floorToStep(rawQty, asset.stepSize);

    if (qty <= 0) {
      skippedByMinNotional++;
      return;
    }

    const notional = qty * execPrice;
    if (notional < asset.minNotional) {
      skippedByMinNotional++;
      return;
    }

    const fee = notional * feeRate;
    const totalCost = notional + fee;
    if (totalCost > cash + 1e-9) {
      skippedBySlotOrCashCap++;
      return;
    }

    const entrySlippageCost = qty * (execPrice - rawFillPrice);
    const entryFriction = fee + entrySlippageCost;

    cash = Math.max(0, cash - totalCost);
    totalFeesAndSlippagePaid += entryFriction;
    asset.feesAndSlippagePaid += entryFriction;

    const newQty = pos.qty + qty;
    pos.avgRawEntryPrice =
      pos.qty > 0
        ? (pos.avgRawEntryPrice * pos.qty + rawFillPrice * qty) / newQty
        : rawFillPrice;
    pos.avgEntryPrice =
      pos.qty > 0
        ? (pos.avgEntryPrice * pos.qty + execPrice * qty) / newQty
        : execPrice;
    pos.qty = newQty;
    pos.totalEntryCostUsd += totalCost;
    pos.totalEntryFeesAndSlippageUsd += entryFriction;

    if (!isOpen) {
      pos.entryIndex = barIndex;
      pos.entryTime = asset.candles[barIndex].openTime;
      pos.highestSinceEntry = rawFillPrice;
    } else {
      pos.highestSinceEntry = Math.max(pos.highestSinceEntry, rawFillPrice);
    }
    pos.entriesCount += 1;

    if (options.stopLoss !== undefined) {
      pos.stopLoss =
        typeof options.stopLoss === 'number' &&
        Number.isFinite(options.stopLoss) &&
        options.stopLoss > 0
          ? options.stopLoss
          : null;
    } else if (
      typeof options.stopLossPct === 'number' &&
      Number.isFinite(options.stopLossPct) &&
      options.stopLossPct > 0
    ) {
      pos.stopLoss = pos.avgEntryPrice * (1 - options.stopLossPct / 100);
    }

    if (options.takeProfit !== undefined) {
      pos.takeProfit =
        typeof options.takeProfit === 'number' &&
        Number.isFinite(options.takeProfit) &&
        options.takeProfit > 0
          ? options.takeProfit
          : null;
    } else if (
      typeof options.takeProfitPct === 'number' &&
      Number.isFinite(options.takeProfitPct) &&
      options.takeProfitPct > 0
    ) {
      pos.takeProfit = pos.avgEntryPrice * (1 + options.takeProfitPct / 100);
    }

    if (options.trailingStopPct !== undefined) {
      pos.trailingStopPct =
        typeof options.trailingStopPct === 'number' &&
        Number.isFinite(options.trailingStopPct) &&
        options.trailingStopPct > 0
          ? options.trailingStopPct
          : null;
    }
    if (options.trailingStopOffset !== undefined) {
      pos.trailingStopOffset =
        typeof options.trailingStopOffset === 'number' &&
        Number.isFinite(options.trailingStopOffset) &&
        options.trailingStopOffset > 0
          ? options.trailingStopOffset
          : null;
    }

    asset.markers.push({
      barIndex,
      time: asset.candles[barIndex].time,
      type: 'BUY',
      price: execPrice,
      quantity: qty,
      reason: isOpen ? 'Pyramid Buy' : 'Buy Signal',
    });
  }

  function executeAssetSell(
    asset: AssetRuntime,
    barIndex: number,
    rawFillPrice: number,
    reason: ExitReason,
    options: SellOptions = {},
    forceFullClose = false,
    fallbackTimeMs?: number
  ) {
    const pos = asset.pos;
    if (pos.qty <= 0 || !Number.isFinite(rawFillPrice) || rawFillPrice <= 0) return;

    let sellQty = pos.qty;
    if (!forceFullClose) {
      if (typeof options.qty === 'number' && Number.isFinite(options.qty) && options.qty > 0) {
        sellQty = Math.min(pos.qty, floorToStep(options.qty, asset.stepSize));
      } else if (
        typeof options.pct === 'number' &&
        Number.isFinite(options.pct) &&
        options.pct > 0 &&
        options.pct < 100
      ) {
        sellQty = floorToStep(pos.qty * (options.pct / 100), asset.stepSize);
      }
      const remainingQty = pos.qty - sellQty;
      if (remainingQty > 0 && remainingQty * rawFillPrice < asset.minNotional) {
        sellQty = pos.qty;
      }
    }

    if (sellQty <= 0) {
      skippedByMinNotional++;
      return;
    }

    const effectiveSlippageRate = reason === 'Take Profit' ? 0 : slippageRate;
    const execPrice = rawFillPrice * (1 - effectiveSlippageRate);
    const notional = sellQty * execPrice;

    if (!forceFullClose && reason === 'Signal' && notional < asset.minNotional) {
      skippedByMinNotional++;
      return;
    }

    const fee = notional * feeRate;
    const netProceeds = Math.max(0, notional - fee);
    const exitSlippageCost = sellQty * (rawFillPrice - execPrice);
    const exitFriction = fee + exitSlippageCost;

    const fraction = Math.min(1, sellQty / pos.qty);
    const allocEntryCost = pos.totalEntryCostUsd * fraction;
    const allocEntryFriction = pos.totalEntryFeesAndSlippageUsd * fraction;

    const grossPnl = (rawFillPrice - pos.avgRawEntryPrice) * sellQty;
    const totalTradeFriction = allocEntryFriction + exitFriction;
    const netPnl = netProceeds - allocEntryCost;
    const netPnlPct = allocEntryCost > 0 ? (netPnl / allocEntryCost) * 100 : 0;

    cash += netProceeds;
    totalFeesAndSlippagePaid += exitFriction;
    asset.feesAndSlippagePaid += exitFriction;

    const tradeId = nextTradeId++;
    const exitCandle = barIndex >= 0 && barIndex < asset.candles.length ? asset.candles[barIndex] : null;
    const exitTimestamp = exitCandle
      ? reason === 'End of Test'
        ? exitCandle.closeTime
        : exitCandle.openTime
      : fallbackTimeMs ?? activeTimeline[activeTimeline.length - 1];
    const markerTimeSec = exitCandle ? exitCandle.time : Math.floor(exitTimestamp / 1000);

    const trade: Trade = {
      id: tradeId,
      symbol: asset.symbol,
      entryIndex: pos.entryIndex,
      exitIndex: barIndex,
      entryTime: pos.entryTime,
      exitTime: exitTimestamp,
      entryPrice: pos.avgEntryPrice,
      exitPrice: execPrice,
      rawEntryPrice: pos.avgRawEntryPrice,
      rawExitPrice: rawFillPrice,
      quantity: sellQty,
      grossPnl,
      feesAndSlippage: totalTradeFriction,
      netPnl,
      netPnlPct,
      exitReason: reason,
    };

    allTrades.push(trade);
    asset.trades.push(trade);

    asset.markers.push({
      barIndex,
      time: markerTimeSec,
      type: 'SELL',
      price: execPrice,
      quantity: sellQty,
      reason,
      netPnl,
      netPnlPct,
      tradeId,
    });

    if (fraction >= 1 - 1e-12) {
      resetPosition(pos);
    } else {
      pos.qty = Math.max(0, pos.qty - sellQty);
      pos.totalEntryCostUsd = Math.max(0, pos.totalEntryCostUsd - allocEntryCost);
      pos.totalEntryFeesAndSlippageUsd = Math.max(
        0,
        pos.totalEntryFeesAndSlippageUsd - allocEntryFriction
      );
    }
  }

  // Unified chronological bar-by-bar simulation loop
  for (let tlIdx = 0; tlIdx < activeTimeline.length; tlIdx++) {
    const T = activeTimeline[tlIdx];
    const isLastTimelineBar = tlIdx === activeTimeline.length - 1;

    // Locate candles matching timestamp T across all symbols
    for (let k = 0; k < runtimes.length; k++) {
      const r = runtimes[k];
      const localIdx = r.timeToIndex.get(T);
      if (localIdx !== undefined) {
        r.currentBarIndex = localIdx;
        r.hasCandleThisBar = true;
        r.currentCandle = r.candles[localIdx];
      } else {
        r.hasCandleThisBar = false;
        r.currentCandle = null;
      }
    }

    // 1. Execute Pending Exits at open[T] FIRST so proceeds immediately return to shared cash
    for (let k = 0; k < runtimes.length; k++) {
      const r = runtimes[k];
      if (!r.hasCandleThisBar || !r.currentCandle) continue;
      if (r.orderQueue.next?.type === 'SELL') {
        const order = r.orderQueue.next;
        r.orderQueue.next = null;
        executeAssetSell(r, r.currentBarIndex, r.currentCandle.open, 'Signal', order.sellOptions, false);
      }
    }

    // 2. Execute Pending Entries at open[T] with configurable zero-look-ahead priority (closed bar T-1)
    const entryCandidates: Array<{ asset: AssetRuntime; score: number }> = [];
    for (let k = 0; k < runtimes.length; k++) {
      const r = runtimes[k];
      if (!r.hasCandleThisBar || !r.currentCandle) continue;
      if (r.orderQueue.next?.type === 'BUY') {
        const closedBarIdx = r.currentBarIndex - 1;
        const score = computeEntryPriorityScore(
          r.candles,
          closedBarIdx,
          r.volumeSma20,
          r.atr14,
          entryPriority
        );
        entryCandidates.push({
          asset: r,
          score: Number.isNaN(score) ? Number.NEGATIVE_INFINITY : score,
        });
      }
    }

    if (entryCandidates.length > 1) {
      entryCandidates.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return a.asset.symbol.localeCompare(b.asset.symbol);
      });
    }

    for (let cIdx = 0; cIdx < entryCandidates.length; cIdx++) {
      const r = entryCandidates[cIdx].asset;
      const order = r.orderQueue.next;
      r.orderQueue.next = null;
      if (order && order.type === 'BUY' && r.currentCandle) {
        executeAssetBuy(r, r.currentBarIndex, r.currentCandle.open, order.buyOptions);
      }
    }

    // 3. Intrabar SL / TP / Trailing Stop Evaluation on Candle T (exact Binance Spot rules)
    for (let k = 0; k < runtimes.length; k++) {
      const r = runtimes[k];
      if (!r.hasCandleThisBar || !r.currentCandle || r.pos.qty <= 0) continue;
      const c = r.currentCandle;
      const { level: stopLevel, reason: stopReason } = getEffectiveStop(r.pos);
      const tpLevel = r.pos.takeProfit;

      if (stopLevel !== null && c.open <= stopLevel) {
        executeAssetSell(r, r.currentBarIndex, c.open, stopReason, {}, true);
      } else if (tpLevel !== null && c.open >= tpLevel) {
        executeAssetSell(r, r.currentBarIndex, c.open, 'Take Profit', {}, true);
      } else {
        const hitSL = stopLevel !== null && c.low <= stopLevel;
        const hitTP = tpLevel !== null && c.high >= tpLevel;

        // Worst-Case Tie-Breaker: SL ALWAYS wins over TP if both lie inside [low, high]
        if (hitSL) {
          executeAssetSell(r, r.currentBarIndex, stopLevel!, stopReason, {}, true);
        } else if (hitTP) {
          executeAssetSell(r, r.currentBarIndex, tpLevel!, 'Take Profit', {}, true);
        } else if (c.high > r.pos.highestSinceEntry) {
          r.pos.highestSinceEntry = c.high;
        }
      }
    }

    // 4. Strategy Evaluation at Close of T (strictly isolated per-symbol context)
    for (let k = 0; k < runtimes.length; k++) {
      const r = runtimes[k];
      if (r.hasCandleThisBar && r.currentCandle) {
        r.lastKnownPrice = r.currentCandle.close;
        r.bhLastClose = r.currentCandle.close;
        r.bhHasStarted = true;
      }
    }

    const { totalEquity: portfolioEquityAtClose } = computePortfolioEquityAtClose();

    for (let k = 0; k < runtimes.length; k++) {
      const r = runtimes[k];
      if (!r.hasCandleThisBar || !r.currentCandle) continue;

      const c = r.currentCandle;
      const i = r.currentBarIndex;
      const pos = r.pos;

      for (const mtfEntry of r.mtfPrepared.values()) {
        mtfEntry.currentHtfIndex = mtfEntry.alignment[i];
      }

      const positionSnap: PositionSnapshot = {
        isOpen: pos.qty > 0,
        qty: pos.qty,
        avgEntryPrice: pos.avgEntryPrice,
        entryIndex: pos.entryIndex,
        entryTime: pos.entryTime,
        unrealizedPnl: pos.qty > 0 ? pos.qty * c.close - pos.totalEntryCostUsd : 0,
        stopLoss: pos.stopLoss,
        takeProfit: pos.takeProfit,
        trailingStopPct: pos.trailingStopPct,
        trailingStopOffset: pos.trailingStopOffset,
        entriesCount: pos.entriesCount,
      };

      const ctx: StrategyContext = {
        i,
        candle: c,
        candles: r.boundedCandles,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
        opens: r.boundedOpens,
        highs: r.boundedHighs,
        lows: r.boundedLows,
        closes: r.boundedCloses,
        volumes: r.boundedVolumes,
        state: r.strategyState,
        position: positionSnap,
        cash,
        equity: portfolioEquityAtClose,
        initialCapital: config.initialCapital,
        timeframe: config.timeframe,
        symbol: r.symbol,
        ind: INDICATORS,
        cached: <T,>(key: string, compute: (series: SeriesView) => T): T => {
          if (!r.baseIndicatorCache.has(key)) {
            r.baseIndicatorCache.set(key, compute(r.baseSeriesFull));
          }
          return r.baseIndicatorCache.get(key) as T;
        },
        mtf: (tf: Timeframe): MtfContextView | null => {
          if (tf === config.timeframe) {
            return {
              index: i,
              candle: c,
              candles: r.boundedCandles,
              opens: r.boundedOpens,
              highs: r.boundedHighs,
              lows: r.boundedLows,
              closes: r.boundedCloses,
              volumes: r.boundedVolumes,
              cached: <T,>(key: string, compute: (series: SeriesView) => T): T => {
                const cacheKey = `${tf}:${key}`;
                if (!r.baseIndicatorCache.has(cacheKey)) {
                  r.baseIndicatorCache.set(cacheKey, compute(r.baseSeriesFull));
                }
                return r.baseIndicatorCache.get(cacheKey) as T;
              },
            };
          }
          const entry = r.mtfPrepared.get(tf);
          if (!entry || entry.currentHtfIndex < 0) return null;
          const idx = entry.currentHtfIndex;
          return {
            index: idx,
            candle: entry.fullSeries.candles[idx],
            candles: entry.boundedCandles,
            opens: entry.boundedOpens,
            highs: entry.boundedHighs,
            lows: entry.boundedLows,
            closes: entry.boundedCloses,
            volumes: entry.boundedVolumes,
            cached: <T,>(key: string, compute: (series: SeriesView) => T): T => {
              if (!entry.cache.has(key)) {
                entry.cache.set(key, compute(entry.fullSeries));
              }
              return entry.cache.get(key) as T;
            },
          };
        },
        buy: (options?: BuyOptions) => {
          r.orderQueue.next = { type: 'BUY', buyOptions: options };
        },
        sell: (options?: SellOptions) => {
          r.orderQueue.next = { type: 'SELL', sellOptions: options };
        },
        setStopLoss: (price: number | null) => {
          const nextVal =
            typeof price === 'number' && Number.isFinite(price) && price > 0 ? price : null;
          if (pos.qty > 0) {
            pos.stopLoss = nextVal;
          } else if (pos.qty === 0 && r.orderQueue.next?.type === 'BUY') {
            r.orderQueue.next.buyOptions = { ...r.orderQueue.next.buyOptions, stopLoss: nextVal };
          }
        },
        setTakeProfit: (price: number | null) => {
          const nextVal =
            typeof price === 'number' && Number.isFinite(price) && price > 0 ? price : null;
          if (pos.qty > 0) {
            pos.takeProfit = nextVal;
          } else if (pos.qty === 0 && r.orderQueue.next?.type === 'BUY') {
            r.orderQueue.next.buyOptions = { ...r.orderQueue.next.buyOptions, takeProfit: nextVal };
          }
        },
        setTrailingStop: (pct: number | null, offset?: number | null) => {
          const nextPct =
            typeof pct === 'number' && Number.isFinite(pct) && pct > 0 ? pct : null;
          const nextOffset =
            offset !== undefined
              ? typeof offset === 'number' && Number.isFinite(offset) && offset > 0
                ? offset
                : null
              : undefined;
          if (pos.qty > 0) {
            pos.trailingStopPct = nextPct;
            if (nextOffset !== undefined) {
              pos.trailingStopOffset = nextOffset;
            }
          } else if (pos.qty === 0 && r.orderQueue.next?.type === 'BUY') {
            r.orderQueue.next.buyOptions = {
              ...r.orderQueue.next.buyOptions,
              trailingStopPct: nextPct,
              ...(nextOffset !== undefined ? { trailingStopOffset: nextOffset } : {}),
            };
          }
        },
      };

      onCandle(ctx);

      // If this asset reaches its final available candle, close any remaining position cleanly
      if (i === r.lastActiveCandleIdx && r.pos.qty > 0) {
        executeAssetSell(r, i, c.close, 'End of Test', {}, true);
      }
    }

    // Close any remaining open positions on the final unified timeline bar
    if (isLastTimelineBar) {
      for (let k = 0; k < runtimes.length; k++) {
        const r = runtimes[k];
        if (r.pos.qty > 0) {
          const closePrice = r.hasCandleThisBar && r.currentCandle ? r.currentCandle.close : r.lastKnownPrice;
          const barIdx = r.currentBarIndex >= 0 ? r.currentBarIndex : r.lastActiveCandleIdx;
          executeAssetSell(r, barIdx, closePrice, 'End of Test', {}, true, T);
        }
      }
    }

    // 5. Portfolio Mark-to-Market Snapshot at T
    const snap = computePortfolioEquityAtClose();
    const totalEquity = snap.totalEquity;
    if (totalEquity > peakEquity) {
      peakEquity = totalEquity;
    }
    const ddUsd = peakEquity - totalEquity;
    const ddPct = peakEquity > 0 ? (ddUsd / peakEquity) * 100 : 0;
    if (ddUsd > maxDrawdownUsd) maxDrawdownUsd = ddUsd;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

    const capitalUtilizationPct =
      totalEquity > 0 ? Math.min(100, (snap.investedValue / totalEquity) * 100) : 0;
    sumOpenPositions += snap.openPositionsCount;
    if (snap.openPositionsCount > peakOpenPositions) {
      peakOpenPositions = snap.openPositionsCount;
    }
    sumCapitalUtilization += capitalUtilizationPct;

    // Equal-Weight Buy & Hold basket mark-to-market at T
    let buyAndHoldEquity = 0;
    if (activeBhRuntimes.length === 0) {
      buyAndHoldEquity = config.initialCapital;
    } else {
      for (let bIdx = 0; bIdx < activeBhRuntimes.length; bIdx++) {
        const br = activeBhRuntimes[bIdx];
        buyAndHoldEquity += br.bhHasStarted
          ? bhWeightUsd * (br.bhLastClose / br.bhFirstOpen)
          : bhWeightUsd;
      }
    }

    equityCurve.push({
      time: Math.floor(T / 1000),
      equity: totalEquity,
      drawdownPct: ddPct,
      openPositionsCount: snap.openPositionsCount,
      capitalUtilizationPct,
      buyAndHoldEquity,
    });
  }

  const finalBhEquity =
    equityCurve.length > 0
      ? equityCurve[equityCurve.length - 1].buyAndHoldEquity ?? config.initialCapital
      : config.initialCapital;
  const buyAndHoldPct = ((finalBhEquity - config.initialCapital) / config.initialCapital) * 100;

  // Normalize per-symbol chart candles, markers, and trade bar indices relative to active window
  const symbolCharts: Record<string, PortfolioSymbolChartData> = {};
  const assetStartOffset = new Map<string, number>();

  for (const r of runtimes) {
    const offset = r.firstActiveCandleIdx >= 0 ? r.firstActiveCandleIdx : 0;
    assetStartOffset.set(r.symbol, offset);
    const outputCandles =
      r.firstActiveCandleIdx >= 0
        ? r.candles.slice(r.firstActiveCandleIdx, r.lastActiveCandleIdx + 1)
        : [];
    const outputMarkers =
      offset > 0
        ? r.markers.map((m) => ({ ...m, barIndex: m.barIndex - offset }))
        : r.markers;
    symbolCharts[r.symbol] = {
      symbol: r.symbol,
      candles: outputCandles,
      markers: outputMarkers,
      exchangeRules: r.exchangeRules,
    };
  }

  const normalizedTrades = allTrades.map((t) => {
    const offset = t.symbol ? assetStartOffset.get(t.symbol) ?? 0 : 0;
    return offset > 0
      ? {
          ...t,
          entryIndex: t.entryIndex - offset,
          exitIndex: t.exitIndex - offset,
        }
      : t;
  });

  const totalRejectedOrders = skippedBySlotOrCashCap + skippedByMinNotional;
  const { metrics, assetBreakdown } = computePortfolioMetricsAndBreakdown({
    initialCapital: config.initialCapital,
    timeframe: config.timeframe,
    equityCurve,
    trades: normalizedTrades,
    totalFeesAndSlippagePaid,
    rejectedOrders: totalRejectedOrders,
    maxDrawdownUsd,
    maxDrawdownPct,
    buyAndHoldPct,
    assetSummaries: runtimes.map((r) => {
      const symBhPct =
        r.bhHasStarted && r.bhFirstOpen > 0
          ? ((r.bhLastClose - r.bhFirstOpen) / r.bhFirstOpen) * 100
          : 0;
      return {
        symbol: r.symbol,
        trades: r.trades,
        feesAndSlippageUsd: r.feesAndSlippagePaid,
        buyAndHoldPct: symBhPct,
        candlesCount: symbolCharts[r.symbol].candles.length,
      };
    }),
  });

  const barsCount = Math.max(1, equityCurve.length);
  const endPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();

  return {
    kind: 'portfolio',
    config,
    symbols: assets.map((a) => a.symbol),
    timeline: activeTimeline,
    equityCurve,
    trades: normalizedTrades,
    metrics,
    portfolioMetrics: {
      avgOpenPositions: sumOpenPositions / barsCount,
      maxOpenPositions: peakOpenPositions,
      avgCapitalUtilizationPct: sumCapitalUtilization / barsCount,
      activeSymbolsCount: activeBhRuntimes.length,
      totalSymbolsRequested: assets.length,
      allocationMode: 'shared_pool',
      entryPriority,
      skippedBySlotOrCashCap,
      skippedByMinNotional,
    },
    assetBreakdown,
    symbolCharts,
    loadedTimeframes: Array.from(loadedTimeframesSet),
    executionTimeMs: Math.max(0, endPerf - startPerf),
  };
}

/**
 * Equal-Weight Isolated multi-asset mode:
 * Runs each active symbol independently with initialCapital / N via the exact single-asset
 * engine, then aggregates mark-to-market equity and trades onto the unified timeline.
 */
function runEqualWeightPortfolioSync(
  params: RunPortfolioBacktestParams,
  startPerf: number
): PortfolioBacktestResult {
  const { config, assets, compiledCode, tradeStartTimestamp } = params;

  const fullTimeline = buildUnifiedTimeline(assets);
  if (fullTimeline.length === 0) {
    throw new Error('No historical candles available across the selected portfolio symbols.');
  }

  let startTlIdx = 0;
  if (typeof tradeStartTimestamp === 'number' && Number.isFinite(tradeStartTimestamp)) {
    startTlIdx = fullTimeline.findIndex((ts) => ts >= tradeStartTimestamp);
    if (startTlIdx < 0) {
      throw new Error('No portfolio candles found at or after the Out-of-Sample split timestamp.');
    }
  }
  const activeTimeline = fullTimeline.slice(startTlIdx);
  const activeStartMs = activeTimeline[0];

  const activeAssets = assets.filter((a) =>
    a.candles.some((c) => c.openTime >= activeStartMs)
  );
  if (activeAssets.length === 0) {
    throw new Error('No symbols have candles within the active backtest window.');
  }

  const perAssetCapital = config.initialCapital / activeAssets.length;
  const loadedTimeframesSet = new Set<Timeframe>([config.timeframe]);

  interface PerAssetRun {
    symbol: string;
    candles: Candle[];
    markers: ExecutionMarker[];
    exchangeRules: ExchangeSymbolRules;
    trades: Trade[];
    equityByTimeSec: Map<number, number>;
    candleByTimeSec: Map<number, Candle>;
    finalEquity: number;
    feesAndSlippageUsd: number;
    rejectedOrders: number;
    buyAndHoldPct: number;
    bhFirstOpen: number;
    hasActiveData: boolean;
  }

  const runsBySymbol = new Map<string, PerAssetRun>();

  for (const asset of assets) {
    const startIdx = asset.candles.findIndex((c) => c.openTime >= activeStartMs);
    if (startIdx < 0) {
      runsBySymbol.set(asset.symbol, {
        symbol: asset.symbol,
        candles: [],
        markers: [],
        exchangeRules: asset.exchangeRules,
        trades: [],
        equityByTimeSec: new Map(),
        candleByTimeSec: new Map(),
        finalEquity: 0,
        feesAndSlippageUsd: 0,
        rejectedOrders: 0,
        buyAndHoldPct: 0,
        bhFirstOpen: 0,
        hasActiveData: false,
      });
      continue;
    }

    const res = runBacktestSync({
      config: {
        ...config,
        symbol: asset.symbol,
        initialCapital: perAssetCapital,
      },
      candles: asset.candles,
      compiledCode,
      exchangeRules: asset.exchangeRules,
      mtfCandles: asset.mtfCandles,
      tradeStartIndex: startIdx,
    });

    for (const tf of res.loadedTimeframes) loadedTimeframesSet.add(tf);

    const equityByTimeSec = new Map<number, number>();
    for (const pt of res.equityCurve) {
      equityByTimeSec.set(pt.time, pt.equity);
    }
    const candleByTimeSec = new Map<number, Candle>();
    for (const c of res.candles) {
      candleByTimeSec.set(c.time, c);
    }

    const taggedTrades = res.trades.map((t) => ({ ...t, symbol: asset.symbol }));

    runsBySymbol.set(asset.symbol, {
      symbol: asset.symbol,
      candles: res.candles,
      markers: res.markers,
      exchangeRules: asset.exchangeRules,
      trades: taggedTrades,
      equityByTimeSec,
      candleByTimeSec,
      finalEquity: res.metrics.finalEquity,
      feesAndSlippageUsd: res.metrics.totalFeesAndSlippageUsd,
      rejectedOrders: res.metrics.rejectedOrders,
      buyAndHoldPct: res.metrics.buyAndHoldPct,
      bhFirstOpen: res.candles.length > 0 ? res.candles[0].open : 0,
      hasActiveData: true,
    });
  }

  // Merge trades chronologically with sequential IDs
  const mergedTrades: Trade[] = [];
  for (const run of runsBySymbol.values()) {
    for (const t of run.trades) mergedTrades.push(t);
  }
  mergedTrades.sort((a, b) => {
    if (a.exitTime !== b.exitTime) return a.exitTime - b.exitTime;
    if (a.entryTime !== b.entryTime) return a.entryTime - b.entryTime;
    return (a.symbol ?? '').localeCompare(b.symbol ?? '');
  });
  for (let i = 0; i < mergedTrades.length; i++) {
    mergedTrades[i] = { ...mergedTrades[i], id: i + 1 };
  }

  // Pre-track last known equity & B&H close per active symbol across unified timeline
  const activeRuns = Array.from(runsBySymbol.values()).filter((r) => r.hasActiveData);
  const lastEquity = new Array<number>(activeRuns.length).fill(perAssetCapital);
  const lastBhClose = new Array<number>(activeRuns.length).fill(0);
  const bhStarted = new Array<boolean>(activeRuns.length).fill(false);

  // Build open position intervals per asset for accurate openPositionsCount & capitalUtilizationPct
  const activeTradeIntervals = activeRuns.map((run) =>
    run.trades.map((t) => ({
      entryTime: t.entryTime,
      exitTime: t.exitTime,
      qty: t.quantity,
    }))
  );

  const equityCurve: EquityPoint[] = [];
  let peakEquity = config.initialCapital;
  let maxDrawdownUsd = 0;
  let maxDrawdownPct = 0;
  let sumOpenPositions = 0;
  let peakOpenPositions = 0;
  let sumCapitalUtilization = 0;

  for (let tlIdx = 0; tlIdx < activeTimeline.length; tlIdx++) {
    const T = activeTimeline[tlIdx];
    const timeSec = Math.floor(T / 1000);
    let totalEquity = 0;
    let buyAndHoldEquity = 0;
    let openPositionsCount = 0;
    let investedValue = 0;

    for (let k = 0; k < activeRuns.length; k++) {
      const run = activeRuns[k];
      const eq = run.equityByTimeSec.get(timeSec);
      if (eq !== undefined) {
        lastEquity[k] = eq;
      }
      totalEquity += lastEquity[k];

      const candle = run.candleByTimeSec.get(timeSec);
      if (candle) {
        lastBhClose[k] = candle.close;
        bhStarted[k] = true;
      }
      buyAndHoldEquity +=
        bhStarted[k] && run.bhFirstOpen > 0
          ? perAssetCapital * (lastBhClose[k] / run.bhFirstOpen)
          : perAssetCapital;

      // Determine open qty at bar close T
      let symOpenQty = 0;
      const intervals = activeTradeIntervals[k];
      for (let j = 0; j < intervals.length; j++) {
        const iv = intervals[j];
        if (iv.entryTime <= T && iv.exitTime > T) {
          symOpenQty += iv.qty;
        }
      }
      if (symOpenQty > 0) {
        openPositionsCount++;
        investedValue += symOpenQty * (lastBhClose[k] > 0 ? lastBhClose[k] : 0);
      }
    }

    if (totalEquity > peakEquity) {
      peakEquity = totalEquity;
    }
    const ddUsd = peakEquity - totalEquity;
    const ddPct = peakEquity > 0 ? (ddUsd / peakEquity) * 100 : 0;
    if (ddUsd > maxDrawdownUsd) maxDrawdownUsd = ddUsd;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

    const capitalUtilizationPct =
      totalEquity > 0 ? Math.min(100, (investedValue / totalEquity) * 100) : 0;
    sumOpenPositions += openPositionsCount;
    if (openPositionsCount > peakOpenPositions) {
      peakOpenPositions = openPositionsCount;
    }
    sumCapitalUtilization += capitalUtilizationPct;

    equityCurve.push({
      time: timeSec,
      equity: totalEquity,
      drawdownPct: ddPct,
      openPositionsCount,
      capitalUtilizationPct,
      buyAndHoldEquity,
    });
  }

  const finalBhEquity =
    equityCurve.length > 0
      ? equityCurve[equityCurve.length - 1].buyAndHoldEquity ?? config.initialCapital
      : config.initialCapital;
  const buyAndHoldPct = ((finalBhEquity - config.initialCapital) / config.initialCapital) * 100;

  let totalFeesAndSlippagePaid = 0;
  let totalRejectedOrders = 0;
  const symbolCharts: Record<string, PortfolioSymbolChartData> = {};

  for (const asset of assets) {
    const run = runsBySymbol.get(asset.symbol)!;
    totalFeesAndSlippagePaid += run.feesAndSlippageUsd;
    totalRejectedOrders += run.rejectedOrders;
    symbolCharts[asset.symbol] = {
      symbol: asset.symbol,
      candles: run.candles,
      markers: run.markers,
      exchangeRules: run.exchangeRules,
    };
  }

  const { metrics, assetBreakdown } = computePortfolioMetricsAndBreakdown({
    initialCapital: config.initialCapital,
    timeframe: config.timeframe,
    equityCurve,
    trades: mergedTrades,
    totalFeesAndSlippagePaid,
    rejectedOrders: totalRejectedOrders,
    maxDrawdownUsd,
    maxDrawdownPct,
    buyAndHoldPct,
    assetSummaries: assets.map((asset) => {
      const run = runsBySymbol.get(asset.symbol)!;
      return {
        symbol: asset.symbol,
        trades: run.trades,
        feesAndSlippageUsd: run.feesAndSlippageUsd,
        buyAndHoldPct: run.buyAndHoldPct,
        candlesCount: run.candles.length,
      };
    }),
  });

  const barsCount = Math.max(1, equityCurve.length);
  const endPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();

  return {
    kind: 'portfolio',
    config,
    symbols: assets.map((a) => a.symbol),
    timeline: activeTimeline,
    equityCurve,
    trades: mergedTrades,
    metrics,
    portfolioMetrics: {
      avgOpenPositions: sumOpenPositions / barsCount,
      maxOpenPositions: peakOpenPositions,
      avgCapitalUtilizationPct: sumCapitalUtilization / barsCount,
      activeSymbolsCount: activeRuns.length,
      totalSymbolsRequested: assets.length,
      allocationMode: 'equal_weight',
      skippedBySlotOrCashCap: 0,
      skippedByMinNotional: totalRejectedOrders,
    },
    assetBreakdown,
    symbolCharts,
    loadedTimeframes: Array.from(loadedTimeframesSet),
    executionTimeMs: Math.max(0, endPerf - startPerf),
  };
}

/**
 * Runs a synchronized, zero-look-ahead Multi-Asset Portfolio backtest in either
 * `shared_pool` or `equal_weight` allocation mode.
 */
export function runPortfolioBacktestSync(
  params: RunPortfolioBacktestParams
): PortfolioBacktestResult {
  const startPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const { config, assets } = params;

  if (assets.length < 2) {
    throw new Error('Portfolio mode requires at least 2 symbols.');
  }
  if (!Number.isFinite(config.initialCapital) || config.initialCapital <= 0) {
    throw new Error('Initial capital must be greater than 0 USDT.');
  }
  if (!Number.isFinite(config.feePct) || config.feePct < 0 || config.feePct >= 50) {
    throw new Error('Spot fee percentage must be between 0% and 50%.');
  }
  if (!Number.isFinite(config.slippagePct) || config.slippagePct < 0 || config.slippagePct >= 50) {
    throw new Error('Slippage percentage must be between 0% and 50%.');
  }

  const allocationMode: PortfolioAllocationMode = config.allocationMode ?? 'shared_pool';
  if (allocationMode === 'equal_weight') {
    return runEqualWeightPortfolioSync(params, startPerf);
  }
  return runSharedPoolPortfolioSync(params, startPerf);
}

/**
 * Sandboxed Web Worker runner for Multi-Asset Portfolio backtests (with timeout safeguard).
 */
export function runPortfolioBacktestSandboxed(
  params: RunPortfolioBacktestParams,
  timeoutMs = 60_000
): Promise<PortfolioBacktestResult> {
  if (typeof Worker === 'undefined') {
    return Promise.resolve(runPortfolioBacktestSync(params));
  }

  return new Promise<PortfolioBacktestResult>((resolve, reject) => {
    let settled = false;
    const worker = new Worker(new URL('./backtestWorker.ts', import.meta.url), {
      type: 'module',
    });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      worker.terminate();
      reject(
        new Error(
          `Portfolio simulation timed out after ${(timeoutMs / 1000).toFixed(0)}s. Check for infinite loops or heavy O(N^2) calculations inside onCandle(ctx).`
        )
      );
    }, timeoutMs);

    worker.onmessage = (
      event: MessageEvent<{ ok: boolean; result?: PortfolioBacktestResult; error?: string }>
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate();
      if (event.data.ok && event.data.result) {
        resolve(event.data.result);
      } else {
        reject(new Error(event.data.error || 'Portfolio execution failed in sandbox.'));
      }
    };

    worker.onerror = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate();
      reject(new Error(err.message || 'Sandbox worker crashed during portfolio execution.'));
    };

    worker.postMessage({ type: 'portfolio', params });
  });
}
