import { INDICATORS } from './indicators';
import type {
  BacktestConfig,
  BacktestMetrics,
  BacktestResult,
  BuyOptions,
  Candle,
  EquityPoint,
  ExchangeSymbolRules,
  ExecutionMarker,
  ExitReason,
  MtfContextView,
  PositionSnapshot,
  SellOptions,
  SeriesView,
  StrategyContext,
  Timeframe,
  Trade,
} from './types';

export const TIMEFRAME_MS: Record<Timeframe, number> = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
};

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

export function floorToStep(value: number, stepSize: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (!Number.isFinite(stepSize) || stepSize <= 0) return value;
  // Avoid floating-point drift (e.g. 0.3 / 0.1 = 2.9999999999999996)
  const decimals = stepSize < 1 ? Math.max(0, Math.ceil(-Math.log10(stepSize)) + 2) : 0;
  const steps = Math.floor(value / stepSize + 1e-12);
  const floored = steps * stepSize;
  return Number(floored.toFixed(Math.min(12, Math.max(decimals, 8))));
}

/**
 * Builds a strict non-repainting alignment index from base candles to higher-timeframe candles.
 * For each base candle i, returns the index of the latest HTF candle whose closeTime <= baseCandles[i].closeTime,
 * or -1 if no HTF candle has closed by that timestamp.
 */
export function buildNonRepaintingMtfAlignment(
  baseCandles: readonly Candle[],
  htfCandles: readonly Candle[]
): Int32Array {
  const alignment = new Int32Array(baseCandles.length).fill(-1);
  if (htfCandles.length === 0) return alignment;

  let htfPtr = -1;
  for (let i = 0; i < baseCandles.length; i++) {
    const baseCloseTime = baseCandles[i].closeTime;
    while (htfPtr + 1 < htfCandles.length && htfCandles[htfPtr + 1].closeTime <= baseCloseTime) {
      htfPtr++;
    }
    alignment[i] = htfPtr;
  }
  return alignment;
}

/**
 * Wraps an array in a zero-look-ahead read-only Proxy bounded to [0 .. getLimit()].
 * Prevents strategies from accidentally indexing future candles (i + 1, etc.).
 */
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
          const clampedEnd = end === undefined ? maxLen : Math.min(end < 0 ? maxLen + end : end, maxLen);
          const clampedStart = start === undefined ? 0 : start < 0 ? Math.max(0, maxLen + start) : start;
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

/**
 * Compiles user or transpiled JavaScript into an isolated `onCandle(ctx)` function.
 * Shadows network, storage, and DOM globals inside the function scope.
 */
export function compileStrategyFunction(compiledCode: string): (ctx: StrategyContext) => void {
  const shadowedGlobals = [
    'window',
    'document',
    'globalThis',
    'self',
    'fetch',
    'XMLHttpRequest',
    'WebSocket',
    'importScripts',
    'localStorage',
    'sessionStorage',
    'indexedDB',
    'caches',
    'navigator',
    'location',
    'postMessage',
    'Worker',
    'process',
    'require',
  ];

  const wrappedSource = `
"use strict";
${compiledCode}
if (typeof onCandle !== "function") {
  throw new Error("Strategy code must define a function named onCandle(ctx).");
}
return onCandle;
`;

  const factory = new Function(...shadowedGlobals, wrappedSource);
  const fn = factory(...shadowedGlobals.map(() => undefined));
  if (typeof fn !== 'function') {
    throw new Error('Compiled strategy did not return a callable onCandle(ctx) function.');
  }
  return fn as (ctx: StrategyContext) => void;
}

interface PendingOrder {
  type: 'BUY' | 'SELL';
  buyOptions?: BuyOptions;
  sellOptions?: SellOptions;
}

interface PositionInternal {
  qty: number;
  /** Weighted average raw fill price (before slippage) for exact Gross PnL */
  avgRawEntryPrice: number;
  /** Weighted average slipped fill price */
  avgEntryPrice: number;
  /** Total USDT cash spent acquiring current remaining qty (includes entry slippage + entry fee) */
  totalEntryCostUsd: number;
  /** Entry fees + entry slippage accumulated for currently held qty */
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

export interface RunBacktestParams {
  config: BacktestConfig;
  candles: readonly Candle[];
  compiledCode: string;
  exchangeRules: ExchangeSymbolRules;
  mtfCandles?: Partial<Record<Timeframe, readonly Candle[]>>;
  tradeStartIndex?: number;
}

/**
 * Deterministic, institutional-grade Binance Spot (Long-Only, Zero Look-Ahead) simulation engine.
 */
export function runBacktestSync(params: RunBacktestParams): BacktestResult {
  const startPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const { config, candles, compiledCode, exchangeRules, mtfCandles = {}, tradeStartIndex = 0 } = params;

  if (candles.length === 0) {
    throw new Error('No historical candles available for the selected symbol, timeframe, and date range.');
  }
  const startIdx = Math.max(0, Math.min(candles.length - 1, Math.floor(tradeStartIndex)));
  if (!Number.isFinite(config.initialCapital) || config.initialCapital <= 0) {
    throw new Error('Initial capital must be greater than 0 USDT.');
  }
  if (!Number.isFinite(config.feePct) || config.feePct < 0 || config.feePct >= 50) {
    throw new Error('Spot fee percentage must be between 0% and 50%.');
  }
  if (!Number.isFinite(config.slippagePct) || config.slippagePct < 0 || config.slippagePct >= 50) {
    throw new Error('Slippage percentage must be between 0% and 50%.');
  }

  const onCandle = compileStrategyFunction(compiledCode);

  const feeRate = config.feePct / 100;
  const slippageRate = config.slippagePct / 100;
  const stepSize = exchangeRules.stepSize > 0 ? exchangeRules.stepSize : 0.00001;
  const minNotional = exchangeRules.minNotional > 0 ? exchangeRules.minNotional : 5;

  const baseSeriesFull = buildSeriesData(candles);
  let currentBarIndex = 0;

  const boundedCandles = createBoundedArrayView(baseSeriesFull.candles, () => currentBarIndex);
  const boundedOpens = createBoundedArrayView(baseSeriesFull.opens, () => currentBarIndex);
  const boundedHighs = createBoundedArrayView(baseSeriesFull.highs, () => currentBarIndex);
  const boundedLows = createBoundedArrayView(baseSeriesFull.lows, () => currentBarIndex);
  const boundedCloses = createBoundedArrayView(baseSeriesFull.closes, () => currentBarIndex);
  const boundedVolumes = createBoundedArrayView(baseSeriesFull.volumes, () => currentBarIndex);

  const baseIndicatorCache = new Map<string, unknown>();

  // Prepare non-repainting MTF views
  const loadedTimeframes: Timeframe[] = [config.timeframe];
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
  const mtfPrepared = new Map<Timeframe, PreparedMtf>();

  for (const [tfKey, htfArr] of Object.entries(mtfCandles) as [Timeframe, readonly Candle[] | undefined][]) {
    if (!htfArr || htfArr.length === 0 || tfKey === config.timeframe) continue;
    loadedTimeframes.push(tfKey);
    const fullSeries = buildSeriesData(htfArr);
    const alignment = buildNonRepaintingMtfAlignment(candles, htfArr);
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
    entry.boundedCandles = createBoundedArrayView(fullSeries.candles, () => entry.currentHtfIndex);
    entry.boundedOpens = createBoundedArrayView(fullSeries.opens, () => entry.currentHtfIndex);
    entry.boundedHighs = createBoundedArrayView(fullSeries.highs, () => entry.currentHtfIndex);
    entry.boundedLows = createBoundedArrayView(fullSeries.lows, () => entry.currentHtfIndex);
    entry.boundedCloses = createBoundedArrayView(fullSeries.closes, () => entry.currentHtfIndex);
    entry.boundedVolumes = createBoundedArrayView(fullSeries.volumes, () => entry.currentHtfIndex);
    mtfPrepared.set(tfKey, entry);
  }

  // Portfolio & Position State
  let cash = config.initialCapital;
  const pos: PositionInternal = {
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

  const orderQueue: { next: PendingOrder | null } = { next: null };
  let rejectedOrders = 0;
  let totalFeesAndSlippagePaid = 0;
  let nextTradeId = 1;

  const trades: Trade[] = [];
  const markers: ExecutionMarker[] = [];
  const equityCurve: EquityPoint[] = [];
  const strategyState: Record<string, unknown> = {};

  function resetPosition() {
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

  function executeBuy(barIndex: number, rawFillPrice: number, options: BuyOptions = {}) {
    const isOpen = pos.qty > 0;
    if (isOpen) {
      if (!options.allowPyramid) return;
      if (typeof options.maxPyramids === 'number' && pos.entriesCount >= options.maxPyramids) {
        return;
      }
    }

    if (cash < minNotional || !Number.isFinite(rawFillPrice) || rawFillPrice <= 0) {
      rejectedOrders++;
      return;
    }

    const execPrice = rawFillPrice * (1 + slippageRate);
    const currentEquity = cash + pos.qty * rawFillPrice;

    let targetTotalSpend = cash;
    if (typeof options.qty === 'number' && Number.isFinite(options.qty) && options.qty > 0) {
      const desiredTotal = options.qty * execPrice * (1 + feeRate);
      targetTotalSpend = Math.min(cash, desiredTotal);
    } else if (typeof options.usdtAmount === 'number' && Number.isFinite(options.usdtAmount) && options.usdtAmount > 0) {
      targetTotalSpend = Math.min(cash, options.usdtAmount);
    } else if (typeof options.equityPct === 'number' && Number.isFinite(options.equityPct) && options.equityPct > 0) {
      const pct = Math.min(100, Math.max(0, options.equityPct)) / 100;
      targetTotalSpend = Math.min(cash, currentEquity * pct);
    } else if (typeof options.cashPct === 'number' && Number.isFinite(options.cashPct) && options.cashPct > 0) {
      const pct = Math.min(100, Math.max(0, options.cashPct)) / 100;
      targetTotalSpend = cash * pct;
    }

    if (targetTotalSpend < minNotional) {
      rejectedOrders++;
      return;
    }

    // Reserve fee inside targetTotalSpend so cash never goes negative
    const maxGrossNotional = targetTotalSpend / (1 + feeRate);
    const rawQty = maxGrossNotional / execPrice;
    const qty = floorToStep(rawQty, stepSize);

    if (qty <= 0) {
      rejectedOrders++;
      return;
    }

    const notional = qty * execPrice;
    if (notional < minNotional) {
      rejectedOrders++;
      return;
    }

    const fee = notional * feeRate;
    const totalCost = notional + fee;
    if (totalCost > cash + 1e-9) {
      rejectedOrders++;
      return;
    }

    const entrySlippageCost = qty * (execPrice - rawFillPrice);
    const entryFriction = fee + entrySlippageCost;

    cash = Math.max(0, cash - totalCost);
    totalFeesAndSlippagePaid += entryFriction;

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
      pos.entryTime = candles[barIndex].openTime;
      pos.highestSinceEntry = rawFillPrice;
    } else {
      pos.highestSinceEntry = Math.max(pos.highestSinceEntry, rawFillPrice);
    }
    pos.entriesCount += 1;

    // Configure Stop Loss / Take Profit / Trailing Stop
    if (options.stopLoss !== undefined) {
      pos.stopLoss = typeof options.stopLoss === 'number' && Number.isFinite(options.stopLoss) && options.stopLoss > 0
        ? options.stopLoss
        : null;
    } else if (typeof options.stopLossPct === 'number' && Number.isFinite(options.stopLossPct) && options.stopLossPct > 0) {
      pos.stopLoss = pos.avgEntryPrice * (1 - options.stopLossPct / 100);
    }

    if (options.takeProfit !== undefined) {
      pos.takeProfit = typeof options.takeProfit === 'number' && Number.isFinite(options.takeProfit) && options.takeProfit > 0
        ? options.takeProfit
        : null;
    } else if (typeof options.takeProfitPct === 'number' && Number.isFinite(options.takeProfitPct) && options.takeProfitPct > 0) {
      pos.takeProfit = pos.avgEntryPrice * (1 + options.takeProfitPct / 100);
    }

    if (options.trailingStopPct !== undefined) {
      pos.trailingStopPct =
        typeof options.trailingStopPct === 'number' && Number.isFinite(options.trailingStopPct) && options.trailingStopPct > 0
          ? options.trailingStopPct
          : null;
    }
    if (options.trailingStopOffset !== undefined) {
      pos.trailingStopOffset =
        typeof options.trailingStopOffset === 'number' && Number.isFinite(options.trailingStopOffset) && options.trailingStopOffset > 0
          ? options.trailingStopOffset
          : null;
    }

    markers.push({
      barIndex,
      time: candles[barIndex].time,
      type: 'BUY',
      price: execPrice,
      quantity: qty,
      reason: isOpen ? 'Pyramid Buy' : 'Buy Signal',
    });
  }

  function executeSell(
    barIndex: number,
    rawFillPrice: number,
    reason: ExitReason,
    options: SellOptions = {},
    forceFullClose = false
  ) {
    if (pos.qty <= 0 || !Number.isFinite(rawFillPrice) || rawFillPrice <= 0) return;

    let sellQty = pos.qty;
    if (!forceFullClose) {
      if (typeof options.qty === 'number' && Number.isFinite(options.qty) && options.qty > 0) {
        sellQty = Math.min(pos.qty, floorToStep(options.qty, stepSize));
      } else if (typeof options.pct === 'number' && Number.isFinite(options.pct) && options.pct > 0 && options.pct < 100) {
        sellQty = floorToStep(pos.qty * (options.pct / 100), stepSize);
      }
      // Avoid leaving unsellable dust below minNotional
      const remainingQty = pos.qty - sellQty;
      if (remainingQty > 0 && remainingQty * rawFillPrice < minNotional) {
        sellQty = pos.qty;
      }
    }

    if (sellQty <= 0) {
      rejectedOrders++;
      return;
    }

    const effectiveSlippageRate = reason === 'Take Profit' ? 0 : slippageRate;
    const execPrice = rawFillPrice * (1 - effectiveSlippageRate);
    const notional = sellQty * execPrice;

    // Enforce minNotional on voluntary signal sells (always allow protective SL/TP/End-of-Test close)
    if (!forceFullClose && reason === 'Signal' && notional < minNotional) {
      rejectedOrders++;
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

    const tradeId = nextTradeId++;
    const exitTimestamp = reason === 'End of Test' ? candles[barIndex].closeTime : candles[barIndex].openTime;

    trades.push({
      id: tradeId,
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
    });

    markers.push({
      barIndex,
      time: candles[barIndex].time,
      type: 'SELL',
      price: execPrice,
      quantity: sellQty,
      reason,
      netPnl,
      netPnlPct,
      tradeId,
    });

    if (fraction >= 1 - 1e-12) {
      resetPosition();
    } else {
      pos.qty = Math.max(0, pos.qty - sellQty);
      pos.totalEntryCostUsd = Math.max(0, pos.totalEntryCostUsd - allocEntryCost);
      pos.totalEntryFeesAndSlippageUsd = Math.max(0, pos.totalEntryFeesAndSlippageUsd - allocEntryFriction);
    }
  }

  function getActiveTrailingStopLevel(): number | null {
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

  function getEffectiveStop(): { level: number | null; reason: ExitReason } {
    const fixed = pos.stopLoss;
    const trail = getActiveTrailingStopLevel();
    if (fixed !== null && trail !== null) {
      return trail >= fixed
        ? { level: trail, reason: 'Trailing Stop' }
        : { level: fixed, reason: 'Stop Loss' };
    }
    if (trail !== null) return { level: trail, reason: 'Trailing Stop' };
    if (fixed !== null) return { level: fixed, reason: 'Stop Loss' };
    return { level: null, reason: 'Stop Loss' };
  }

  let peakEquity = config.initialCapital;
  let maxDrawdownUsd = 0;
  let maxDrawdownPct = 0;

  // Main chronological bar-by-bar simulation loop (starts at startIdx so indicators/MTF warm up across [0..startIdx-1])
  for (let i = startIdx; i < candles.length; i++) {
    currentBarIndex = i;
    const c = candles[i];

    // 1. Fill any pending market order from bar i-1 strictly at bar i's OPEN (zero look-ahead)
    if (orderQueue.next !== null) {
      const order = orderQueue.next;
      orderQueue.next = null;
      if (order.type === 'BUY') {
        executeBuy(i, c.open, order.buyOptions);
      } else {
        executeSell(i, c.open, 'Signal', order.sellOptions, false);
      }
    }

    // 2. Conservative Intra-Candle SL / TP / Trailing Stop check if position is open
    if (pos.qty > 0) {
      const { level: stopLevel, reason: stopReason } = getEffectiveStop();
      const tpLevel = pos.takeProfit;

      // 2a. Gap Handling at candle Open
      if (stopLevel !== null && c.open <= stopLevel) {
        executeSell(i, c.open, stopReason, {}, true);
      } else if (tpLevel !== null && c.open >= tpLevel) {
        executeSell(i, c.open, 'Take Profit', {}, true);
      } else {
        // 2b. Intra-candle [low, high] evaluation using existing stop (before raising trail on c.high)
        const hitSL = stopLevel !== null && c.low <= stopLevel;
        const hitTP = tpLevel !== null && c.high >= tpLevel;

        // Worst-Case Tie-Breaker: if both SL and TP fall inside [low, high], ALWAYS assume SL hit first
        if (hitSL) {
          executeSell(i, stopLevel!, stopReason, {}, true);
        } else if (hitTP) {
          executeSell(i, tpLevel!, 'Take Profit', {}, true);
        } else {
          // Still open at candle close: safely ratchet trailing stop high watermark for subsequent bars
          if (c.high > pos.highestSinceEntry) {
            pos.highestSinceEntry = c.high;
          }
        }
      }
    }

    // 3. Evaluate strategy strictly AFTER candle i closes (if not final bar, or even on final bar — pending orders won't fill past end)
    // Update non-repainting MTF pointers to strictly already-closed HTF candles at c.closeTime
    for (const mtfEntry of mtfPrepared.values()) {
      mtfEntry.currentHtfIndex = mtfEntry.alignment[i];
    }

    const markEquity = cash + pos.qty * c.close;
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
      candles: boundedCandles,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
      opens: boundedOpens,
      highs: boundedHighs,
      lows: boundedLows,
      closes: boundedCloses,
      volumes: boundedVolumes,
      state: strategyState,
      position: positionSnap,
      cash,
      equity: markEquity,
      initialCapital: config.initialCapital,
      timeframe: config.timeframe,
      symbol: config.symbol,
      ind: INDICATORS,
      cached: <T,>(key: string, compute: (series: SeriesView) => T): T => {
        if (!baseIndicatorCache.has(key)) {
          baseIndicatorCache.set(key, compute(baseSeriesFull));
        }
        return baseIndicatorCache.get(key) as T;
      },
      mtf: (tf: Timeframe): MtfContextView | null => {
        if (tf === config.timeframe) {
          return {
            index: i,
            candle: c,
            candles: boundedCandles,
            opens: boundedOpens,
            highs: boundedHighs,
            lows: boundedLows,
            closes: boundedCloses,
            volumes: boundedVolumes,
            cached: <T,>(key: string, compute: (series: SeriesView) => T): T => {
              const cacheKey = `${tf}:${key}`;
              if (!baseIndicatorCache.has(cacheKey)) {
                baseIndicatorCache.set(cacheKey, compute(baseSeriesFull));
              }
              return baseIndicatorCache.get(cacheKey) as T;
            },
          };
        }
        const entry = mtfPrepared.get(tf);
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
        orderQueue.next = { type: 'BUY', buyOptions: options };
      },
      sell: (options?: SellOptions) => {
        orderQueue.next = { type: 'SELL', sellOptions: options };
      },
      setStopLoss: (price: number | null) => {
        const nextVal = typeof price === 'number' && Number.isFinite(price) && price > 0 ? price : null;
        if (pos.qty > 0) {
          pos.stopLoss = nextVal;
        } else if (pos.qty === 0 && orderQueue.next?.type === 'BUY') {
          orderQueue.next.buyOptions = { ...orderQueue.next.buyOptions, stopLoss: nextVal };
        }
      },
      setTakeProfit: (price: number | null) => {
        const nextVal = typeof price === 'number' && Number.isFinite(price) && price > 0 ? price : null;
        if (pos.qty > 0) {
          pos.takeProfit = nextVal;
        } else if (pos.qty === 0 && orderQueue.next?.type === 'BUY') {
          orderQueue.next.buyOptions = { ...orderQueue.next.buyOptions, takeProfit: nextVal };
        }
      },
      setTrailingStop: (pct: number | null, offset?: number | null) => {
        const nextPct = typeof pct === 'number' && Number.isFinite(pct) && pct > 0 ? pct : null;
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
        } else if (pos.qty === 0 && orderQueue.next?.type === 'BUY') {
          orderQueue.next.buyOptions = {
            ...orderQueue.next.buyOptions,
            trailingStopPct: nextPct,
            ...(nextOffset !== undefined ? { trailingStopOffset: nextOffset } : {}),
          };
        }
      },
    };

    // Do not invoke strategy to open new orders on the very last bar if there is no bar i+1 to fill;
    // still evaluate so state updates cleanly, then discard any unfillable pending order after the loop.
    onCandle(ctx);

    // 4. Close any remaining open position at End of Test on the final bar's Close
    if (i === candles.length - 1 && pos.qty > 0) {
      executeSell(i, c.close, 'End of Test', {}, true);
    }

    // 5. Record bar-end Equity Curve & Drawdown
    const barEndEquity = cash + pos.qty * c.close;
    if (barEndEquity > peakEquity) {
      peakEquity = barEndEquity;
    }
    const ddUsd = peakEquity - barEndEquity;
    const ddPct = peakEquity > 0 ? (ddUsd / peakEquity) * 100 : 0;
    if (ddUsd > maxDrawdownUsd) maxDrawdownUsd = ddUsd;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

    equityCurve.push({
      time: c.time,
      equity: barEndEquity,
      drawdownPct: ddPct,
    });
  }

  // Compute exact performance metrics
  const finalEquity = equityCurve.length > 0 ? equityCurve[equityCurve.length - 1].equity : config.initialCapital;
  const netProfitUsd = finalEquity - config.initialCapital;
  const netProfitPct = (netProfitUsd / config.initialCapital) * 100;

  const firstOpen = candles[startIdx].open;
  const lastClose = candles[candles.length - 1].close;
  const buyAndHoldPct = firstOpen > 0 ? ((lastClose - firstOpen) / firstOpen) * 100 : 0;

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
          ? null // Infinity
          : 0
        : sumWins / sumLosses;
  const expectancyUsd = totalTrades > 0 ? totalNetPnl / totalTrades : 0;
  const avgWinUsd = winningTrades > 0 ? sumWins / winningTrades : 0;
  const avgLossUsd = losingTrades > 0 ? -sumLosses / losingTrades : 0;

  // Annualized Sharpe Ratio from periodic equity curve returns (24/7 crypto market)
  let sharpeRatio = 0;
  if (equityCurve.length >= 2) {
    const returns: number[] = [];
    for (let i = 1; i < equityCurve.length; i++) {
      const prev = equityCurve[i - 1].equity;
      const curr = equityCurve[i].equity;
      if (prev > 0) {
        returns.push((curr - prev) / prev);
      }
    }
    if (returns.length >= 2) {
      const mean = returns.reduce((acc, r) => acc + r, 0) / returns.length;
      let variance = 0;
      for (const r of returns) {
        const diff = r - mean;
        variance += diff * diff;
      }
      variance /= returns.length - 1;
      const stdDev = Math.sqrt(variance);
      if (stdDev > 1e-12) {
        const periodsPerYear = YEAR_MS / TIMEFRAME_MS[config.timeframe];
        sharpeRatio = (mean / stdDev) * Math.sqrt(periodsPerYear);
      }
    }
  }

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

  const endPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();

  const outputCandles = startIdx > 0 ? candles.slice(startIdx) : [...candles];
  const outputTrades =
    startIdx > 0
      ? trades.map((t) => ({
          ...t,
          entryIndex: t.entryIndex - startIdx,
          exitIndex: t.exitIndex - startIdx,
        }))
      : trades;
  const outputMarkers =
    startIdx > 0
      ? markers.map((m) => ({
          ...m,
          barIndex: m.barIndex - startIdx,
        }))
      : markers;

  return {
    config,
    candles: outputCandles,
    trades: outputTrades,
    markers: outputMarkers,
    equityCurve,
    metrics,
    exchangeRules,
    loadedTimeframes,
    executionTimeMs: Math.max(0, endPerf - startPerf),
  };
}

/**
 * Browser-safe sandboxed runner using a dedicated Web Worker with a hard timeout safeguard
 * against infinite loops. Falls back to synchronous execution in non-Worker environments.
 */
export function runBacktestSandboxed(
  params: RunBacktestParams,
  timeoutMs = 10_000
): Promise<BacktestResult> {
  if (typeof Worker === 'undefined') {
    return Promise.resolve(runBacktestSync(params));
  }

  return new Promise<BacktestResult>((resolve, reject) => {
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
          `Strategy execution timed out after ${(timeoutMs / 1000).toFixed(0)}s. Check for infinite loops or heavy O(N^2) calculations inside onCandle(ctx).`
        )
      );
    }, timeoutMs);

    worker.onmessage = (event: MessageEvent<{ ok: boolean; result?: BacktestResult; error?: string }>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate();
      if (event.data.ok && event.data.result) {
        resolve(event.data.result);
      } else {
        reject(new Error(event.data.error || 'Strategy execution failed in sandbox.'));
      }
    };

    worker.onerror = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate();
      reject(new Error(err.message || 'Sandbox worker crashed during strategy execution.'));
    };

    worker.postMessage(params);
  });
}
