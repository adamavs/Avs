export type Timeframe = '1m' | '5m' | '15m' | '30m' | '1h' | '4h' | '1d';

export interface Candle {
  /** Unix timestamp in seconds (required by lightweight-charts) */
  time: number;
  /** Open timestamp in milliseconds (UTC) */
  openTime: number;
  /** Close timestamp in milliseconds (UTC) */
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface ExchangeSymbolRules {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  stepSize: number;
  tickSize: number;
  minNotional: number;
}

export type SplitMode = 'off' | '70/30' | '80/20' | '60/40';

export type SplitViewMode = 'full' | 'inSample' | 'outOfSample';

export type BacktestMode = 'single' | 'portfolio';

export type PortfolioAllocationMode = 'shared_pool' | 'equal_weight';

export type EntryPriorityMode =
  | 'trend_efficiency'
  | 'risk_adjusted'
  | 'relative_volume';

export type ValidationStatus =
  | 'Insufficient Sample'
  | 'Consistent'
  | 'Overfit Risk'
  | 'Unprofitable';

export interface BacktestConfig {
  symbol: string;
  timeframe: Timeframe;
  startDate: string; // YYYY-MM-DD (UTC)
  endDate: string;   // YYYY-MM-DD (UTC)
  initialCapital: number;
  feePct: number;      // e.g. 0.1 for 0.1%
  slippagePct: number; // e.g. 0.05 for 0.05%
  splitMode?: SplitMode;
  mode?: BacktestMode;
  portfolioSymbols?: string;
  allocationMode?: PortfolioAllocationMode;
  maxOpenPositions?: number;
  maxAllocationPct?: number;
  entryPriority?: EntryPriorityMode;
}

export interface BuyOptions {
  cashPct?: number;
  equityPct?: number;
  usdtAmount?: number;
  qty?: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
  stopLossPct?: number | null;
  takeProfitPct?: number | null;
  trailingStopPct?: number | null;
  trailingStopOffset?: number | null;
  allowPyramid?: boolean;
  maxPyramids?: number;
}

export interface SellOptions {
  pct?: number;
  qty?: number;
  reason?: string;
}

export type ExitReason = 'Signal' | 'Stop Loss' | 'Take Profit' | 'Trailing Stop' | 'End of Test';

export interface PositionSnapshot {
  isOpen: boolean;
  qty: number;
  avgEntryPrice: number;
  entryIndex: number;
  entryTime: number;
  unrealizedPnl: number;
  stopLoss: number | null;
  takeProfit: number | null;
  trailingStopPct: number | null;
  trailingStopOffset: number | null;
  entriesCount: number;
}

export interface Trade {
  id: number;
  symbol?: string;
  entryIndex: number;
  exitIndex: number;
  entryTime: number; // ms UTC
  exitTime: number;  // ms UTC
  entryPrice: number; // actual slipped fill price
  exitPrice: number;  // actual slipped fill price
  rawEntryPrice: number;
  rawExitPrice: number;
  quantity: number;
  grossPnl: number;
  feesAndSlippage: number;
  netPnl: number;
  netPnlPct: number;
  exitReason: ExitReason;
}

export interface ExecutionMarker {
  barIndex: number;
  time: number; // seconds UTC
  type: 'BUY' | 'SELL';
  price: number;
  quantity: number;
  reason: string;
  netPnl?: number;
  netPnlPct?: number;
  tradeId?: number;
}

export interface EquityPoint {
  time: number; // seconds UTC
  equity: number;
  drawdownPct: number;
  openPositionsCount?: number;
  capitalUtilizationPct?: number;
  buyAndHoldEquity?: number;
}

export interface BacktestMetrics {
  netProfitUsd: number;
  netProfitPct: number;
  buyAndHoldPct: number;
  winRatePct: number;
  profitFactor: number | null; // null represents infinity (wins > 0, losses === 0)
  maxDrawdownPct: number;
  maxDrawdownUsd: number;
  sharpeRatio: number;
  expectancyUsd: number;
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  avgWinUsd: number;
  avgLossUsd: number;
  totalFeesAndSlippageUsd: number;
  finalEquity: number;
  rejectedOrders: number;
}

export interface SplitBacktestData {
  splitMode: Exclude<SplitMode, 'off'>;
  isRatio: number;
  splitIndex: number;
  splitTime: number; // candles[splitIndex].time (seconds UTC)
  inSample: BacktestResult;
  outOfSample: BacktestResult;
  validationStatus: ValidationStatus;
}

export interface BacktestResult {
  config: BacktestConfig;
  candles: Candle[];
  trades: Trade[];
  markers: ExecutionMarker[];
  equityCurve: EquityPoint[];
  metrics: BacktestMetrics;
  exchangeRules: ExchangeSymbolRules;
  loadedTimeframes: Timeframe[];
  executionTimeMs: number;
  split?: SplitBacktestData;
}

export interface AssetBreakdownRow {
  symbol: string;
  trades: number;
  winningTrades: number;
  losingTrades: number;
  winRatePct: number;
  netPnlUsd: number;
  pnlSharePct: number;
  profitFactor: number | null;
  avgWinUsd: number;
  avgLossUsd: number;
  feesAndSlippageUsd: number;
  buyAndHoldPct: number;
  candlesCount: number;
}

export interface PortfolioSymbolChartData {
  symbol: string;
  candles: Candle[];
  markers: ExecutionMarker[];
  exchangeRules: ExchangeSymbolRules;
}

export interface PortfolioMetricsExtra {
  avgOpenPositions: number;
  maxOpenPositions: number;
  avgCapitalUtilizationPct: number;
  activeSymbolsCount: number;
  totalSymbolsRequested: number;
  allocationMode: PortfolioAllocationMode;
  entryPriority?: EntryPriorityMode;
  skippedBySlotOrCashCap: number;
  skippedByMinNotional: number;
}

export interface PortfolioSplitData {
  splitMode: Exclude<SplitMode, 'off'>;
  isRatio: number;
  splitIndex: number;
  splitTime: number; // seconds UTC
  inSample: PortfolioBacktestResult;
  outOfSample: PortfolioBacktestResult;
  validationStatus: ValidationStatus;
}

export interface PortfolioBacktestResult {
  kind: 'portfolio';
  config: BacktestConfig;
  symbols: string[];
  timeline: number[]; // sorted UTC openTimes (ms)
  equityCurve: EquityPoint[];
  trades: Trade[];
  metrics: BacktestMetrics;
  portfolioMetrics: PortfolioMetricsExtra;
  assetBreakdown: AssetBreakdownRow[];
  symbolCharts: Record<string, PortfolioSymbolChartData>;
  /** True when server stripped raw per-symbol candles for compact JSON and serves them on demand */
  symbolChartsLazy?: boolean;
  loadedTimeframes: Timeframe[];
  executionTimeMs: number;
  split?: PortfolioSplitData;
}

export type AnyBacktestResult = BacktestResult | PortfolioBacktestResult;

export function isPortfolioResult(
  result: AnyBacktestResult | null
): result is PortfolioBacktestResult {
  return result !== null && 'kind' in result && result.kind === 'portfolio';
}

export type ExecutionMode = 'browser' | 'server';

export type ServerJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface ServerJobConfigPreview {
  mode: BacktestMode;
  symbol?: string;
  symbolsCount?: number;
  symbolsPreview?: string;
  timeframe: Timeframe;
  startDate: string;
  endDate: string;
  initialCapital: number;
  splitMode: SplitMode;
  allocationMode?: PortfolioAllocationMode;
  entryPriority?: EntryPriorityMode;
}

export interface ServerJobSummaryMetrics {
  netProfitUsd: number;
  netProfitPct: number;
  winRatePct: number;
  maxDrawdownPct: number;
  profitFactor: number | null;
  totalTrades: number;
  finalEquity: number;
}

export interface ServerJobSummary {
  id: string;
  status: ServerJobStatus;
  progressText: string;
  progressPct: number;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  error: string | null;
  summaryMetrics: ServerJobSummaryMetrics | null;
  configPreview: ServerJobConfigPreview;
}

export interface ServerJobDetail extends ServerJobSummary {
  config?: BacktestConfig;
  code?: string;
  compiledInfo?: TranspileResult | null;
  result?: AnyBacktestResult | null;
}

export interface ServerHealthResponse {
  ok: boolean;
  status?: string;
  mode: 'server';
  activeJobs: number;
  totalJobs: number;
}

export interface TranspileResult {
  compiledCode: string;
  detectedLanguage: string;
  requiredTimeframes: Timeframe[];
  summary: string;
  fromCache: boolean;
  isNativeJs: boolean;
}

export interface FetchProgress {
  timeframe: Timeframe;
  loaded: number;
  estimatedTotal: number;
  page: number;
  symbol?: string;
  completedSymbols?: number;
  totalSymbols?: number;
}

export interface SeriesView {
  candles: readonly Candle[];
  opens: readonly number[];
  highs: readonly number[];
  lows: readonly number[];
  closes: readonly number[];
  volumes: readonly number[];
}

export interface MtfContextView extends SeriesView {
  index: number;
  candle: Candle;
  cached: <T>(key: string, compute: (series: SeriesView) => T) => T;
}

export interface IndicatorLibrary {
  SMA: (source: readonly number[], length: number) => number[];
  EMA: (source: readonly number[], length: number) => number[];
  RMA: (source: readonly number[], length: number) => number[];
  WMA: (source: readonly number[], length: number) => number[];
  RSI: (source: readonly number[], length?: number) => number[];
  MACD: (
    source: readonly number[],
    fastLength?: number,
    slowLength?: number,
    signalLength?: number
  ) => { macd: number[]; signal: number[]; histogram: number[] };
  ATR: (candles: readonly Candle[], length?: number) => number[];
  BollingerBands: (
    source: readonly number[],
    length?: number,
    mult?: number
  ) => { upper: number[]; middle: number[]; lower: number[] };
  VWAP: (candles: readonly Candle[]) => number[];
  SuperTrend: (
    candles: readonly Candle[],
    period?: number,
    multiplier?: number
  ) => { supertrend: number[]; direction: number[] };
  Stochastic: (
    candles: readonly Candle[],
    kLength?: number,
    kSmooth?: number,
    dSmooth?: number
  ) => { k: number[]; d: number[] };
  ADX: (
    candles: readonly Candle[],
    diLength?: number,
    adxSmoothing?: number
  ) => { adx: number[]; plusDI: number[]; minusDI: number[] };
  Highest: (source: readonly number[], length: number) => number[];
  Lowest: (source: readonly number[], length: number) => number[];
  Crossover: {
    (seriesA: readonly number[], seriesB: readonly number[], index: number): boolean;
    (seriesA: readonly number[], seriesB: readonly number[]): boolean[];
  };
  Crossunder: {
    (seriesA: readonly number[], seriesB: readonly number[], index: number): boolean;
    (seriesA: readonly number[], seriesB: readonly number[]): boolean[];
  };
}

export interface StrategyContext {
  i: number;
  candle: Candle;
  candles: readonly Candle[];
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  opens: readonly number[];
  highs: readonly number[];
  lows: readonly number[];
  closes: readonly number[];
  volumes: readonly number[];
  state: Record<string, unknown>;
  position: PositionSnapshot;
  cash: number;
  equity: number;
  initialCapital: number;
  timeframe: Timeframe;
  symbol: string;
  ind: IndicatorLibrary;
  cached: <T>(key: string, compute: (series: SeriesView) => T) => T;
  mtf: (tf: Timeframe) => MtfContextView | null;
  buy: (options?: BuyOptions) => void;
  sell: (options?: SellOptions) => void;
  setStopLoss: (price: number | null) => void;
  setTakeProfit: (price: number | null) => void;
  setTrailingStop: (pct: number | null, offset?: number | null) => void;
}
