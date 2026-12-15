import React from 'react';
import type {
  BacktestResult,
  PortfolioBacktestResult,
  PortfolioSplitData,
  SplitBacktestData,
  SplitViewMode,
  ValidationStatus,
} from '../types';
import { formatPct, formatSignedPct, formatSignedUsd } from '../utils/format';

interface SplitComparisonTableProps {
  split: SplitBacktestData | PortfolioSplitData;
  activeView: SplitViewMode;
  onSelectView: (view: SplitViewMode) => void;
}

function getBadgeStyle(status: ValidationStatus): string {
  switch (status) {
    case 'Consistent':
      return 'border-[#0ecb81]/40 bg-[#0ecb81]/12 text-[#0ecb81]';
    case 'Overfit Risk':
      return 'border-[#f0b90b]/45 bg-[#f0b90b]/12 text-[#f0b90b]';
    case 'Unprofitable':
      return 'border-[#f6465d]/40 bg-[#f6465d]/12 text-[#f6465d]';
    case 'Insufficient Sample':
    default:
      return 'border-[#3a4250] bg-[#1e2530] text-[#b7bdc6]';
  }
}

function getBadgeExplanation(status: ValidationStatus): string {
  switch (status) {
    case 'Consistent':
      return 'Both IS and OOS have positive Net Profit and OOS Profit Factor >= 1.1';
    case 'Overfit Risk':
      return 'Performance degraded out-of-sample (IS profitable while OOS is negative or PF < 1.0, or marginal)';
    case 'Unprofitable':
      return 'Both In-Sample and Out-of-Sample periods produced negative Net Profit';
    case 'Insufficient Sample':
    default:
      return 'Out-of-Sample period has fewer than 5 closed trades';
  }
}

type SegmentResult = BacktestResult | PortfolioBacktestResult;

function isPortfolioSeg(res: SegmentResult): res is PortfolioBacktestResult {
  return 'kind' in res && res.kind === 'portfolio';
}

function getSegmentBarsCount(res: SegmentResult): number {
  return isPortfolioSeg(res) ? res.timeline.length : res.candles.length;
}

function formatSegmentDateRange(res: SegmentResult): string {
  if (isPortfolioSeg(res)) {
    if (res.timeline.length === 0) return '—';
    const start = new Date(res.timeline[0]).toISOString().slice(0, 10);
    const end = new Date(res.timeline[res.timeline.length - 1]).toISOString().slice(0, 10);
    return `${start} → ${end}`;
  }
  if (res.candles.length === 0) return '—';
  const start = new Date(res.candles[0].openTime).toISOString().slice(0, 10);
  const end = new Date(res.candles[res.candles.length - 1].closeTime).toISOString().slice(0, 10);
  return `${start} → ${end}`;
}

export const SplitComparisonTable: React.FC<SplitComparisonTableProps> = ({
  split,
  activeView,
  onSelectView,
}) => {
  const rows: ReadonlyArray<{
    key: Exclude<SplitViewMode, 'full'>;
    label: string;
    data: SegmentResult;
  }> = [
    { key: 'inSample', label: 'In-Sample (IS)', data: split.inSample },
    { key: 'outOfSample', label: 'Out-of-Sample (OOS)', data: split.outOfSample },
  ];

  const isPct = Math.round(split.isRatio * 100);
  const oosPct = 100 - isPct;
  const isPortfolio = isPortfolioSeg(split.inSample);
  const unitLabel = isPortfolio ? 'bars' : 'candles';

  return (
    <div
      data-testid="split-comparison-table"
      className="overflow-hidden rounded-md border border-[#1e2530] bg-[#12161c]"
    >
      {/* Table Header + Validation Badge */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1e2530] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <h3 className="text-sm font-semibold text-[#eaecef]">
            IS vs. OOS Validation
          </h3>
          <span
            data-testid="validation-badge"
            title={getBadgeExplanation(split.validationStatus)}
            className={`inline-flex items-center rounded border px-2 py-0.5 font-mono text-[11px] font-medium whitespace-nowrap ${getBadgeStyle(
              split.validationStatus
            )}`}
          >
            {split.validationStatus}
          </span>
        </div>
        <div className="font-mono text-xs text-[#848e9c] tabular-nums">
          {isPct}% / {oosPct}% · {getSegmentBarsCount(split.inSample).toLocaleString()} IS /{' '}
          {getSegmentBarsCount(split.outOfSample).toLocaleString()} OOS {unitLabel}
        </div>
      </div>

      {/* Responsive Comparison Grid */}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[860px] border-collapse text-left font-mono text-xs tabular-nums">
          <thead>
            <tr className="border-b border-[#1e2530] bg-[#0e1217] text-[#848e9c]">
              <th className="px-3.5 py-2 font-medium">Segment</th>
              <th className="px-3.5 py-2 font-medium">Date Range (UTC)</th>
              <th className="px-3.5 py-2 text-right font-medium">Net Profit</th>
              <th className="px-3.5 py-2 text-right font-medium">Buy &amp; Hold</th>
              <th className="px-3.5 py-2 text-right font-medium">Win Rate</th>
              <th className="px-3.5 py-2 text-right font-medium">Profit Factor</th>
              <th className="px-3.5 py-2 text-right font-medium">Max DD</th>
              <th className="px-3.5 py-2 text-right font-medium">Sharpe</th>
              <th className="px-3.5 py-2 text-right font-medium">Expectancy</th>
              <th className="px-3.5 py-2 text-right font-medium">Trades</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1a2029]">
            {rows.map(({ key, label, data }) => {
              const m = data.metrics;
              const isSelected = activeView === key;
              const pfDisplay = m.profitFactor === null ? '∞' : m.profitFactor.toFixed(2);

              return (
                <tr
                  key={key}
                  onClick={() => onSelectView(key)}
                  className={`cursor-pointer transition-colors hover:bg-[#19202a] ${
                    isSelected ? 'bg-[#1d2531]' : ''
                  }`}
                >
                  <td className="px-3.5 py-2.5 font-sans text-xs font-medium text-[#eaecef]">
                    {label}
                  </td>
                  <td className="px-3.5 py-2.5 text-[#c9d1d9]">
                    {formatSegmentDateRange(data)}
                  </td>
                  <td
                    className={`px-3.5 py-2.5 text-right font-medium ${
                      m.netProfitUsd > 0
                        ? 'text-[#0ecb81]'
                        : m.netProfitUsd < 0
                          ? 'text-[#f6465d]'
                          : 'text-[#eaecef]'
                    }`}
                  >
                    {formatSignedUsd(m.netProfitUsd)}{' '}
                    <span className="text-[11px] opacity-85">
                      ({formatSignedPct(m.netProfitPct)})
                    </span>
                  </td>
                  <td
                    className={`px-3.5 py-2.5 text-right ${
                      m.buyAndHoldPct > 0
                        ? 'text-[#0ecb81]'
                        : m.buyAndHoldPct < 0
                          ? 'text-[#f6465d]'
                          : 'text-[#eaecef]'
                    }`}
                  >
                    {formatSignedPct(m.buyAndHoldPct)}
                  </td>
                  <td className="px-3.5 py-2.5 text-right text-[#eaecef]">
                    {formatPct(m.winRatePct)}
                  </td>
                  <td
                    className={`px-3.5 py-2.5 text-right ${
                      m.profitFactor === null || m.profitFactor >= 1.1
                        ? 'text-[#0ecb81]'
                        : m.profitFactor > 0 && m.profitFactor < 1
                          ? 'text-[#f6465d]'
                          : 'text-[#eaecef]'
                    }`}
                  >
                    {pfDisplay}
                  </td>
                  <td className="px-3.5 py-2.5 text-right text-[#f6465d]">
                    -{formatPct(m.maxDrawdownPct)}
                  </td>
                  <td className="px-3.5 py-2.5 text-right text-[#eaecef]">
                    {m.sharpeRatio.toFixed(2)}
                  </td>
                  <td
                    className={`px-3.5 py-2.5 text-right ${
                      m.expectancyUsd > 0
                        ? 'text-[#0ecb81]'
                        : m.expectancyUsd < 0
                          ? 'text-[#f6465d]'
                          : 'text-[#eaecef]'
                    }`}
                  >
                    {formatSignedUsd(m.expectancyUsd)}
                  </td>
                  <td className="px-3.5 py-2.5 text-right text-[#eaecef]">
                    {m.totalTrades.toLocaleString()}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
