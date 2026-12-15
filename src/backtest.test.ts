import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ADX,
  ATR,
  BollingerBands,
  Crossover,
  Crossunder,
  EMA,
  Highest,
  Lowest,
  MACD,
  RMA,
  RSI,
  SMA,
  Stochastic,
  SuperTrend,
  VWAP,
  WMA,
} from './indicators';
import {
  buildNonRepaintingMtfAlignment,
  floorToStep,
  runBacktestSync,
} from './backtestEngine';
import {
  clearMarketDataCaches,
  fetchPortfolioMarketData,
  getPortfolioMemoryWarning,
  normalizeAndDeduplicateCandles,
  parsePortfolioSymbols,
  TOP_10_SPOT_PRESET,
  TOP_10_SPOT_SYMBOLS,
  TOP_30_SPOT_PRESET,
  TOP_30_SPOT_SYMBOLS,
  TOP_50_SPOT_PRESET,
  TOP_50_SPOT_SYMBOLS,
} from './binanceApi';
import {
  buildUnifiedTimeline,
  computeEntryPriorityScore,
  runPortfolioBacktestSync,
  sliceInSamplePortfolioAssets,
} from './portfolioEngine';
import { extractReferencedTimeframes, hashStrategySource, isNativeOnCandleJs } from './transpiler';
import { buildTradesCsv } from './utils/format';
import {
  classifyValidationStatus,
  computeSplitIndex,
  sliceInSampleMtfCandles,
} from './utils/splitValidation';
import type { BacktestConfig, BacktestMetrics, Candle, ExchangeSymbolRules } from './types';

function makeCandles(
  ohlc: Array<[number, number, number, number, number?]>,
  intervalMs = 3_600_000,
  startMs = Date.UTC(2026, 0, 1, 0, 0, 0)
): Candle[] {
  return ohlc.map(([open, high, low, close, volume = 100], idx) => {
    const openTime = startMs + idx * intervalMs;
    return {
      time: Math.floor(openTime / 1000),
      openTime,
      closeTime: openTime + intervalMs - 1,
      open,
      high,
      low,
      close,
      volume,
    };
  });
}

const DEFAULT_RULES: ExchangeSymbolRules = {
  symbol: 'BTCUSDT',
  baseAsset: 'BTC',
  quoteAsset: 'USDT',
  stepSize: 0.00001,
  tickSize: 0.01,
  minNotional: 5,
};

const BASE_CONFIG: BacktestConfig = {
  symbol: 'BTCUSDT',
  timeframe: '1h',
  startDate: '2026-01-01',
  endDate: '2026-01-10',
  initialCapital: 10_000,
  feePct: 0.1,
  slippagePct: 0.05,
};

// ============================================================
// 1. Deterministic Indicator Tests
// ============================================================

test('SMA, EMA, RMA, WMA preserve NaN warm-up and match exact math', () => {
  const src = [10, 20, 30, 40, 50];
  const sma3 = SMA(src, 3);
  assert.ok(Number.isNaN(sma3[0]) && Number.isNaN(sma3[1]));
  assert.equal(sma3[2], 20);
  assert.equal(sma3[3], 30);
  assert.equal(sma3[4], 40);

  const ema3 = EMA(src, 3);
  assert.ok(Number.isNaN(ema3[0]) && Number.isNaN(ema3[1]));
  assert.equal(ema3[2], 20); // SMA seed
  assert.equal(ema3[3], 30); // alpha=0.5: 0.5*40 + 0.5*20 = 30
  assert.equal(ema3[4], 40); // 0.5*50 + 0.5*30 = 40

  const rma3 = RMA(src, 3);
  assert.ok(Number.isNaN(rma3[1]));
  assert.equal(rma3[2], 20);
  assert.ok(Math.abs(rma3[3] - (20 * 2 + 40) / 3) < 1e-10);

  const wma3 = WMA(src, 3);
  assert.ok(Number.isNaN(wma3[1]));
  // (1*10 + 2*20 + 3*30) / 6 = 140 / 6
  assert.ok(Math.abs(wma3[2] - 140 / 6) < 1e-10);
});

test('RSI, MACD, BollingerBands, Highest, Lowest, Crossover/Crossunder handle warm-up & thresholds', () => {
  const rising = Array.from({ length: 40 }, (_, i) => 100 + i * 2);
  const rsi = RSI(rising, 14);
  assert.ok(Number.isNaN(rsi[13]));
  assert.equal(rsi[14], 100);

  const macd = MACD(rising, 12, 26, 9);
  assert.ok(Number.isNaN(macd.macd[24]));
  assert.ok(Number.isFinite(macd.macd[25]));
  assert.ok(Number.isNaN(macd.signal[32]));
  assert.ok(Number.isFinite(macd.signal[33]));
  assert.ok(Math.abs(macd.histogram[33] - (macd.macd[33] - macd.signal[33])) < 1e-10);

  const bb = BollingerBands([10, 10, 10, 10, 10], 5, 2);
  assert.equal(bb.middle[4], 10);
  assert.equal(bb.upper[4], 10);
  assert.equal(bb.lower[4], 10);

  const hh = Highest([5, 12, 8, 20, 15], 3);
  assert.ok(Number.isNaN(hh[1]));
  assert.equal(hh[2], 12);
  assert.equal(hh[3], 20);
  assert.equal(hh[4], 20);

  const ll = Lowest([5, 12, 8, 20, 15], 3);
  assert.equal(ll[2], 5);
  assert.equal(ll[3], 8);
  assert.equal(ll[4], 8);

  const a = [NaN, 10, 20, 30, 15];
  const b = [NaN, 15, 20, 25, 20];
  assert.equal(Crossover(a, b, 1), false);
  assert.equal(Crossover(a, b, 2), false);
  assert.equal(Crossover(a, b, 3), true); // 20<=20 && 30>25
  assert.equal(Crossunder(a, b, 4), true); // 30>=25 && 15<20
  assert.equal(Crossover(a, 25, 3), true); // scalar threshold support
});

test('ATR, VWAP (UTC daily reset), SuperTrend, Stochastic, and ADX compute finite values', () => {
  const raw: Array<[number, number, number, number, number]> = [];
  for (let i = 0; i < 40; i++) {
    const base = 100 + Math.sin(i / 4) * 10 + i * 0.5;
    raw.push([base, base + 3, base - 2, base + 1, 50 + i]);
  }
  const candles = makeCandles(raw, 3_600_000, Date.UTC(2026, 0, 1, 20, 0, 0));

  const atr = ATR(candles, 14);
  assert.ok(Number.isNaN(atr[12]));
  assert.ok(atr[13] > 0);

  const vwap = VWAP(candles);
  // Bar 4 starts a new UTC day (20:00 + 4h = 00:00 next day) -> resets to bar 4's typical price
  const tp4 = (candles[4].high + candles[4].low + candles[4].close) / 3;
  assert.ok(Math.abs(vwap[4] - tp4) < 1e-10);

  const st = SuperTrend(candles, 10, 3);
  assert.ok(Number.isNaN(st.direction[8]));
  assert.ok(st.direction[9] === 1 || st.direction[9] === -1);

  const stoch = Stochastic(candles, 14, 1, 3);
  assert.ok(Number.isNaN(stoch.k[12]));
  assert.ok(stoch.k[13] >= 0 && stoch.k[13] <= 100);
  assert.ok(Number.isFinite(stoch.d[15]));

  const adx = ADX(candles, 14, 14);
  assert.ok(Number.isFinite(adx.plusDI[15]));
  assert.ok(Number.isFinite(adx.minusDI[15]));
  assert.ok(Number.isFinite(adx.adx[30]));
});

// ============================================================
// 2. Spot Execution Engine Fidelity Tests
// ============================================================

test('Zero look-ahead bias: ctx.candles is strictly bounded and orders fill at next candle OPEN', () => {
  const candles = makeCandles([
    [100, 105, 95, 102],   // bar 0: strategy signals BUY
    [110, 115, 108, 112],  // bar 1: BUY fills at OPEN = 110; strategy signals SELL
    [120, 125, 118, 121],  // bar 2: SELL fills at OPEN = 120
    [121, 122, 119, 120],  // bar 3
  ]);

  const strategy = `
    function onCandle(ctx) {
      if (ctx.candles[ctx.i + 1] !== undefined || ctx.candles.length !== ctx.i + 1) {
        throw new Error('Look-ahead bias detected at bar ' + ctx.i);
      }
      if (ctx.i === 0) ctx.buy();
      if (ctx.i === 1) ctx.sell();
    }
  `;

  const res = runBacktestSync({
    config: { ...BASE_CONFIG, feePct: 0.1, slippagePct: 0.05 },
    candles,
    compiledCode: strategy,
    exchangeRules: DEFAULT_RULES,
  });

  assert.equal(res.trades.length, 1);
  const t = res.trades[0];
  assert.equal(t.entryIndex, 1);
  assert.equal(t.rawEntryPrice, 110);
  assert.ok(Math.abs(t.entryPrice - 110 * 1.0005) < 1e-10);
  assert.equal(t.exitIndex, 2);
  assert.equal(t.rawExitPrice, 120);
  assert.ok(Math.abs(t.exitPrice - 120 * 0.9995) < 1e-10);
  assert.equal(t.exitReason, 'Signal');

  // Exact accounting identity: Gross PnL - (Fees + Slippage) === Net PnL
  assert.ok(Math.abs(t.grossPnl - t.feesAndSlippage - t.netPnl) < 1e-8);
  assert.ok(Math.abs(res.metrics.netProfitUsd - t.netPnl) < 1e-8);
  assert.ok(Math.abs(res.metrics.totalFeesAndSlippageUsd - t.feesAndSlippage) < 1e-8);
});

test('Worst-Case Tie-Breaker: when SL and TP both fall inside [low, high], Stop Loss wins', () => {
  const candles = makeCandles([
    [100, 102, 99, 100],   // bar 0: BUY with SL=95, TP=110
    [100, 115, 90, 108],   // bar 1: fills at 100, then same bar hits both low 90 <= 95 AND high 115 >= 110!
    [108, 112, 107, 110],
  ]);

  const strategy = `
    function onCandle(ctx) {
      if (ctx.i === 0) ctx.buy({ stopLoss: 95, takeProfit: 110 });
    }
  `;

  const res = runBacktestSync({
    config: { ...BASE_CONFIG, feePct: 0.1, slippagePct: 0.05 },
    candles,
    compiledCode: strategy,
    exchangeRules: DEFAULT_RULES,
  });

  assert.equal(res.trades.length, 1);
  assert.equal(res.trades[0].exitReason, 'Stop Loss');
  assert.equal(res.trades[0].rawExitPrice, 95);
  assert.ok(res.trades[0].netPnl < 0);
});

test('Gap Handling: candle opening below Stop Loss fills at candle OPEN (with slippage), not ideal SL', () => {
  const candles = makeCandles([
    [100, 101, 99, 100],   // bar 0: BUY with SL = 95
    [100, 102, 98, 101],   // bar 1: BUY fills at 100 (no SL hit)
    [88, 94, 86, 92],      // bar 2: gaps down to OPEN = 88 < SL 95 -> MUST fill at 88!
  ]);

  const strategy = `
    function onCandle(ctx) {
      if (ctx.i === 0) ctx.buy({ stopLoss: 95 });
    }
  `;

  const res = runBacktestSync({
    config: { ...BASE_CONFIG, feePct: 0.1, slippagePct: 0.1 },
    candles,
    compiledCode: strategy,
    exchangeRules: DEFAULT_RULES,
  });

  assert.equal(res.trades.length, 1);
  assert.equal(res.trades[0].exitReason, 'Stop Loss');
  assert.equal(res.trades[0].rawExitPrice, 88);
  assert.ok(Math.abs(res.trades[0].exitPrice - 88 * 0.999) < 1e-10);
});

test('Trailing Stop updates conservatively after bar checks and triggers on pullback', () => {
  const candles = makeCandles([
    [100, 101, 99, 100],   // bar 0: BUY with 5% trailing stop
    [100, 120, 99, 118],   // bar 1: fills at 100, low 99 > 95 (safe), then high watermark updates to 120 -> new trail = 114
    [118, 119, 113, 115],  // bar 2: low 113 <= 114 -> Trailing Stop triggered at 114
  ]);

  const strategy = `
    function onCandle(ctx) {
      if (ctx.i === 0) ctx.buy({ trailingStopPct: 5 });
    }
  `;

  const res = runBacktestSync({
    config: { ...BASE_CONFIG, feePct: 0, slippagePct: 0 },
    candles,
    compiledCode: strategy,
    exchangeRules: DEFAULT_RULES,
  });

  assert.equal(res.trades.length, 1);
  assert.equal(res.trades[0].exitReason, 'Trailing Stop');
  assert.ok(Math.abs(res.trades[0].rawExitPrice - 114) < 1e-10);
  assert.ok(res.trades[0].netPnl > 0);
});

test('Spot-Only rules: rejects orders below minNotional and enforces stepSize precision', () => {
  assert.equal(floorToStep(0.12345678, 0.0001), 0.1234);

  const candles = makeCandles([
    [100, 101, 99, 100],
    [100, 105, 99, 104],
    [104, 106, 102, 105],
  ]);

  const tinyOrderStrategy = `
    function onCandle(ctx) {
      if (ctx.i === 0) ctx.buy({ usdtAmount: 3 }); // Below Binance 5 USDT minNotional
    }
  `;

  const res = runBacktestSync({
    config: BASE_CONFIG,
    candles,
    compiledCode: tinyOrderStrategy,
    exchangeRules: DEFAULT_RULES,
  });

  assert.equal(res.trades.length, 0);
  assert.equal(res.metrics.rejectedOrders, 1);
  assert.equal(res.metrics.finalEquity, BASE_CONFIG.initialCapital);
});

test('Zero-trades edge case produces clean numeric metrics and accurate Buy & Hold', () => {
  const candles = makeCandles([
    [100, 105, 98, 102],
    [102, 115, 101, 112],
    [112, 125, 110, 120],
  ]);

  const res = runBacktestSync({
    config: BASE_CONFIG,
    candles,
    compiledCode: 'function onCandle(ctx) {}',
    exchangeRules: DEFAULT_RULES,
  });

  assert.equal(res.metrics.totalTrades, 0);
  assert.equal(res.metrics.netProfitUsd, 0);
  assert.equal(res.metrics.winRatePct, 0);
  assert.equal(res.metrics.profitFactor, 0);
  assert.equal(res.metrics.expectancyUsd, 0);
  assert.equal(res.metrics.sharpeRatio, 0);
  assert.ok(Math.abs(res.metrics.buyAndHoldPct - 20) < 1e-10);
});

test('Multi-Timeframe alignment strictly uses already-closed HTF bars (zero MTF repainting)', () => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);
  // 8 base 1h candles (00:00..07:59)
  const base1h = makeCandles(
    Array.from({ length: 8 }, (_, i) => [100 + i, 102 + i, 99 + i, 101 + i]),
    3_600_000,
    start
  );
  // 2 HTF 4h candles: bar 0 covers 00:00..03:59:59.999, bar 1 covers 04:00..07:59:59.999
  const htf4h = makeCandles(
    [
      [100, 105, 99, 104],
      [104, 110, 103, 108],
    ],
    14_400_000,
    start
  );

  const alignment = buildNonRepaintingMtfAlignment(base1h, htf4h);
  // Bars 0, 1, 2 (00:59, 01:59, 02:59) -> NO 4h bar closed yet (-1)
  assert.equal(alignment[0], -1);
  assert.equal(alignment[1], -1);
  assert.equal(alignment[2], -1);
  // Bar 3 closes at 03:59:59.999 -> 4h bar 0 is now closed!
  assert.equal(alignment[3], 0);
  assert.equal(alignment[4], 0);
  assert.equal(alignment[5], 0);
  assert.equal(alignment[6], 0);
  // Bar 7 closes at 07:59:59.999 -> 4h bar 1 is now closed!
  assert.equal(alignment[7], 1);
});

test('Binance kline deduplication, transpiler detection, and CSV formatting', () => {
  const t0 = Date.UTC(2026, 0, 1, 0, 0, 0);
  const t1 = t0 + 3_600_000;
  const candles = normalizeAndDeduplicateCandles(
    [
      [t1, '102', '106', '101', '105', '50', t1 + 3_599_999],
      [t0, '100', '103', '99', '102', '40', t0 + 3_599_999],
      [t0, '100', '103', '99', '102', '40', t0 + 3_599_999], // duplicate
    ],
    t0,
    t1 + 3_599_999
  );
  assert.equal(candles.length, 2);
  assert.equal(candles[0].openTime, t0);
  assert.equal(candles[1].openTime, t1);

  assert.equal(isNativeOnCandleJs('function onCandle(ctx) { if (ctx.i === 0) ctx.buy(); }'), true);
  assert.equal(isNativeOnCandleJs('//@version=5\nstrategy("Test")\nema1 = ta.ema(close, 9)'), false);
  assert.equal(isNativeOnCandleJs('import pandas as pd\ndef on_candle(df): pass'), false);
  assert.deepEqual(
    extractReferencedTimeframes(`function onCandle(ctx) { const h = ctx.mtf('4h'); const d = ctx.mtf("1d"); }`),
    ['4h', '1d']
  );
  assert.equal(hashStrategySource('abc'), hashStrategySource('  abc  '));

  const csv = buildTradesCsv(
    [
      {
        id: 1,
        entryIndex: 1,
        exitIndex: 2,
        entryTime: t0,
        exitTime: t1,
        entryPrice: 100.05,
        exitPrice: 109.945,
        rawEntryPrice: 100,
        rawExitPrice: 110,
        quantity: 1,
        grossPnl: 10,
        feesAndSlippage: 0.315,
        netPnl: 9.685,
        netPnlPct: 9.68,
        exitReason: 'Take Profit',
      },
    ],
    'BTCUSDT'
  );
  assert.ok(csv.includes('Trade #,Symbol,Entry Time (UTC)'));
  assert.ok(csv.includes('BTCUSDT'));
  assert.ok(csv.includes('Take Profit'));
});

// ============================================================
// 3. Zero-Leakage IS / OOS Validation Split Tests
// ============================================================

test('tradeStartIndex warms up indicators across [0..start-1] without trading or recording equity before start', () => {
  // 25 candles: bars 0..19 drop from 100 to 81; bar 20 opens at 200 and rises to 240 at bar 24
  const ohlc: Array<[number, number, number, number]> = [];
  for (let i = 0; i < 20; i++) {
    const p = 100 - i;
    ohlc.push([p, p + 1, p - 1, p]);
  }
  ohlc.push([200, 205, 198, 202]); // bar 20 (tradeStartIndex) -> signals buy
  ohlc.push([210, 215, 208, 212]); // bar 21 -> fills buy at 210, signals sell
  ohlc.push([220, 225, 218, 222]); // bar 22 -> fills sell at 220
  ohlc.push([230, 235, 228, 232]); // bar 23
  ohlc.push([235, 242, 234, 240]); // bar 24 -> close 240 (Buy & Hold from bar 20 open 200 = +20%)

  const candles = makeCandles(ohlc);

  const strategy = `
    function onCandle(ctx) {
      if (ctx.i < 20) {
        throw new Error('onCandle must never execute before tradeStartIndex');
      }
      // Verify 15-bar SMA is ALREADY warmed up at bar 20 using pre-start candles [6..20]
      const sma15 = ctx.cached('sma_15', (s) => ctx.ind.SMA(s.closes, 15));
      if (ctx.i === 20) {
        if (!Number.isFinite(sma15[20])) {
          throw new Error('Indicator failed to warm up across pre-start bars');
        }
        if (ctx.cash !== ctx.initialCapital || ctx.position.qty !== 0) {
          throw new Error('Portfolio must start fresh at tradeStartIndex');
        }
        ctx.buy();
      }
      if (ctx.i === 21) ctx.sell();
    }
  `;

  const res = runBacktestSync({
    config: { ...BASE_CONFIG, feePct: 0.1, slippagePct: 0.05 },
    candles,
    compiledCode: strategy,
    exchangeRules: DEFAULT_RULES,
    tradeStartIndex: 20,
  });

  // Only bars [20..24] (5 candles) are recorded in candles & equityCurve
  assert.equal(res.candles.length, 5);
  assert.equal(res.equityCurve.length, 5);
  assert.equal(res.candles[0].openTime, candles[20].openTime);
  assert.equal(res.equityCurve[0].time, candles[20].time);

  // Buy & Hold strictly uses candles[20].open (200) -> candles[24].close (240) = +20%
  assert.ok(Math.abs(res.metrics.buyAndHoldPct - 20) < 1e-10);

  // Trade & marker indices normalized relative to OOS candles slice
  assert.equal(res.trades.length, 1);
  assert.equal(res.trades[0].entryIndex, 1); // bar 21 -> index 1 in OOS slice
  assert.equal(res.trades[0].exitIndex, 2);  // bar 22 -> index 2 in OOS slice
  assert.equal(res.trades[0].rawEntryPrice, 210);
  assert.equal(res.trades[0].rawExitPrice, 220);
  assert.equal(res.markers[0].barIndex, 1);
  assert.equal(res.markers[1].barIndex, 2);
});

test('computeSplitIndex validates 20-candle minimum and sliceInSampleMtfCandles prevents OOS leakage', () => {
  assert.equal(computeSplitIndex(100, '70/30'), 70);
  assert.equal(computeSplitIndex(100, '80/20'), 80);
  assert.equal(computeSplitIndex(100, '60/40'), 60);

  // 90 candles at 80/20 -> 72 IS, 18 OOS (< 20) -> must throw clear error
  assert.throws(() => computeSplitIndex(90, '80/20'), /at least 20 candles/);
  assert.throws(() => computeSplitIndex(30, '60/40'), /at least 20 candles/);

  const start = Date.UTC(2026, 0, 1, 0, 0, 0);
  const htf = makeCandles(
    [
      [100, 105, 99, 104], // closes at +4h - 1ms
      [104, 110, 103, 108], // closes at +8h - 1ms
      [108, 115, 107, 112], // closes at +12h - 1ms (future OOS!)
    ],
    14_400_000,
    start
  );
  const cutoff = start + 8 * 3_600_000 - 1;
  const sliced = sliceInSampleMtfCandles({ '4h': htf }, cutoff);
  assert.equal(sliced['4h']?.length, 2);
  assert.ok(sliced['4h']!.every((c) => c.closeTime <= cutoff));
});

test('classifyValidationStatus enforces Insufficient Sample, Consistent, Overfit Risk, and Unprofitable rules', () => {
  const mkMetrics = (overrides: Partial<BacktestMetrics>): BacktestMetrics => ({
    netProfitUsd: 0,
    netProfitPct: 0,
    buyAndHoldPct: 0,
    winRatePct: 50,
    profitFactor: 1,
    maxDrawdownPct: 5,
    maxDrawdownUsd: 500,
    sharpeRatio: 1,
    expectancyUsd: 0,
    totalTrades: 10,
    winningTrades: 5,
    losingTrades: 5,
    avgWinUsd: 100,
    avgLossUsd: -100,
    totalFeesAndSlippageUsd: 50,
    finalEquity: 10_000,
    rejectedOrders: 0,
    ...overrides,
  });

  // Insufficient Sample: OOS trades < 5
  assert.equal(
    classifyValidationStatus(
      mkMetrics({ netProfitUsd: 500, profitFactor: 1.8 }),
      mkMetrics({ netProfitUsd: 300, profitFactor: 2.0, totalTrades: 4 })
    ),
    'Insufficient Sample'
  );

  // Consistent: IS > 0, OOS > 0, OOS PF >= 1.1 (or Infinity null)
  assert.equal(
    classifyValidationStatus(
      mkMetrics({ netProfitUsd: 500, profitFactor: 1.4 }),
      mkMetrics({ netProfitUsd: 250, profitFactor: 1.15, totalTrades: 6 })
    ),
    'Consistent'
  );
  assert.equal(
    classifyValidationStatus(
      mkMetrics({ netProfitUsd: 500, profitFactor: 1.4 }),
      mkMetrics({ netProfitUsd: 250, profitFactor: null, totalTrades: 5 })
    ),
    'Consistent'
  );

  // Overfit Risk: IS > 0 while OOS < 0 or OOS PF < 1.0
  assert.equal(
    classifyValidationStatus(
      mkMetrics({ netProfitUsd: 800, profitFactor: 1.9 }),
      mkMetrics({ netProfitUsd: -120, profitFactor: 0.85, totalTrades: 8 })
    ),
    'Overfit Risk'
  );

  // Unprofitable: both IS and OOS negative
  assert.equal(
    classifyValidationStatus(
      mkMetrics({ netProfitUsd: -400, profitFactor: 0.7 }),
      mkMetrics({ netProfitUsd: -250, profitFactor: 0.6, totalTrades: 9 })
    ),
    'Unprofitable'
  );
});

// ============================================================
// 4. Multi-Asset Portfolio Mode Tests
// ============================================================

function makeRules(symbol: string, stepSize = 0.001, tickSize = 0.01): ExchangeSymbolRules {
  return {
    symbol,
    baseAsset: symbol.replace(/USDT$/, ''),
    quoteAsset: 'USDT',
    stepSize,
    tickSize,
    minNotional: 5,
  };
}

test('Portfolio Mode isolates per-symbol ctx.state (activeStop, cooldownUntil) and ctx.cached indicators', () => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);
  // Asset A trades around 100; Asset B trades around 500
  const candlesA = makeCandles(
    [
      [100, 102, 99, 100],
      [100, 104, 98, 103],
      [103, 106, 101, 105],
      [105, 108, 104, 107],
      [107, 110, 106, 109],
    ],
    3_600_000,
    start
  );
  const candlesB = makeCandles(
    [
      [500, 505, 495, 500],
      [500, 510, 498, 508],
      [508, 515, 505, 512],
      [512, 520, 510, 518],
      [518, 525, 515, 522],
    ],
    3_600_000,
    start
  );

  // Strategy sets activeStop and cooldownUntil on AAAUSDT at bar 0; BBBUSDT must NEVER see them!
  const strategy = `
    function onCandle(ctx) {
      const sma2 = ctx.cached('sma2', s => ctx.ind.SMA(s.closes, 2));
      if (ctx.i >= 1) {
        if (ctx.symbol === 'AAAUSDT' && sma2[ctx.i] > 200) {
          throw new Error('Indicator cache leaked from BBBUSDT into AAAUSDT');
        }
        if (ctx.symbol === 'BBBUSDT' && sma2[ctx.i] < 200) {
          throw new Error('Indicator cache leaked from AAAUSDT into BBBUSDT');
        }
      }

      if (ctx.symbol === 'AAAUSDT' && ctx.i === 0) {
        ctx.state.activeStop = 95;
        ctx.state.cooldownUntil = 999; // Permanently blocks AAAUSDT entries
      }

      if (ctx.symbol === 'BBBUSDT' && ctx.i === 0) {
        if (ctx.state.activeStop !== undefined || ctx.state.cooldownUntil !== undefined) {
          throw new Error('ctx.state leaked from AAAUSDT into BBBUSDT');
        }
      }

      const cooldown = typeof ctx.state.cooldownUntil === 'number' ? ctx.state.cooldownUntil : -1;
      if (ctx.i > cooldown && !ctx.position.isOpen && ctx.i === 1) {
        ctx.buy({ equityPct: 50 });
      }
      if (ctx.position.isOpen && ctx.i === 3) {
        ctx.sell();
      }
    }
  `;

  const res = runPortfolioBacktestSync({
    config: {
      ...BASE_CONFIG,
      mode: 'portfolio',
      allocationMode: 'shared_pool',
      maxOpenPositions: 5,
      maxAllocationPct: 50,
      feePct: 0.1,
      slippagePct: 0.05,
    },
    assets: [
      { symbol: 'AAAUSDT', candles: candlesA, exchangeRules: makeRules('AAAUSDT') },
      { symbol: 'BBBUSDT', candles: candlesB, exchangeRules: makeRules('BBBUSDT') },
    ],
    compiledCode: strategy,
  });

  // Only BBBUSDT should have traded because AAAUSDT had cooldownUntil = 999
  assert.equal(res.trades.length, 1);
  assert.equal(res.trades[0].symbol, 'BBBUSDT');
  const rowA = res.assetBreakdown.find((r) => r.symbol === 'AAAUSDT');
  const rowB = res.assetBreakdown.find((r) => r.symbol === 'BBBUSDT');
  assert.equal(rowA?.trades, 0);
  assert.equal(rowB?.trades, 1);
});

test('Shared Pool enforces cash conservation, Max Open Positions, Max Allocation %, exit-before-entry cash recycling, and deterministic relative-volume priority', () => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);
  // Build 25 bars so SMA(volume, 20) is warmed up by bar 20.
  // At bar 20 (signal bar T-1 for bar 21 open):
  //   AAAUSDT has volume 100 (relVol = 1.0)
  //   BBBUSDT has volume 500 (relVol ~ 4.17 -> HIGHEST)
  //   CCCUSDT has volume 250 (relVol ~ 2.33 -> SECOND)
  const makeAssetBars = (spikeVolAt20: number): Candle[] => {
    const ohlc: Array<[number, number, number, number, number]> = [];
    for (let i = 0; i < 25; i++) {
      const p = 100 + i;
      const vol = i === 20 ? spikeVolAt20 : 100;
      ohlc.push([p, p + 2, p - 1, p + 1, vol]);
    }
    return makeCandles(ohlc, 3_600_000, start);
  };

  // All 3 symbols signal BUY at bar 20 with equityPct: 80% (should be capped to maxAllocationPct = 30%)
  // With maxOpenPositions = 2, ONLY BBBUSDT (highest relVol) and CCCUSDT (2nd highest relVol) must fill!
  const strategy = `
    function onCandle(ctx) {
      if (ctx.i === 20 && !ctx.position.isOpen) {
        ctx.buy({ equityPct: 80 });
      }
      if (ctx.i === 22 && ctx.position.isOpen) {
        ctx.sell();
      }
    }
  `;

  const res = runPortfolioBacktestSync({
    config: {
      ...BASE_CONFIG,
      mode: 'portfolio',
      allocationMode: 'shared_pool',
      initialCapital: 10_000,
      maxOpenPositions: 2,
      maxAllocationPct: 30,
      feePct: 0.1,
      slippagePct: 0.05,
    },
    assets: [
      { symbol: 'AAAUSDT', candles: makeAssetBars(100), exchangeRules: makeRules('AAAUSDT') },
      { symbol: 'BBBUSDT', candles: makeAssetBars(500), exchangeRules: makeRules('BBBUSDT') },
      { symbol: 'CCCUSDT', candles: makeAssetBars(250), exchangeRules: makeRules('CCCUSDT') },
    ],
    compiledCode: strategy,
  });

  // Exactly 2 positions filled (maxOpenPositions = 2), 1 rejected (AAAUSDT)
  assert.equal(res.trades.length, 2);
  assert.equal(res.metrics.rejectedOrders, 1);
  assert.equal(res.portfolioMetrics.maxOpenPositions, 2);

  const tradedSymbols = res.trades.map((t) => t.symbol).sort();
  assert.deepEqual(tradedSymbols, ['BBBUSDT', 'CCCUSDT']);

  // Each entry notional must be strictly capped <= 30% of 10,000 = 3,000 USDT
  for (const t of res.trades) {
    const entryCost = t.quantity * t.entryPrice * 1.001;
    assert.ok(entryCost <= 3000.01, `Entry cost ${entryCost} exceeded 30% max allocation cap`);
    assert.ok(entryCost >= 2950, `Entry cost ${entryCost} should utilize near 30% cap`);
  }

  // Exact cash conservation / accounting identity: finalEquity === initialCapital + sum(netPnl)
  const sumNetPnl = res.trades.reduce((acc, t) => acc + t.netPnl, 0);
  assert.ok(
    Math.abs(res.metrics.finalEquity - (10_000 + sumNetPnl)) < 1e-6,
    `Cash conservation mismatch: finalEquity=${res.metrics.finalEquity}, expected=${10_000 + sumNetPnl}`
  );

  // Verify CSV export includes exact per-trade symbols
  const csv = buildTradesCsv(res.trades, 'PORTFOLIO');
  assert.ok(csv.includes('BBBUSDT'));
  assert.ok(csv.includes('CCCUSDT'));
});

test('Shared Pool executes pending exits at open[T] before entries so freed cash is immediately reusable', () => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);
  const candlesA = makeCandles(
    [
      [100, 102, 99, 100],
      [100, 105, 99, 104], // bar 1: AAAUSDT fills BUY using 100% of cash; signals SELL at close
      [110, 112, 108, 110], // bar 2: AAAUSDT fills SELL at open=110 FIRST -> returns cash -> BBBUSDT fills BUY at open!
      [110, 115, 109, 114],
    ],
    3_600_000,
    start
  );
  const candlesB = makeCandles(
    [
      [50, 51, 49, 50],
      [50, 52, 49, 51], // bar 1: BBBUSDT signals BUY at close (same bar AAAUSDT signals SELL)
      [51, 56, 50, 55], // bar 2: BBBUSDT fills BUY at open=51 using cash freed by AAAUSDT's exit!
      [55, 60, 54, 59],
    ],
    3_600_000,
    start
  );

  const strategy = `
    function onCandle(ctx) {
      if (ctx.symbol === 'AAAUSDT' && ctx.i === 0) ctx.buy({ equityPct: 100 });
      if (ctx.symbol === 'AAAUSDT' && ctx.i === 1) ctx.sell();
      if (ctx.symbol === 'BBBUSDT' && ctx.i === 1) ctx.buy({ equityPct: 100 });
    }
  `;

  const res = runPortfolioBacktestSync({
    config: {
      ...BASE_CONFIG,
      mode: 'portfolio',
      allocationMode: 'shared_pool',
      initialCapital: 10_000,
      maxOpenPositions: 1,
      maxAllocationPct: 100,
      feePct: 0.1,
      slippagePct: 0,
    },
    assets: [
      { symbol: 'AAAUSDT', candles: candlesA, exchangeRules: makeRules('AAAUSDT') },
      { symbol: 'BBBUSDT', candles: candlesB, exchangeRules: makeRules('BBBUSDT') },
    ],
    compiledCode: strategy,
  });

  // Both trades MUST succeed even with maxOpenPositions = 1 and 100% allocation because exit runs BEFORE entry
  assert.equal(res.trades.length, 2);
  assert.equal(res.trades[0].symbol, 'AAAUSDT');
  assert.equal(res.trades[1].symbol, 'BBBUSDT');
  assert.equal(res.portfolioMetrics.maxOpenPositions, 1);
  assert.equal(res.metrics.rejectedOrders, 0);
});

test('Zero-leakage Portfolio IS / OOS split clips IS strictly and starts OOS fresh at initialCapital with warmed-up indicators', () => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);
  // 100 hourly bars across 2 assets (split 70/30 -> splitIndex = 70 -> 70 IS / 30 OOS)
  const makeTrendBars = (basePrice: number, step: number): Candle[] => {
    const ohlc: Array<[number, number, number, number, number]> = [];
    for (let i = 0; i < 100; i++) {
      const p = basePrice + i * step;
      ohlc.push([p, p + 2, p - 1, p + 1, 100]);
    }
    return makeCandles(ohlc, 3_600_000, start);
  };

  const assets = [
    {
      symbol: 'BTCUSDT',
      candles: makeTrendBars(100, 2),
      exchangeRules: makeRules('BTCUSDT'),
      mtfCandles: {
        '4h': makeCandles(
          Array.from({ length: 25 }, (_, idx) => [100 + idx * 8, 109 + idx * 8, 99 + idx * 8, 107 + idx * 8, 400]),
          14_400_000,
          start
        ),
      },
    },
    {
      symbol: 'ETHUSDT',
      candles: makeTrendBars(50, 1),
      exchangeRules: makeRules('ETHUSDT'),
      mtfCandles: {
        '4h': makeCandles(
          Array.from({ length: 25 }, (_, idx) => [50 + idx * 4, 55 + idx * 4, 49 + idx * 4, 53 + idx * 4, 400]),
          14_400_000,
          start
        ),
      },
    },
  ];

  const timeline = buildUnifiedTimeline(assets);
  const splitIndex = computeSplitIndex(timeline.length, '70/30');
  assert.equal(splitIndex, 70);
  const splitTimestamp = timeline[splitIndex];

  // IS assets must contain ZERO candles >= splitTimestamp (base or MTF)
  const isAssets = sliceInSamplePortfolioAssets(assets, splitTimestamp);
  for (const a of isAssets) {
    assert.equal(a.candles.length, 70);
    assert.ok(a.candles.every((c) => c.openTime < splitTimestamp));
    assert.ok(a.mtfCandles!['4h']!.every((c) => c.closeTime < splitTimestamp));
  }

  // Strategy opens a position in IS (bar 10) and sets ctx.state.carriedFlag = true;
  // In OOS (starting at bar 70), OOS must start with cash === initialCapital, position.isOpen === false,
  // ctx.state.carriedFlag === undefined, AND SMA(20) already warmed up!
  const strategy = `
    function onCandle(ctx) {
      const sma20 = ctx.cached('sma20', s => ctx.ind.SMA(s.closes, 20));
      if (ctx.i === 10) {
        ctx.state.carriedFlag = true;
        ctx.buy({ equityPct: 40 });
      }
      if (ctx.i === 70) {
        if (!Number.isFinite(sma20[70])) {
          throw new Error('OOS indicator failed to warm up across pre-split candles');
        }
        if (ctx.state.carriedFlag !== undefined) {
          throw new Error('OOS leaked ctx.state from IS');
        }
        if (ctx.position.isOpen) {
          throw new Error('OOS carried an open position across the split');
        }
        if (Math.abs(ctx.cash - ctx.initialCapital) > 1e-6) {
          throw new Error('OOS did not reset shared cash to initialCapital');
        }
        ctx.buy({ equityPct: 40 });
      }
      if (ctx.i === 75 && ctx.position.isOpen) {
        ctx.sell();
      }
    }
  `;

  const portfolioConfig: BacktestConfig = {
    ...BASE_CONFIG,
    mode: 'portfolio',
    allocationMode: 'shared_pool',
    initialCapital: 10_000,
    maxOpenPositions: 5,
    maxAllocationPct: 50,
  };

  const isRes = runPortfolioBacktestSync({
    config: portfolioConfig,
    assets: isAssets,
    compiledCode: strategy,
  });

  const oosRes = runPortfolioBacktestSync({
    config: portfolioConfig,
    assets,
    compiledCode: strategy,
    tradeStartTimestamp: splitTimestamp,
  });

  assert.equal(isRes.timeline.length, 70);
  assert.equal(oosRes.timeline.length, 30);
  assert.equal(oosRes.timeline[0], splitTimestamp);
  // Both symbols entered cleanly in OOS at bar 71 and exited at bar 76
  assert.equal(oosRes.trades.length, 2);
  assert.ok(oosRes.trades.every((t) => t.entryTime >= splitTimestamp));
});

test('Equal-Weight Isolated mode, late-listed symbol handling, and parsePortfolioSymbols validation work cleanly', () => {
  assert.deepEqual(
    parsePortfolioSymbols('btcusdt, ETHUSDT , solusdt, BTCUSDT'),
    ['BTCUSDT', 'ETHUSDT', 'SOLUSDT']
  );
  assert.throws(() => parsePortfolioSymbols('BTCUSDT'), /at least 2/);
  assert.throws(() => parsePortfolioSymbols('BTCUSDT, ETHBTC'), /USDT pair/);

  const start = Date.UTC(2026, 0, 1, 0, 0, 0);
  // BTCUSDT has 6 bars; NEWUSDT listed 3 bars late (only bars 3..5)
  const btcCandles = makeCandles(
    [
      [100, 102, 99, 101],
      [101, 105, 100, 104],
      [104, 108, 103, 107],
      [107, 112, 106, 111],
      [111, 116, 110, 115],
      [115, 120, 114, 119],
    ],
    3_600_000,
    start
  );
  const lateCandles = makeCandles(
    [
      [10, 11, 9.5, 10.5],
      [10.5, 12, 10.2, 11.8],
      [11.8, 13, 11.5, 12.6],
    ],
    3_600_000,
    start + 3 * 3_600_000
  );

  const strategy = `
    function onCandle(ctx) {
      if (ctx.i === 0 && !ctx.position.isOpen) ctx.buy();
    }
  `;

  const res = runPortfolioBacktestSync({
    config: {
      ...BASE_CONFIG,
      mode: 'portfolio',
      allocationMode: 'equal_weight',
      initialCapital: 10_000,
      feePct: 0.1,
      slippagePct: 0.05,
    },
    assets: [
      { symbol: 'BTCUSDT', candles: btcCandles, exchangeRules: makeRules('BTCUSDT') },
      { symbol: 'NEWUSDT', candles: lateCandles, exchangeRules: makeRules('NEWUSDT') },
    ],
    compiledCode: strategy,
  });

  // Both symbols ran independently with 5,000 USDT each and closed at End of Test
  assert.equal(res.portfolioMetrics.allocationMode, 'equal_weight');
  assert.equal(res.timeline.length, 6);
  assert.equal(res.trades.length, 2);
  assert.ok(res.metrics.finalEquity > 10_000);
  assert.equal(res.symbolCharts['NEWUSDT'].candles.length, 3);
});

// ============================================================
// 5. 50-Symbol Scaling, Entry Priority & Slot Contention Tests
// ============================================================

test('Portfolio presets (Top 10/30/50), 2-50 symbol parser bounds, and memory warning thresholds', () => {
  assert.equal(TOP_10_SPOT_SYMBOLS.length, 10);
  assert.equal(TOP_30_SPOT_SYMBOLS.length, 30);
  assert.equal(TOP_50_SPOT_SYMBOLS.length, 50);

  const parsed10 = parsePortfolioSymbols(TOP_10_SPOT_PRESET);
  const parsed30 = parsePortfolioSymbols(TOP_30_SPOT_PRESET);
  const parsed50 = parsePortfolioSymbols(TOP_50_SPOT_PRESET);
  assert.equal(parsed10.length, 10);
  assert.equal(parsed30.length, 30);
  assert.equal(parsed50.length, 50);

  // Exclude stablecoins and leveraged tokens
  const forbidden = /^(USDC|FDUSD|TUSD|BUSD|DAI|USDP|USDE|EUR|GBP|USD1)USDT$|(UP|DOWN|BULL|BEAR)USDT$/;
  for (const sym of parsed50) {
    assert.ok(!forbidden.test(sym), `Preset should not include stablecoin/leveraged token: ${sym}`);
  }

  // 51st symbol must fail validation cleanly
  assert.throws(
    () => parsePortfolioSymbols(`${TOP_50_SPOT_PRESET}, EXTRA51USDT`),
    /maximum of 50 symbols/
  );

  // Memory warning triggers strictly when >20 symbols AND <=15m AND >180 days
  assert.equal(getPortfolioMemoryWarning(20, '15m', '2025-01-01', '2025-12-31').warn, false);
  assert.equal(getPortfolioMemoryWarning(30, '1h', '2025-01-01', '2025-12-31').warn, false);
  assert.equal(getPortfolioMemoryWarning(30, '15m', '2025-07-01', '2025-12-01').warn, false);
  const warned = getPortfolioMemoryWarning(30, '15m', '2025-01-01', '2025-12-31');
  assert.equal(warned.warn, true);
  assert.ok(warned.rangeDays > 180);
  assert.ok(warned.estimatedCandles > 500_000);
});

test('50-symbol portfolio simulation runs end-to-end and fetchPortfolioMarketData enforces concurrency cap & memory cache', async () => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);
  const intervalMs = 86_400_000;
  const endMs = start + 30 * intervalMs - 1;

  // 1) Verify throttled concurrency (maxInFlight <= 3) and second-run cache hit (0 network calls)
  clearMarketDataCaches();
  const originalFetch = globalThis.fetch;
  let inFlight = 0;
  let maxInFlight = 0;
  let totalFetches = 0;

  const symbols50 = Array.from({ length: 50 }, (_, idx) => `SYM${idx + 1}USDT`);

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    totalFetches++;
    inFlight++;
    if (inFlight > maxInFlight) maxInFlight = inFlight;

    // Brief async delay so concurrent workers genuinely overlap
    await new Promise((r) => setTimeout(r, 2));

    try {
      if (url.includes('/exchangeInfo')) {
        const match = url.match(/symbol=([A-Z0-9]+)/);
        const sym = match?.[1] ?? 'SYM1USDT';
        return new Response(
          JSON.stringify({
            symbols: [
              {
                symbol: sym,
                status: 'TRADING',
                baseAsset: sym.replace(/USDT$/, ''),
                quoteAsset: 'USDT',
                filters: [
                  { filterType: 'LOT_SIZE', stepSize: '0.001' },
                  { filterType: 'PRICE_FILTER', tickSize: '0.01' },
                  { filterType: 'NOTIONAL', minNotional: '5' },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      // Return 30 daily klines
      const klines = Array.from({ length: 30 }, (_, i) => {
        const t = start + i * intervalMs;
        const p = 100 + i * 2;
        return [t, String(p), String(p + 3), String(p - 1), String(p + 1), '100', t + intervalMs - 1];
      });
      return new Response(JSON.stringify(klines), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    } finally {
      inFlight--;
    }
  }) as typeof fetch;

  try {
    const progressEvents: number[] = [];
    const assets = await fetchPortfolioMarketData({
      symbols: symbols50,
      timeframe: '1d',
      requiredMtf: [],
      startDate: '2026-01-01',
      endDate: '2026-01-30',
      startMs: start,
      endMs,
      concurrency: 3,
      onProgress: (info) => progressEvents.push(info.completed),
    });

    assert.equal(assets.length, 50);
    assert.ok(maxInFlight <= 3, `Expected max concurrency <= 3, observed ${maxInFlight}`);
    assert.ok(progressEvents.includes(50));

    const fetchesAfterColdRun = totalFetches;
    assert.ok(fetchesAfterColdRun > 0);

    // Second run with same key must hit in-memory cache with ZERO additional network calls
    const cachedAssets = await fetchPortfolioMarketData({
      symbols: symbols50,
      timeframe: '1d',
      requiredMtf: [],
      startDate: '2026-01-01',
      endDate: '2026-01-30',
      startMs: start,
      endMs,
      concurrency: 3,
    });
    assert.equal(cachedAssets.length, 50);
    assert.equal(totalFetches, fetchesAfterColdRun);

    // Run full 50-symbol Shared Pool portfolio backtest with Max Open Positions = 10
    const strategy = `
      function onCandle(ctx) {
        if (ctx.i === 22 && !ctx.position.isOpen) ctx.buy({ equityPct: 10 });
        if (ctx.i === 27 && ctx.position.isOpen) ctx.sell();
      }
    `;
    const res = runPortfolioBacktestSync({
      config: {
        ...BASE_CONFIG,
        mode: 'portfolio',
        timeframe: '1d',
        allocationMode: 'shared_pool',
        entryPriority: 'trend_efficiency',
        initialCapital: 100_000,
        maxOpenPositions: 10,
        maxAllocationPct: 10,
      },
      assets: cachedAssets,
      compiledCode: strategy,
    });

    assert.equal(res.symbols.length, 50);
    assert.equal(res.trades.length, 10);
    assert.equal(res.portfolioMetrics.maxOpenPositions, 10);
    assert.equal(res.portfolioMetrics.skippedBySlotOrCashCap, 40);
    assert.equal(res.portfolioMetrics.skippedByMinNotional, 0);
    assert.equal(res.metrics.rejectedOrders, 40);
  } finally {
    globalThis.fetch = originalFetch;
    clearMarketDataCaches();
  }
});

test('All 3 Entry Priority modes rank deterministically with alphabetical tie-break and zero look-ahead', () => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);

  // Build 25 bars for 3 distinct profiles up through closed bar 20 (entry fills at bar 21 open):
  // 1) SMOOTHUSDT: steady +1/bar climb from 100 -> 120 (ret20 = +20%, ER = 1.0, low ATR ~ 2.0, vol = 100)
  // 2) CHOPPYUSDT: same +20% 20-bar return (100 -> 120), but wild +/-8 whipsaws (low ER, huge ATR ~ 15, vol = 100)
  // 3) VOLSPIKEUSDT: flat/mild +4% return (100 -> 104), moderate ATR, huge 10x volume spike at bar 20 (vol = 1000)
  const makeSmooth = (bar21Mutated = false): Candle[] => {
    const ohlc: Array<[number, number, number, number, number]> = [];
    for (let i = 0; i < 25; i++) {
      const c = 100 + i;
      if (bar21Mutated && i === 21) {
        ohlc.push([121, 999, 1, 999, 999_999]);
      } else {
        ohlc.push([c - 0.5, c + 1, c - 1, c, 100]);
      }
    }
    return makeCandles(ohlc, 3_600_000, start);
  };

  const makeChoppy = (bar21Mutated = false): Candle[] => {
    const ohlc: Array<[number, number, number, number, number]> = [];
    for (let i = 0; i < 25; i++) {
      const trend = 100 + i;
      const zig = i === 0 || i === 20 ? 0 : i % 2 === 1 ? 8 : -8;
      const c = trend + zig;
      if (bar21Mutated && i === 21) {
        ohlc.push([121, 1000, 1, 1000, 999_999]);
      } else {
        ohlc.push([c - 1, c + 7, c - 7, c, 100]);
      }
    }
    return makeCandles(ohlc, 3_600_000, start);
  };

  const makeVolSpike = (): Candle[] => {
    const ohlc: Array<[number, number, number, number, number]> = [];
    for (let i = 0; i < 25; i++) {
      const c = 100 + i * 0.2;
      const vol = i === 20 ? 1000 : 100;
      ohlc.push([c - 0.2, c + 1, c - 1, c, vol]);
    }
    return makeCandles(ohlc, 3_600_000, start);
  };

  const smooth = makeSmooth(false);
  const smoothMutated = makeSmooth(true);
  const choppy = makeChoppy(false);
  const choppyMutated = makeChoppy(true);
  const volSpike = makeVolSpike();

  // Direct pure-function zero-look-ahead check: mutating bar 21 MUST NOT change bar 20 score in any mode
  for (const mode of ['trend_efficiency', 'risk_adjusted', 'relative_volume'] as const) {
    const s1 = computeEntryPriorityScore(
      smooth,
      20,
      SMA(smooth.map((c) => c.volume), 20),
      ATR(smooth, 14),
      mode
    );
    const s2 = computeEntryPriorityScore(
      smoothMutated,
      20,
      SMA(smoothMutated.map((c) => c.volume), 20),
      ATR(smoothMutated, 14),
      mode
    );
    assert.equal(s1, s2, `Look-ahead leak detected in mode ${mode}`);
  }

  const strategy = `
    function onCandle(ctx) {
      if (ctx.i === 20 && !ctx.position.isOpen) ctx.buy({ equityPct: 50 });
      if (ctx.i === 23 && ctx.position.isOpen) ctx.sell();
    }
  `;

  const runWithMode = (
    entryPriority: 'trend_efficiency' | 'risk_adjusted' | 'relative_volume',
    mutateBar21 = false
  ) =>
    runPortfolioBacktestSync({
      config: {
        ...BASE_CONFIG,
        mode: 'portfolio',
        allocationMode: 'shared_pool',
        entryPriority,
        initialCapital: 10_000,
        maxOpenPositions: 1,
        maxAllocationPct: 50,
      },
      assets: [
        { symbol: 'CHOPPYUSDT', candles: mutateBar21 ? choppyMutated : choppy, exchangeRules: makeRules('CHOPPYUSDT') },
        { symbol: 'SMOOTHUSDT', candles: mutateBar21 ? smoothMutated : smooth, exchangeRules: makeRules('SMOOTHUSDT') },
        { symbol: 'VOLSPIKEUSDT', candles: volSpike, exchangeRules: makeRules('VOLSPIKEUSDT') },
      ],
      compiledCode: strategy,
    });

  // 1) Trend-Efficiency Momentum -> SMOOTHUSDT beats CHOPPYUSDT & VOLSPIKEUSDT
  const resTE = runWithMode('trend_efficiency', false);
  const resTEMut = runWithMode('trend_efficiency', true);
  assert.equal(resTE.trades.length, 1);
  assert.equal(resTE.trades[0].symbol, 'SMOOTHUSDT');
  assert.equal(resTEMut.trades[0].symbol, 'SMOOTHUSDT'); // zero look-ahead confirmed
  assert.equal(resTE.portfolioMetrics.entryPriority, 'trend_efficiency');
  assert.equal(resTE.portfolioMetrics.skippedBySlotOrCashCap, 2);

  // 2) Risk-Adjusted Momentum (Return / ATR%) -> SMOOTHUSDT beats high-ATR CHOPPYUSDT & low-return VOLSPIKEUSDT
  const resRA = runWithMode('risk_adjusted', false);
  assert.equal(resRA.trades.length, 1);
  assert.equal(resRA.trades[0].symbol, 'SMOOTHUSDT');
  assert.equal(resRA.portfolioMetrics.entryPriority, 'risk_adjusted');

  // 3) Relative Volume (Legacy) -> VOLSPIKEUSDT beats SMOOTHUSDT & CHOPPYUSDT
  const resRV = runWithMode('relative_volume', false);
  assert.equal(resRV.trades.length, 1);
  assert.equal(resRV.trades[0].symbol, 'VOLSPIKEUSDT');
  assert.equal(resRV.portfolioMetrics.entryPriority, 'relative_volume');

  // 4) Exact tie-breaker -> alphabetical symbol wins deterministically regardless of input order
  const resTie = runPortfolioBacktestSync({
    config: {
      ...BASE_CONFIG,
      mode: 'portfolio',
      allocationMode: 'shared_pool',
      entryPriority: 'trend_efficiency',
      initialCapital: 10_000,
      maxOpenPositions: 1,
      maxAllocationPct: 50,
    },
    assets: [
      { symbol: 'ZZZUSDT', candles: smooth, exchangeRules: makeRules('ZZZUSDT') },
      { symbol: 'AAAUSDT', candles: smooth, exchangeRules: makeRules('AAAUSDT') },
    ],
    compiledCode: strategy,
  });
  assert.equal(resTie.trades.length, 1);
  assert.equal(resTie.trades[0].symbol, 'AAAUSDT');
});

test('Slot contention separates Max Open Positions / Cash Cap skips from Min Notional skips', () => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);
  const bars = makeCandles(
    Array.from({ length: 25 }, (_, i) => [100 + i, 102 + i, 99 + i, 101 + i, 100]),
    3_600_000,
    start
  );

  // AAAUSDT requests $3 (< $5 minNotional -> skippedByMinNotional)
  // BBBUSDT fills the single slot
  // CCCUSDT requests normal size but slot is full -> skippedBySlotOrCashCap
  const strategy = `
    function onCandle(ctx) {
      if (ctx.i === 20 && !ctx.position.isOpen) {
        if (ctx.symbol === 'AAAUSDT') {
          ctx.buy({ usdtAmount: 3 });
        } else {
          ctx.buy({ equityPct: 50 });
        }
      }
      if (ctx.i === 23 && ctx.position.isOpen) ctx.sell();
    }
  `;

  const res = runPortfolioBacktestSync({
    config: {
      ...BASE_CONFIG,
      mode: 'portfolio',
      allocationMode: 'shared_pool',
      entryPriority: 'trend_efficiency',
      initialCapital: 10_000,
      maxOpenPositions: 1,
      maxAllocationPct: 50,
    },
    assets: [
      { symbol: 'AAAUSDT', candles: bars, exchangeRules: makeRules('AAAUSDT') },
      { symbol: 'BBBUSDT', candles: bars, exchangeRules: makeRules('BBBUSDT') },
      { symbol: 'CCCUSDT', candles: bars, exchangeRules: makeRules('CCCUSDT') },
    ],
    compiledCode: strategy,
  });

  assert.equal(res.trades.length, 1);
  assert.equal(res.trades[0].symbol, 'BBBUSDT');
  assert.equal(res.portfolioMetrics.skippedByMinNotional, 1);
  assert.equal(res.portfolioMetrics.skippedBySlotOrCashCap, 1);
  assert.equal(res.metrics.rejectedOrders, 2);
});



