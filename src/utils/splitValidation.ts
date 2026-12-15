import type { BacktestMetrics, Candle, SplitMode, Timeframe, ValidationStatus } from '../types';

export const MIN_SPLIT_SEGMENT_CANDLES = 20;

export const SPLIT_RATIO_MAP: Record<Exclude<SplitMode, 'off'>, number> = {
  '70/30': 0.7,
  '80/20': 0.8,
  '60/40': 0.6,
};

/**
 * Computes the exact In-Sample / Out-of-Sample split index and enforces
 * the minimum 20-candle threshold for both segments.
 */
export function computeSplitIndex(
  totalCandles: number,
  splitMode: Exclude<SplitMode, 'off'>
): number {
  const ratio = SPLIT_RATIO_MAP[splitMode];
  const splitIndex = Math.floor(totalCandles * ratio);
  const oosCount = totalCandles - splitIndex;

  if (splitIndex < MIN_SPLIT_SEGMENT_CANDLES || oosCount < MIN_SPLIT_SEGMENT_CANDLES) {
    throw new Error(
      `IS / OOS Split (${splitMode}) requires at least ${MIN_SPLIT_SEGMENT_CANDLES} candles in each segment ` +
        `(got ${splitIndex} In-Sample and ${oosCount} Out-of-Sample candles from ${totalCandles} total). ` +
        `Expand the date range or choose a shorter timeframe.`
    );
  }

  return splitIndex;
}

/**
 * Strictly filters every loaded higher-timeframe (MTF) series to candles that
 * closed at or before the final In-Sample candle's closeTime, physically preventing
 * any future Out-of-Sample data from reaching the In-Sample simulation.
 */
export function sliceInSampleMtfCandles(
  mtfCandles: Partial<Record<Timeframe, readonly Candle[]>>,
  isCutoffCloseTime: number
): Partial<Record<Timeframe, Candle[]>> {
  const sliced: Partial<Record<Timeframe, Candle[]>> = {};
  for (const [tfKey, arr] of Object.entries(mtfCandles) as [Timeframe, readonly Candle[] | undefined][]) {
    if (!arr || arr.length === 0) continue;
    sliced[tfKey] = arr.filter((c) => c.closeTime <= isCutoffCloseTime);
  }
  return sliced;
}

/**
 * Classifies IS vs. OOS generalization transparently using fixed quantitative thresholds:
 * - Insufficient Sample: OOS closed trades < 5
 * - Consistent: IS Net Profit > 0 AND OOS Net Profit > 0 AND OOS Profit Factor >= 1.1
 * - Overfit Risk: IS Net Profit > 0 while OOS Net Profit < 0 OR OOS Profit Factor < 1.0 (or marginal OOS)
 * - Unprofitable: both IS and OOS have negative (or <= 0) Net Profit
 */
export function classifyValidationStatus(
  isMetrics: BacktestMetrics,
  oosMetrics: BacktestMetrics
): ValidationStatus {
  if (oosMetrics.totalTrades < 5) {
    return 'Insufficient Sample';
  }

  const isPositive = isMetrics.netProfitUsd > 0;
  const oosPositive = oosMetrics.netProfitUsd > 0;
  const oosPfAtLeast11 =
    oosMetrics.profitFactor === null || oosMetrics.profitFactor >= 1.1;
  const oosPfBelow10 =
    oosMetrics.profitFactor !== null && oosMetrics.profitFactor < 1.0;

  if (isPositive && oosPositive && oosPfAtLeast11) {
    return 'Consistent';
  }

  if (isPositive && (oosMetrics.netProfitUsd < 0 || oosPfBelow10)) {
    return 'Overfit Risk';
  }

  if (isMetrics.netProfitUsd <= 0 && oosMetrics.netProfitUsd <= 0) {
    return 'Unprofitable';
  }

  return 'Overfit Risk';
}
