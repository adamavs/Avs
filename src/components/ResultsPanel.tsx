import React, { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import {
  isPortfolioResult,
  type AnyBacktestResult,
  type PortfolioSymbolChartData,
  type SplitViewMode,
  type Trade,
} from '../types';
import { BacktestChart } from './BacktestChart';
import { PortfolioResultsPanel } from './PortfolioResultsPanel';
import { SplitComparisonTable } from './SplitComparisonTable';
import {
  buildTradesCsv,
  formatPct,
  formatPrice,
  formatQty,
  formatSignedPct,
  formatSignedUsd,
  formatUsd,
  formatUtcTimestamp,
} from '../utils/format';

interface ResultsPanelProps {
  result: AnyBacktestResult | null;
  onLoadSymbolChart?: (
    symbol: string,
    view: SplitViewMode
  ) => Promise<PortfolioSymbolChartData | null>;
}

const VIEW_MODES: ReadonlyArray<{ key: SplitViewMode; label: string }> = [
  { key: 'full', label: 'Full' },
  { key: 'inSample', label: 'In-Sample' },
  { key: 'outOfSample', label: 'Out-of-Sample' },
];

export const ResultsPanel: React.FC<ResultsPanelProps> = ({ result, onLoadSymbolChart }) => {
  const [focusedTrade, setFocusedTrade] = useState<Trade | null>(null);
  const [viewMode, setViewMode] = useState<SplitViewMode>('full');

  useEffect(() => {
    setViewMode('full');
    setFocusedTrade(null);
  }, [result]);

  const handleSelectView = (nextView: SplitViewMode) => {
    setViewMode(nextView);
    setFocusedTrade(null);
  };

  if (!result) {
    return (
      <section aria-label="Backtest results" className="mx-auto max-w-[1440px] px-4 py-10 sm:px-6">
        <div className="rounded-md border border-[#1e2530] bg-[#12161c] px-6 py-12 text-center">
          <h2 className="text-base font-semibold text-[#eaecef]">
            Ready to Backtest Live Binance Spot Data
          </h2>
          <p className="mx-auto mt-2 max-w-xl text-sm text-[#848e9c]">
            Configure your pair, timeframe, and date range above, paste any strategy code, and click{' '}
            <span className="font-medium text-[#eaecef]">Run Backtest</span>. Historical OHLCV klines
            are fetched directly from Binance Spot with zero synthetic data.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-[#6e7785]">
            <span>Spot Long-Only</span>
            <span aria-hidden="true">·</span>
            <span>Next-Candle Open Execution</span>
            <span aria-hidden="true">·</span>
            <span>Worst-Case SL/TP Tie-Breaker</span>
            <span aria-hidden="true">·</span>
            <span>Binance LOT_SIZE &amp; Min Notional</span>
          </div>
        </div>
      </section>
    );
  }

  if (isPortfolioResult(result)) {
    return <PortfolioResultsPanel result={result} onLoadSymbolChart={onLoadSymbolChart} />;
  }

  const split = result.split;
  const activeResult =
    split && viewMode === 'inSample'
      ? split.inSample
      : split && viewMode === 'outOfSample'
        ? split.outOfSample
        : result;

  const { metrics, trades, config, exchangeRules, candles, loadedTimeframes, executionTimeMs } =
    activeResult;
  const alphaVsBh = metrics.netProfitPct - metrics.buyAndHoldPct;

  const segmentSuffix =
    split && viewMode === 'inSample'
      ? '_IS'
      : split && viewMode === 'outOfSample'
        ? '_OOS'
        : '';

  const handleExportCsv = () => {
    const csv = buildTradesCsv(trades, config.symbol);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${config.symbol}_${config.timeframe}_${config.startDate}_${config.endDate}${segmentSuffix}_trades.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const profitFactorDisplay =
    metrics.profitFactor === null ? '∞' : metrics.profitFactor.toFixed(2);

  const segmentStartDate =
    candles.length > 0 ? new Date(candles[0].openTime).toISOString().slice(0, 10) : config.startDate;
  const segmentEndDate =
    candles.length > 0
      ? new Date(candles[candles.length - 1].closeTime).toISOString().slice(0, 10)
      : config.endDate;

  return (
    <section
      aria-label="Backtest results"
      data-testid="results-panel"
      className="mx-auto max-w-[1440px] space-y-5 px-4 py-5 sm:px-6"
    >
      {/* Run summary metadata line + optional 3-button IS/OOS view switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-2.5">
          <h2 className="text-sm font-semibold text-[#eaecef]">
            Performance Summary
          </h2>
          <span className="font-mono text-xs text-[#848e9c] tabular-nums">
            {config.symbol} · {config.timeframe} · {candles.length.toLocaleString()} candles
            {loadedTimeframes.length > 1 ? ` · MTF ${loadedTimeframes.slice(1).join(', ')}` : ''}
            {' · '}
            {executionTimeMs.toFixed(0)}ms
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {split && (
            <div
              role="group"
              aria-label="Validation segment view"
              className="inline-flex items-center rounded-md border border-[#2b3139] bg-[#12161c] p-0.5"
            >
              {VIEW_MODES.map(({ key, label }) => {
                const active = viewMode === key;
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleSelectView(key)}
                    className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b] ${
                      active
                        ? 'bg-[#2b3139] text-[#eaecef]'
                        : 'text-[#848e9c] hover:text-[#eaecef]'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}

          <div className="font-mono text-xs text-[#848e9c] tabular-nums">
            Final Equity:{' '}
            <span className="font-semibold text-[#eaecef]">{formatUsd(metrics.finalEquity)}</span>
            {' · '}
            Min Notional: {exchangeRules.minNotional} {exchangeRules.quoteAsset}
            {metrics.rejectedOrders > 0 && ` · ${metrics.rejectedOrders} skipped (< min notional)`}
          </div>
        </div>
      </div>

      {/* Flat Hairline Metrics Grid (10 verified metrics, single elevation) */}
      <div
        data-testid="metrics-grid"
        className="grid grid-cols-2 overflow-hidden rounded-md border border-[#1e2530] bg-[#1e2530] gap-px sm:grid-cols-3 lg:grid-cols-5"
      >
        {/* 1. Net Profit */}
        <div className="bg-[#12161c] p-3.5">
          <div className="text-xs text-[#848e9c]">Net Profit</div>
          <div
            className={`mt-1 font-mono text-lg font-semibold tabular-nums ${
              metrics.netProfitUsd > 0
                ? 'text-[#0ecb81]'
                : metrics.netProfitUsd < 0
                  ? 'text-[#f6465d]'
                  : 'text-[#eaecef]'
            }`}
          >
            {formatSignedUsd(metrics.netProfitUsd)}
          </div>
          <div
            className={`mt-0.5 font-mono text-xs tabular-nums ${
              metrics.netProfitPct > 0
                ? 'text-[#0ecb81]'
                : metrics.netProfitPct < 0
                  ? 'text-[#f6465d]'
                  : 'text-[#848e9c]'
            }`}
          >
            {formatSignedPct(metrics.netProfitPct)}
          </div>
        </div>

        {/* 2. Buy & Hold Return */}
        <div className="bg-[#12161c] p-3.5">
          <div className="text-xs text-[#848e9c]">Buy &amp; Hold Return</div>
          <div
            className={`mt-1 font-mono text-lg font-semibold tabular-nums ${
              metrics.buyAndHoldPct > 0
                ? 'text-[#0ecb81]'
                : metrics.buyAndHoldPct < 0
                  ? 'text-[#f6465d]'
                  : 'text-[#eaecef]'
            }`}
          >
            {formatSignedPct(metrics.buyAndHoldPct)}
          </div>
          <div className="mt-0.5 font-mono text-xs text-[#848e9c] tabular-nums">
            vs B&amp;H {formatSignedPct(alphaVsBh)}
          </div>
        </div>

        {/* 3. Win Rate */}
        <div className="bg-[#12161c] p-3.5">
          <div className="text-xs text-[#848e9c]">Win Rate</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#eaecef] tabular-nums">
            {formatPct(metrics.winRatePct)}
          </div>
          <div className="mt-0.5 font-mono text-xs text-[#848e9c] tabular-nums">
            {metrics.winningTrades}W / {metrics.losingTrades}L
          </div>
        </div>

        {/* 4. Profit Factor */}
        <div className="bg-[#12161c] p-3.5">
          <div className="text-xs text-[#848e9c]">Profit Factor</div>
          <div
            className={`mt-1 font-mono text-lg font-semibold tabular-nums ${
              metrics.profitFactor === null || metrics.profitFactor >= 1.2
                ? 'text-[#0ecb81]'
                : metrics.profitFactor > 0 && metrics.profitFactor < 1
                  ? 'text-[#f6465d]'
                  : 'text-[#eaecef]'
            }`}
          >
            {profitFactorDisplay}
          </div>
          <div className="mt-0.5 font-mono text-xs text-[#848e9c] tabular-nums">
            Gross Win / Loss
          </div>
        </div>

        {/* 5. Max Drawdown */}
        <div className="bg-[#12161c] p-3.5">
          <div className="text-xs text-[#848e9c]">Max Drawdown</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#f6465d] tabular-nums">
            -{formatPct(metrics.maxDrawdownPct)}
          </div>
          <div className="mt-0.5 font-mono text-xs text-[#848e9c] tabular-nums">
            -{formatUsd(metrics.maxDrawdownUsd)}
          </div>
        </div>

        {/* 6. Sharpe Ratio */}
        <div className="bg-[#12161c] p-3.5">
          <div className="text-xs text-[#848e9c]">Sharpe Ratio</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#eaecef] tabular-nums">
            {metrics.sharpeRatio.toFixed(2)}
          </div>
          <div className="mt-0.5 font-mono text-xs text-[#848e9c] tabular-nums">
            Annualized (365d)
          </div>
        </div>

        {/* 7. Expectancy per Trade */}
        <div className="bg-[#12161c] p-3.5">
          <div className="text-xs text-[#848e9c]">Expectancy / Trade</div>
          <div
            className={`mt-1 font-mono text-lg font-semibold tabular-nums ${
              metrics.expectancyUsd > 0
                ? 'text-[#0ecb81]'
                : metrics.expectancyUsd < 0
                  ? 'text-[#f6465d]'
                  : 'text-[#eaecef]'
            }`}
          >
            {formatSignedUsd(metrics.expectancyUsd)}
          </div>
          <div className="mt-0.5 font-mono text-xs text-[#848e9c] tabular-nums">
            Net avg per closed trade
          </div>
        </div>

        {/* 8. Total Trades */}
        <div className="bg-[#12161c] p-3.5">
          <div className="text-xs text-[#848e9c]">Total Trades</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#eaecef] tabular-nums">
            {metrics.totalTrades.toLocaleString()}
          </div>
          <div className="mt-0.5 font-mono text-xs text-[#848e9c] tabular-nums">
            Closed round-trips
          </div>
        </div>

        {/* 9. Avg Win / Avg Loss */}
        <div className="bg-[#12161c] p-3.5">
          <div className="text-xs text-[#848e9c]">Avg Win / Avg Loss</div>
          <div className="mt-1 flex items-baseline gap-1.5 font-mono text-sm font-semibold tabular-nums">
            <span className="text-[#0ecb81]">{formatSignedUsd(metrics.avgWinUsd)}</span>
            <span className="text-[#5e6673]">/</span>
            <span className="text-[#f6465d]">{formatSignedUsd(metrics.avgLossUsd)}</span>
          </div>
          <div className="mt-1.5 font-mono text-xs text-[#848e9c] tabular-nums">
            Payoff:{' '}
            {metrics.avgLossUsd !== 0
              ? (metrics.avgWinUsd / Math.abs(metrics.avgLossUsd)).toFixed(2)
              : '—'}
          </div>
        </div>

        {/* 10. Total Fees + Slippage Paid */}
        <div className="bg-[#12161c] p-3.5">
          <div className="text-xs text-[#848e9c]">Fees + Slippage Paid</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#eaecef] tabular-nums">
            {formatUsd(metrics.totalFeesAndSlippageUsd)}
          </div>
          <div className="mt-0.5 font-mono text-xs text-[#848e9c] tabular-nums">
            {config.feePct}% fee · {config.slippagePct}% slip
          </div>
        </div>
      </div>

      {/* IS vs. OOS Comparison Table right above the chart (only when split is active) */}
      {split && (
        <SplitComparisonTable
          split={split}
          activeView={viewMode}
          onSelectView={handleSelectView}
        />
      )}

      {/* Interactive Candlestick + Equity Curve */}
      <BacktestChart
        result={activeResult}
        focusedTrade={focusedTrade}
        splitLineTime={split && viewMode === 'full' ? split.splitTime : null}
      />

      {/* Trade Log Table */}
      <div className="overflow-hidden rounded-md border border-[#1e2530] bg-[#12161c]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1e2530] px-4 py-3">
          <div className="flex items-baseline gap-2.5">
            <h3 className="text-sm font-semibold text-[#eaecef]">Trade Log</h3>
            <span className="font-mono text-xs text-[#848e9c] tabular-nums">
              {trades.length} {trades.length === 1 ? 'trade' : 'trades'}
              {trades.length > 0 ? ' · Click a row to zoom chart' : ''}
            </span>
          </div>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={trades.length === 0}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[#2b3139] bg-[#0b0e11] px-3 text-xs font-medium text-[#eaecef] transition-colors hover:border-[#f0b90b] hover:text-[#f0b90b] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Export CSV
          </button>
        </div>

        {trades.length === 0 ? (
          <div className="px-4 py-10 text-center text-sm text-[#848e9c]">
            No trades were triggered for <span className="font-mono text-[#eaecef]">{config.symbol}</span>{' '}
            ({config.timeframe}) between {segmentStartDate} and {segmentEndDate}.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[920px] border-collapse text-left font-mono text-xs tabular-nums">
              <thead>
                <tr className="border-b border-[#1e2530] bg-[#0e1217] text-[#848e9c]">
                  <th className="px-3.5 py-2.5 font-medium">#</th>
                  <th className="px-3.5 py-2.5 font-medium">Entry Time (UTC)</th>
                  <th className="px-3.5 py-2.5 text-right font-medium">Entry Price</th>
                  <th className="px-3.5 py-2.5 font-medium">Exit Time (UTC)</th>
                  <th className="px-3.5 py-2.5 text-right font-medium">Exit Price</th>
                  <th className="px-3.5 py-2.5 text-right font-medium">Quantity</th>
                  <th className="px-3.5 py-2.5 text-right font-medium">Gross PnL</th>
                  <th className="px-3.5 py-2.5 text-right font-medium">Fees + Slip</th>
                  <th className="px-3.5 py-2.5 text-right font-medium">Net PnL</th>
                  <th className="px-3.5 py-2.5 text-right font-medium">Exit Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1a2029]">
                {trades.map((trade) => {
                  const isSelected = focusedTrade?.id === trade.id;
                  const isWin = trade.netPnl >= 0;
                  return (
                    <tr
                      key={trade.id}
                      onClick={() => setFocusedTrade(trade)}
                      className={`cursor-pointer transition-colors hover:bg-[#19202a] ${
                        isSelected ? 'bg-[#1d2531]' : ''
                      }`}
                    >
                      <td className="px-3.5 py-2.5 text-[#848e9c]">{trade.id}</td>
                      <td className="px-3.5 py-2.5 text-[#c9d1d9]">
                        {formatUtcTimestamp(trade.entryTime)}
                      </td>
                      <td className="px-3.5 py-2.5 text-right text-[#eaecef]">
                        {formatPrice(trade.entryPrice, exchangeRules.tickSize)}
                      </td>
                      <td className="px-3.5 py-2.5 text-[#c9d1d9]">
                        {formatUtcTimestamp(trade.exitTime)}
                      </td>
                      <td className="px-3.5 py-2.5 text-right text-[#eaecef]">
                        {formatPrice(trade.exitPrice, exchangeRules.tickSize)}
                      </td>
                      <td className="px-3.5 py-2.5 text-right text-[#c9d1d9]">
                        {formatQty(trade.quantity, exchangeRules.stepSize)}
                      </td>
                      <td
                        className={`px-3.5 py-2.5 text-right ${
                          trade.grossPnl >= 0 ? 'text-[#0ecb81]' : 'text-[#f6465d]'
                        }`}
                      >
                        {formatSignedUsd(trade.grossPnl)}
                      </td>
                      <td className="px-3.5 py-2.5 text-right text-[#848e9c]">
                        {formatUsd(trade.feesAndSlippage)}
                      </td>
                      <td
                        className={`px-3.5 py-2.5 text-right font-medium ${
                          isWin ? 'text-[#0ecb81]' : 'text-[#f6465d]'
                        }`}
                      >
                        {formatSignedUsd(trade.netPnl)}{' '}
                        <span className="text-[11px] opacity-85">
                          ({formatSignedPct(trade.netPnlPct)})
                        </span>
                      </td>
                      <td
                        className={`px-3.5 py-2.5 text-right font-sans text-xs font-medium ${
                          trade.exitReason === 'Take Profit'
                            ? 'text-[#0ecb81]'
                            : trade.exitReason === 'Stop Loss' || trade.exitReason === 'Trailing Stop'
                              ? 'text-[#f6465d]'
                              : 'text-[#c9d1d9]'
                        }`}
                      >
                        {trade.exitReason}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
};
