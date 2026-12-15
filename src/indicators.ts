import type { Candle, IndicatorLibrary } from './types';

function isValidNumber(v: number | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Simple Moving Average (SMA)
 * Returns NaN for warm-up bars or any window containing NaN.
 */
export function SMA(source: readonly number[], length: number): number[] {
  const n = source.length;
  const out = new Array<number>(n).fill(NaN);
  const period = Math.floor(length);
  if (period <= 0 || n === 0) return out;
  if (period === 1) {
    for (let i = 0; i < n; i++) out[i] = isValidNumber(source[i]) ? source[i] : NaN;
    return out;
  }

  let sum = 0;
  let validCount = 0;
  for (let i = 0; i < n; i++) {
    const val = source[i];
    if (isValidNumber(val)) {
      sum += val;
      validCount++;
    }
    if (i >= period) {
      const removed = source[i - period];
      if (isValidNumber(removed)) {
        sum -= removed;
        validCount--;
      }
    }
    if (i >= period - 1 && validCount === period) {
      out[i] = sum / period;
    }
  }
  return out;
}

/**
 * Exponential Moving Average (EMA) — TradingView / TA-Lib SMA-seeded convention.
 */
export function EMA(source: readonly number[], length: number): number[] {
  const n = source.length;
  const out = new Array<number>(n).fill(NaN);
  const period = Math.floor(length);
  if (period <= 0 || n === 0) return out;
  if (period === 1) {
    for (let i = 0; i < n; i++) out[i] = isValidNumber(source[i]) ? source[i] : NaN;
    return out;
  }

  const alpha = 2 / (period + 1);
  let seedSum = 0;
  let consecutiveValid = 0;
  let seeded = false;
  let prevEma = NaN;

  for (let i = 0; i < n; i++) {
    const val = source[i];
    if (!seeded) {
      if (isValidNumber(val)) {
        seedSum += val;
        consecutiveValid++;
        if (consecutiveValid === period) {
          prevEma = seedSum / period;
          out[i] = prevEma;
          seeded = true;
        }
      } else {
        seedSum = 0;
        consecutiveValid = 0;
      }
    } else if (isValidNumber(val)) {
      prevEma = alpha * val + (1 - alpha) * prevEma;
      out[i] = prevEma;
    } else {
      out[i] = NaN;
    }
  }
  return out;
}

/**
 * Wilder's Moving Average (RMA / SMMA) — matches TradingView ta.rma.
 */
export function RMA(source: readonly number[], length: number): number[] {
  const n = source.length;
  const out = new Array<number>(n).fill(NaN);
  const period = Math.floor(length);
  if (period <= 0 || n === 0) return out;
  if (period === 1) {
    for (let i = 0; i < n; i++) out[i] = isValidNumber(source[i]) ? source[i] : NaN;
    return out;
  }

  const alpha = 1 / period;
  let seedSum = 0;
  let consecutiveValid = 0;
  let seeded = false;
  let prevRma = NaN;

  for (let i = 0; i < n; i++) {
    const val = source[i];
    if (!seeded) {
      if (isValidNumber(val)) {
        seedSum += val;
        consecutiveValid++;
        if (consecutiveValid === period) {
          prevRma = seedSum / period;
          out[i] = prevRma;
          seeded = true;
        }
      } else {
        seedSum = 0;
        consecutiveValid = 0;
      }
    } else if (isValidNumber(val)) {
      prevRma = alpha * val + (1 - alpha) * prevRma;
      out[i] = prevRma;
    } else {
      out[i] = NaN;
    }
  }
  return out;
}

/**
 * Weighted Moving Average (WMA) — linearly increasing weights 1..length.
 */
export function WMA(source: readonly number[], length: number): number[] {
  const n = source.length;
  const out = new Array<number>(n).fill(NaN);
  const period = Math.floor(length);
  if (period <= 0 || n === 0) return out;

  const weightSum = (period * (period + 1)) / 2;
  for (let i = period - 1; i < n; i++) {
    let weighted = 0;
    let valid = true;
    for (let k = 0; k < period; k++) {
      const val = source[i - period + 1 + k];
      if (!isValidNumber(val)) {
        valid = false;
        break;
      }
      weighted += val * (k + 1);
    }
    if (valid) {
      out[i] = weighted / weightSum;
    }
  }
  return out;
}

/**
 * Relative Strength Index (RSI) — Wilder's RMA convention matching TradingView ta.rsi.
 */
export function RSI(source: readonly number[], length = 14): number[] {
  const n = source.length;
  const out = new Array<number>(n).fill(NaN);
  const period = Math.floor(length);
  if (period <= 0 || n <= period) return out;

  const gains = new Array<number>(n).fill(NaN);
  const losses = new Array<number>(n).fill(NaN);

  for (let i = 1; i < n; i++) {
    const curr = source[i];
    const prev = source[i - 1];
    if (isValidNumber(curr) && isValidNumber(prev)) {
      const diff = curr - prev;
      gains[i] = diff > 0 ? diff : 0;
      losses[i] = diff < 0 ? -diff : 0;
    }
  }

  const avgGain = RMA(gains, period);
  const avgLoss = RMA(losses, period);

  for (let i = 0; i < n; i++) {
    const g = avgGain[i];
    const l = avgLoss[i];
    if (!isValidNumber(g) || !isValidNumber(l)) continue;
    if (l === 0 && g === 0) {
      out[i] = 50;
    } else if (l === 0) {
      out[i] = 100;
    } else {
      const rs = g / l;
      out[i] = 100 - 100 / (1 + rs);
    }
  }
  return out;
}

/**
 * Moving Average Convergence Divergence (MACD).
 */
export function MACD(
  source: readonly number[],
  fastLength = 12,
  slowLength = 26,
  signalLength = 9
): { macd: number[]; signal: number[]; histogram: number[] } {
  const n = source.length;
  const fast = EMA(source, fastLength);
  const slow = EMA(source, slowLength);
  const macd = new Array<number>(n).fill(NaN);

  for (let i = 0; i < n; i++) {
    if (isValidNumber(fast[i]) && isValidNumber(slow[i])) {
      macd[i] = fast[i] - slow[i];
    }
  }

  const signal = EMA(macd, signalLength);
  const histogram = new Array<number>(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    if (isValidNumber(macd[i]) && isValidNumber(signal[i])) {
      histogram[i] = macd[i] - signal[i];
    }
  }

  return { macd, signal, histogram };
}

/**
 * True Range helper used by ATR and ADX.
 */
function computeTrueRange(candles: readonly Candle[]): number[] {
  const n = candles.length;
  const tr = new Array<number>(n).fill(NaN);
  if (n === 0) return tr;
  tr[0] = candles[0].high - candles[0].low;
  for (let i = 1; i < n; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    const prevClose = candles[i - 1].close;
    tr[i] = Math.max(h - l, Math.abs(h - prevClose), Math.abs(l - prevClose));
  }
  return tr;
}

/**
 * Average True Range (ATR) — Wilder's RMA of True Range matching TradingView ta.atr.
 */
export function ATR(candles: readonly Candle[], length = 14): number[] {
  if (candles.length === 0) return [];
  const tr = computeTrueRange(candles);
  return RMA(tr, length);
}

/**
 * Bollinger Bands — SMA middle band +/- mult * population standard deviation.
 */
export function BollingerBands(
  source: readonly number[],
  length = 20,
  mult = 2
): { upper: number[]; middle: number[]; lower: number[] } {
  const n = source.length;
  const period = Math.floor(length);
  const middle = SMA(source, period);
  const upper = new Array<number>(n).fill(NaN);
  const lower = new Array<number>(n).fill(NaN);

  if (period <= 0 || n === 0) return { upper, middle, lower };

  for (let i = period - 1; i < n; i++) {
    const mean = middle[i];
    if (!isValidNumber(mean)) continue;
    let sumSq = 0;
    for (let k = i - period + 1; k <= i; k++) {
      const diff = source[k] - mean;
      sumSq += diff * diff;
    }
    const std = Math.sqrt(sumSq / period);
    upper[i] = mean + mult * std;
    lower[i] = mean - mult * std;
  }

  return { upper, middle, lower };
}

/**
 * Session Volume-Weighted Average Price (VWAP) — resets at each UTC day boundary (00:00 UTC).
 */
export function VWAP(candles: readonly Candle[]): number[] {
  const n = candles.length;
  const out = new Array<number>(n).fill(NaN);
  if (n === 0) return out;

  const MS_PER_DAY = 86_400_000;
  let currentDay = -1;
  let cumTPV = 0;
  let cumVol = 0;

  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const day = Math.floor(c.openTime / MS_PER_DAY);
    if (day !== currentDay) {
      currentDay = day;
      cumTPV = 0;
      cumVol = 0;
    }
    const tp = (c.high + c.low + c.close) / 3;
    cumTPV += tp * c.volume;
    cumVol += c.volume;
    out[i] = cumVol > 0 ? cumTPV / cumVol : tp;
  }

  return out;
}

/**
 * SuperTrend indicator.
 * direction: 1 = bullish (uptrend, band below price), -1 = bearish (downtrend, band above price).
 */
export function SuperTrend(
  candles: readonly Candle[],
  period = 10,
  multiplier = 3
): { supertrend: number[]; direction: number[] } {
  const n = candles.length;
  const supertrend = new Array<number>(n).fill(NaN);
  const direction = new Array<number>(n).fill(NaN);
  if (n === 0) return { supertrend, direction };

  const atr = ATR(candles, period);
  const finalUpper = new Array<number>(n).fill(NaN);
  const finalLower = new Array<number>(n).fill(NaN);

  let initialized = false;

  for (let i = 0; i < n; i++) {
    const a = atr[i];
    if (!isValidNumber(a)) continue;

    const hl2 = (candles[i].high + candles[i].low) / 2;
    const basicUpper = hl2 + multiplier * a;
    const basicLower = hl2 - multiplier * a;

    if (!initialized) {
      finalUpper[i] = basicUpper;
      finalLower[i] = basicLower;
      if (candles[i].close >= hl2) {
        direction[i] = 1;
        supertrend[i] = finalLower[i];
      } else {
        direction[i] = -1;
        supertrend[i] = finalUpper[i];
      }
      initialized = true;
      continue;
    }

    const prevUpper = finalUpper[i - 1];
    const prevLower = finalLower[i - 1];
    const prevClose = candles[i - 1].close;
    const prevDir = direction[i - 1];

    finalUpper[i] =
      basicUpper < prevUpper || prevClose > prevUpper ? basicUpper : prevUpper;
    finalLower[i] =
      basicLower > prevLower || prevClose < prevLower ? basicLower : prevLower;

    if (prevDir === 1) {
      if (candles[i].close < finalLower[i]) {
        direction[i] = -1;
        supertrend[i] = finalUpper[i];
      } else {
        direction[i] = 1;
        supertrend[i] = finalLower[i];
      }
    } else {
      if (candles[i].close > finalUpper[i]) {
        direction[i] = 1;
        supertrend[i] = finalLower[i];
      } else {
        direction[i] = -1;
        supertrend[i] = finalUpper[i];
      }
    }
  }

  return { supertrend, direction };
}

/**
 * Rolling Highest value over `length` bars.
 */
export function Highest(source: readonly number[], length: number): number[] {
  const n = source.length;
  const out = new Array<number>(n).fill(NaN);
  const period = Math.floor(length);
  if (period <= 0 || n === 0) return out;

  for (let i = period - 1; i < n; i++) {
    let maxVal = -Infinity;
    let valid = true;
    for (let k = i - period + 1; k <= i; k++) {
      const v = source[k];
      if (!isValidNumber(v)) {
        valid = false;
        break;
      }
      if (v > maxVal) maxVal = v;
    }
    if (valid) out[i] = maxVal;
  }
  return out;
}

/**
 * Rolling Lowest value over `length` bars.
 */
export function Lowest(source: readonly number[], length: number): number[] {
  const n = source.length;
  const out = new Array<number>(n).fill(NaN);
  const period = Math.floor(length);
  if (period <= 0 || n === 0) return out;

  for (let i = period - 1; i < n; i++) {
    let minVal = Infinity;
    let valid = true;
    for (let k = i - period + 1; k <= i; k++) {
      const v = source[k];
      if (!isValidNumber(v)) {
        valid = false;
        break;
      }
      if (v < minVal) minVal = v;
    }
    if (valid) out[i] = minVal;
  }
  return out;
}

/**
 * Stochastic Oscillator (%K and %D).
 */
export function Stochastic(
  candles: readonly Candle[],
  kLength = 14,
  kSmooth = 1,
  dSmooth = 3
): { k: number[]; d: number[] } {
  const n = candles.length;
  const highs = candles.map((c) => c.high);
  const lows = candles.map((c) => c.low);
  const hh = Highest(highs, kLength);
  const ll = Lowest(lows, kLength);

  const rawK = new Array<number>(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    if (!isValidNumber(hh[i]) || !isValidNumber(ll[i])) continue;
    const range = hh[i] - ll[i];
    rawK[i] = range === 0 ? 50 : ((candles[i].close - ll[i]) / range) * 100;
  }

  const k = kSmooth > 1 ? SMA(rawK, kSmooth) : rawK;
  const d = SMA(k, dSmooth);
  return { k, d };
}

/**
 * Average Directional Index (ADX) with +DI and -DI (Wilder smoothing).
 */
export function ADX(
  candles: readonly Candle[],
  diLength = 14,
  adxSmoothing = 14
): { adx: number[]; plusDI: number[]; minusDI: number[] } {
  const n = candles.length;
  const plusDI = new Array<number>(n).fill(NaN);
  const minusDI = new Array<number>(n).fill(NaN);
  if (n === 0) return { adx: [], plusDI, minusDI };

  const tr = computeTrueRange(candles);
  const plusDM = new Array<number>(n).fill(NaN);
  const minusDM = new Array<number>(n).fill(NaN);
  plusDM[0] = 0;
  minusDM[0] = 0;

  for (let i = 1; i < n; i++) {
    const upMove = candles[i].high - candles[i - 1].high;
    const downMove = candles[i - 1].low - candles[i].low;
    plusDM[i] = upMove > downMove && upMove > 0 ? upMove : 0;
    minusDM[i] = downMove > upMove && downMove > 0 ? downMove : 0;
  }

  const smoothTR = RMA(tr, diLength);
  const smoothPlusDM = RMA(plusDM, diLength);
  const smoothMinusDM = RMA(minusDM, diLength);

  const dx = new Array<number>(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    if (
      !isValidNumber(smoothTR[i]) ||
      !isValidNumber(smoothPlusDM[i]) ||
      !isValidNumber(smoothMinusDM[i])
    ) {
      continue;
    }
    const pdi = smoothTR[i] === 0 ? 0 : (100 * smoothPlusDM[i]) / smoothTR[i];
    const mdi = smoothTR[i] === 0 ? 0 : (100 * smoothMinusDM[i]) / smoothTR[i];
    plusDI[i] = pdi;
    minusDI[i] = mdi;
    const denom = pdi + mdi;
    dx[i] = denom === 0 ? 0 : (100 * Math.abs(pdi - mdi)) / denom;
  }

  const adx = RMA(dx, adxSmoothing);
  return { adx, plusDI, minusDI };
}

function getSeriesVal(seriesOrScalar: readonly number[] | number, idx: number): number {
  return typeof seriesOrScalar === 'number' ? seriesOrScalar : seriesOrScalar[idx];
}

/**
 * Crossover: true when A crosses strictly above B at bar `index`
 * (A[i-1] <= B[i-1] && A[i] > B[i]).
 * Also accepts scalar thresholds (e.g. Crossover(rsi, 30, i)).
 */
export function Crossover(
  seriesA: readonly number[] | number,
  seriesB: readonly number[] | number,
  index: number
): boolean;
export function Crossover(
  seriesA: readonly number[],
  seriesB: readonly number[] | number
): boolean[];
export function Crossover(
  seriesA: readonly number[] | number,
  seriesB: readonly number[] | number,
  index?: number
): boolean | boolean[] {
  if (typeof index === 'number') {
    if (index <= 0) return false;
    const aCurr = getSeriesVal(seriesA, index);
    const aPrev = getSeriesVal(seriesA, index - 1);
    const bCurr = getSeriesVal(seriesB, index);
    const bPrev = getSeriesVal(seriesB, index - 1);
    if (!isValidNumber(aCurr) || !isValidNumber(aPrev) || !isValidNumber(bCurr) || !isValidNumber(bPrev)) {
      return false;
    }
    return aPrev <= bPrev && aCurr > bCurr;
  }

  const len = Array.isArray(seriesA) ? seriesA.length : Array.isArray(seriesB) ? seriesB.length : 0;
  const out = new Array<boolean>(len).fill(false);
  for (let i = 1; i < len; i++) {
    out[i] = Crossover(seriesA, seriesB, i);
  }
  return out;
}

/**
 * Crossunder: true when A crosses strictly below B at bar `index`
 * (A[i-1] >= B[i-1] && A[i] < B[i]).
 * Also accepts scalar thresholds (e.g. Crossunder(rsi, 70, i)).
 */
export function Crossunder(
  seriesA: readonly number[] | number,
  seriesB: readonly number[] | number,
  index: number
): boolean;
export function Crossunder(
  seriesA: readonly number[],
  seriesB: readonly number[] | number
): boolean[];
export function Crossunder(
  seriesA: readonly number[] | number,
  seriesB: readonly number[] | number,
  index?: number
): boolean | boolean[] {
  if (typeof index === 'number') {
    if (index <= 0) return false;
    const aCurr = getSeriesVal(seriesA, index);
    const aPrev = getSeriesVal(seriesA, index - 1);
    const bCurr = getSeriesVal(seriesB, index);
    const bPrev = getSeriesVal(seriesB, index - 1);
    if (!isValidNumber(aCurr) || !isValidNumber(aPrev) || !isValidNumber(bCurr) || !isValidNumber(bPrev)) {
      return false;
    }
    return aPrev >= bPrev && aCurr < bCurr;
  }

  const len = Array.isArray(seriesA) ? seriesA.length : Array.isArray(seriesB) ? seriesB.length : 0;
  const out = new Array<boolean>(len).fill(false);
  for (let i = 1; i < len; i++) {
    out[i] = Crossunder(seriesA, seriesB, i);
  }
  return out;
}

export const INDICATORS: IndicatorLibrary = {
  SMA,
  EMA,
  RMA,
  WMA,
  RSI,
  MACD,
  ATR,
  BollingerBands,
  VWAP,
  SuperTrend,
  Stochastic,
  ADX,
  Highest,
  Lowest,
  Crossover: Crossover as IndicatorLibrary['Crossover'],
  Crossunder: Crossunder as IndicatorLibrary['Crossunder'],
};
