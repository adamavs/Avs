import React, { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import type { AssetBreakdownRow } from '../types';
import { formatPct, formatSignedPct, formatSignedUsd, formatUsd } from '../utils/format';

type SortField = 'netPnlUsd' | 'profitFactor' | 'trades';
type SortDirection = 'desc' | 'asc';

interface AssetBreakdownTableProps {
  rows: readonly AssetBreakdownRow[];
  selectedSymbol: string;
  onSelectSymbol: (symbol: string) => void;
}

function sortablePf(pf: number | null): number {
  return pf === null ? Number.POSITIVE_INFINITY : pf;
}

export const AssetBreakdownTable: React.FC<AssetBreakdownTableProps> = ({
  rows,
  selectedSymbol,
  onSelectSymbol,
}) => {
  const [sortField, setSortField] = useState<SortField>('netPnlUsd');
  const [sortDir, setSortDir] = useState<SortDirection>('desc');

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortField(field);
      setSortDir('desc');
    }
  };

  const sortedRows = useMemo(() => {
    const copy = [...rows];
    copy.sort((a, b) => {
      let cmp = 0;
      if (sortField === 'netPnlUsd') {
        cmp = a.netPnlUsd - b.netPnlUsd;
      } else if (sortField === 'profitFactor') {
        cmp = sortablePf(a.profitFactor) - sortablePf(b.profitFactor);
      } else if (sortField === 'trades') {
        cmp = a.trades - b.trades;
      }
      if (cmp === 0) return a.symbol.localeCompare(b.symbol);
      return sortDir === 'desc' ? -cmp : cmp;
    });
    return copy;
  }, [rows, sortField, sortDir]);

  const renderSortIcon = (field: SortField) => {
    if (sortField !== field) return null;
    return sortDir === 'desc' ? (
      <ArrowDown className="inline h-3 w-3 text-[#f0b90b]" aria-hidden="true" />
    ) : (
      <ArrowUp className="inline h-3 w-3 text-[#f0b90b]" aria-hidden="true" />
    );
  };

  return (
    <div
      data-testid="asset-breakdown-table"
      className="overflow-hidden rounded-md border border-[#1e2530] bg-[#12161c]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1e2530] px-4 py-2.5">
        <div className="flex items-baseline gap-2.5">
          <h3 className="text-sm font-semibold text-[#eaecef]">Per-Asset Breakdown</h3>
          <span className="font-mono text-xs text-[#848e9c] tabular-nums">
            {rows.length} {rows.length === 1 ? 'asset' : 'assets'} · Click a row to inspect chart
          </span>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[820px] border-collapse text-left font-mono text-xs tabular-nums">
          <thead>
            <tr className="border-b border-[#1e2530] bg-[#0e1217] text-[#848e9c]">
              <th className="px-3.5 py-2.5 font-medium">Symbol</th>
              <th className="px-3.5 py-2.5 text-right font-medium">
                <button
                  type="button"
                  onClick={() => handleSort('trades')}
                  className="inline-flex items-center gap-1 font-medium text-[#848e9c] transition-colors hover:text-[#eaecef] focus-visible:outline-none focus-visible:text-[#f0b90b]"
                >
                  Trades {renderSortIcon('trades')}
                </button>
              </th>
              <th className="px-3.5 py-2.5 text-right font-medium">Win Rate</th>
              <th className="px-3.5 py-2.5 text-right font-medium">
                <button
                  type="button"
                  onClick={() => handleSort('netPnlUsd')}
                  className="inline-flex items-center gap-1 font-medium text-[#848e9c] transition-colors hover:text-[#eaecef] focus-visible:outline-none focus-visible:text-[#f0b90b]"
                >
                  Net PnL ($) {renderSortIcon('netPnlUsd')}
                </button>
              </th>
              <th className="px-3.5 py-2.5 text-right font-medium">PnL Share (%)</th>
              <th className="px-3.5 py-2.5 text-right font-medium">
                <button
                  type="button"
                  onClick={() => handleSort('profitFactor')}
                  className="inline-flex items-center gap-1 font-medium text-[#848e9c] transition-colors hover:text-[#eaecef] focus-visible:outline-none focus-visible:text-[#f0b90b]"
                >
                  Profit Factor {renderSortIcon('profitFactor')}
                </button>
              </th>
              <th className="px-3.5 py-2.5 text-right font-medium">Avg Win / Loss</th>
              <th className="px-3.5 py-2.5 text-right font-medium">Fees + Slip</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1a2029]">
            {sortedRows.map((row) => {
              const isSelected = row.symbol === selectedSymbol;
              const pfDisplay = row.profitFactor === null ? '∞' : row.profitFactor.toFixed(2);

              return (
                <tr
                  key={row.symbol}
                  onClick={() => onSelectSymbol(row.symbol)}
                  className={`cursor-pointer transition-colors hover:bg-[#19202a] ${
                    isSelected ? 'bg-[#1d2531]' : ''
                  }`}
                >
                  <td className="px-3.5 py-2.5 font-semibold text-[#eaecef]">
                    <span>{row.symbol}</span>
                    {row.candlesCount === 0 && (
                      <span className="ml-2 font-sans text-[10px] font-normal text-[#6e7785]">
                        (no data in range)
                      </span>
                    )}
                  </td>
                  <td className="px-3.5 py-2.5 text-right text-[#c9d1d9]">
                    {row.trades.toLocaleString()}
                  </td>
                  <td className="px-3.5 py-2.5 text-right text-[#eaecef]">
                    {formatPct(row.winRatePct)}
                  </td>
                  <td
                    className={`px-3.5 py-2.5 text-right font-medium ${
                      row.netPnlUsd > 0
                        ? 'text-[#0ecb81]'
                        : row.netPnlUsd < 0
                          ? 'text-[#f6465d]'
                          : 'text-[#eaecef]'
                    }`}
                  >
                    {formatSignedUsd(row.netPnlUsd)}
                  </td>
                  <td
                    className={`px-3.5 py-2.5 text-right ${
                      row.pnlSharePct > 0
                        ? 'text-[#0ecb81]'
                        : row.pnlSharePct < 0
                          ? 'text-[#f6465d]'
                          : 'text-[#848e9c]'
                    }`}
                  >
                    {formatSignedPct(row.pnlSharePct)}
                  </td>
                  <td
                    className={`px-3.5 py-2.5 text-right ${
                      row.profitFactor === null || row.profitFactor >= 1.2
                        ? 'text-[#0ecb81]'
                        : row.profitFactor > 0 && row.profitFactor < 1
                          ? 'text-[#f6465d]'
                          : 'text-[#eaecef]'
                    }`}
                  >
                    {pfDisplay}
                  </td>
                  <td className="px-3.5 py-2.5 text-right">
                    <span className="text-[#0ecb81]">{formatSignedUsd(row.avgWinUsd)}</span>
                    <span className="mx-1 text-[#5e6673]">/</span>
                    <span className="text-[#f6465d]">{formatSignedUsd(row.avgLossUsd)}</span>
                  </td>
                  <td className="px-3.5 py-2.5 text-right text-[#848e9c]">
                    {formatUsd(row.feesAndSlippageUsd)}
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
