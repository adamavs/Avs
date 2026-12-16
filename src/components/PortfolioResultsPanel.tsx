import React, { useEffect, useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import type {
  PortfolioBacktestResult,
  PortfolioSymbolChartData,
  SplitViewMode,
  Trade,
} from '../types';
import { AssetBreakdownTable } from './AssetBreakdownTable';
import { PortfolioCharts } from './PortfolioCharts';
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

interface PortfolioResultsPanelProps {
  result: PortfolioBacktestResult;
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

export const PortfolioResultsPanel: React.FC<PortfolioResultsPanelProps> = ({
  result,
  onLoadSymbolChart,
}) => {
  const [viewMode, setViewMode] = useState<SplitViewMode>('full');
  const [selectedSymbol, setSelectedSymbol] = useState<string>(result.symbols[0] ?? 'BTCUSDT');
  const [tradeSymbolFilter, setTradeSymbolFilter] = useState<string>('ALL');
  const [focusedTrade, setFocusedTrade] = useState<Trade | null>(null);
  const [lazyChartsCache, setLazyChartsCache] = useState<
    Record<string, PortfolioSymbolChartData>
  >({});
  const [isLoadingSymbolChart, setIsLoadingSymbolChart] = useState(false);
  const [symbolChartError, setSymbolChartError] = useState<string | null>(null);

  useEffect(() => {
    setViewMode('full');
    setSelectedSymbol(result.symbols[0] ?? 'BTCUSDT');
    setTradeSymbolFilter('ALL');
    setFocusedTrade(null);
    setLazyChartsCache({});
    setIsLoadingSymbolChart(false);
    setSymbolChartError(null);
  }, [result]);

  const split = result.split;
  const activeResult =
    split && viewMode === 'inSample'
      ? split.inSample
      : split && viewMode === 'outOfSample'
        ? split.outOfSample
        : result;

  const {
    metrics,
    portfolioMetrics,
    trades,
    config,
    symbols,
    timeline,
    assetBreakdown,
    symbolCharts,
    loadedTimeframes,
    executionTimeMs,
  } = activeResult;

  const lazyCacheKey = `${viewMode}:${selectedSymbol}`;
  const cachedLazyChart = lazyChartsCache[lazyCacheKey] ?? null;

  useEffect(() => {
    const inlineChart = activeResult.symbolCharts[selectedSymbol];
    const hasInlineCandles = inlineChart && inlineChart.candles.length > 0;
    const needsLazyLoad = Boolean(activeResult.symbolChartsLazy || !hasInlineCandles);

    if (!selectedSymbol || hasInlineCandles || cachedLazyChart || !needsLazyLoad || !onLoadSymbolChart) {
      setIsLoadingSymbolChart(false);
      setSymbolChartError(null);
      return;
    }

    let cancelled = false;
    setIsLoadingSymbolChart(true);
    setSymbolChartError(null);

    onLoadSymbolChart(selectedSymbol, viewMode)
      .then((loaded) => {
        if (cancelled) return;
        if (loaded) {
          setLazyChartsCache((prev) => ({ ...prev, [lazyCacheKey]: loaded }));
        }
        setIsLoadingSymbolChart(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setSymbolChartError(err instanceof Error ? err.message : String(err));
        setIsLoadingSymbolChart(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeResult, selectedSymbol, viewMode, lazyCacheKey, cachedLazyChart, onLoadSymbolChart]);

  const filteredTrades = useMemo(() => {
    if (tradeSymbolFilter === 'ALL') return trades;
    return trades.filter((t) => t.symbol === tradeSymbolFilter);
  }, [trades, tradeSymbolFilter]);

  const handleSelectView = (nextView: SplitViewMode) => {
    setViewMode(nextView);
    setFocusedTrade(null);
  };

  const handleRowSelectTrade = (trade: Trade) => {
    if (trade.symbol && symbolCharts[trade.symbol]) {
      setSelectedSymbol(trade.symbol);
    }
    setFocusedTrade(trade);
  };

  const alphaVsBh = metrics.netProfitPct - metrics.buyAndHoldPct;
  const profitFactorDisplay =
    metrics.profitFactor === null ? '∞' : metrics.profitFactor.toFixed(2);

  const segmentSuffix =
    split && viewMode === 'inSample'
      ? '_IS'
      : split && viewMode === 'outOfSample'
        ? '_OOS'
        : '';

  const handleExportCsv = () => {
    const csv = buildTradesCsv(filteredTrades, 'PORTFOLIO');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const filterTag = tradeSymbolFilter === 'ALL' ? 'PORTFOLIO' : tradeSymbolFilter;
    a.href = url;
    a.download = `${filterTag}_${config.timeframe}_${config.startDate}_${config.endDate}${segmentSuffix}_trades.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const segmentStartDate =
    timeline.length > 0 ? new Date(timeline[0]).toISOString().slice(0, 10) : config.startDate;
  const segmentEndDate =
    timeline.length > 0
      ? new Date(timeline[timeline.length - 1]).toISOString().slice(0, 10)
      : config.endDate;

  const allocLabel =
    portfolioMetrics.allocationMode === 'shared_pool' ? 'Shared Pool' : 'Equal-Weight Isolated';

  const entryPriorityShortLabel =
    portfolioMetrics.allocationMode === 'shared_pool'
      ? portfolioMetrics.entryPriority === 'risk_adjusted'
        ? 'Risk-Adjusted'
        : portfolioMetrics.entryPriority === 'relative_volume'
          ? 'Rel. Volume'
          : 'Trend-Efficiency'
      : null;

  const skippedBySlotOrCash = portfolioMetrics.skippedBySlotOrCashCap ?? 0;
  const skippedByMinNotional = portfolioMetrics.skippedByMinNotional ?? 0;

  return (
    <section
      aria-label="Portfolio backtest results"
      data-testid="portfolio-results-panel"
      className="mx-auto max-w-[1440px] space-y-5 px-4 py-5 sm:px-6"
    >
      {/* Run summary metadata line + optional 3-button IS/OOS view switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-2.5">
          <h2 className="text-sm font-semibold text-[#eaecef]">Portfolio Performance Summary</h2>
          <span className="font-mono text-xs text-[#848e9c] tabular-nums">
            {portfolioMetrics.activeSymbolsCount}/{portfolioMetrics.totalSymbolsRequested} assets ·{' '}
            {allocLabel}
            {entryPriorityShortLabel ? ` (${entryPriorityShortLabel})` : ''} · {config.timeframe} ·{' '}
            {timeline.length.toLocaleString()} bars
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

          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-xs text-[#848e9c] tabular-nums">
            <span>
              Final Equity:{' '}
              <span className="font-semibold text-[#eaecef]">
                {formatUsd(metrics.finalEquity)}
              </span>
            </span>
            <span aria-hidden="true">·</span>
            <span data-testid="slot-contention-summary">
              Skipped:{' '}
              <span className={skippedBySlotOrCash > 0 ? 'text-[#f0b90b]' : 'text-[#c9d1d9]'}>
                {skippedBySlotOrCash.toLocaleString()}
              </span>{' '}
              Max Pos/Cash ·{' '}
              <span className={skippedByMinNotional > 0 ? 'text-[#f0b90b]' : 'text-[#c9d1d9]'}>
                {skippedByMinNotional.toLocaleString()}
              </span>{' '}
              Min Notional
            </span>
          </div>
        </div>
      </div>

      {/* Flat Hairline Metrics Grid (10 core metrics + Avg/Max Open Positions + Avg Capital Utilization) */}
      <div
        data-testid="portfolio-metrics-grid"
        className="grid grid-cols-2 gap-px overflow-hidden rounded-md border border-[#1e2530] bg-[#1e2530] sm:grid-cols-3 lg:grid-cols-6"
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

        {/* 2. Equal-Weight Buy & Hold */}
        <div className="bg-[#12161c] p-3.5">
          <div className="text-xs text-[#848e9c]">Equal-Weight B&amp;H</div>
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

        {/* 7. Expectancy / Trade */}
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
            Across {portfolioMetrics.activeSymbolsCount} symbols
          </div>
        </div>

        {/* 9. Avg Win / Avg Loss */}
        <div className="bg-[#12161c] p-3.5">
          <div className="text-xs text-[#848e9c]">Avg Win / Avg Loss</div>
          <div className="mt-1 flex items-baseline gap-1 font-mono text-sm font-semibold tabular-nums">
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

        {/* 10. Fees + Slippage Paid */}
        <div className="bg-[#12161c] p-3.5">
          <div className="text-xs text-[#848e9c]">Fees + Slippage Paid</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#eaecef] tabular-nums">
            {formatUsd(metrics.totalFeesAndSlippageUsd)}
          </div>
          <div className="mt-0.5 font-mono text-xs text-[#848e9c] tabular-nums">
            {config.feePct}% fee · {config.slippagePct}% slip
          </div>
        </div>

        {/* 11. Avg / Max Open Positions */}
        <div className="bg-[#12161c] p-3.5">
          <div className="text-xs text-[#848e9c]">Avg / Max Open Pos</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#eaecef] tabular-nums">
            {portfolioMetrics.avgOpenPositions.toFixed(2)}{' '}
            <span className="text-sm font-normal text-[#848e9c]">
              / {portfolioMetrics.maxOpenPositions}
            </span>
          </div>
          <div className="mt-0.5 font-mono text-xs text-[#848e9c] tabular-nums">
            {portfolioMetrics.allocationMode === 'shared_pool'
              ? `Cap: ${config.maxOpenPositions ?? 5} slots`
              : `${portfolioMetrics.activeSymbolsCount} isolated sleeves`}
          </div>
        </div>

        {/* 12. Avg Capital Utilization (%) */}
        <div className="bg-[#12161c] p-3.5">
          <div className="text-xs text-[#848e9c]">Avg Capital Util.</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#eaecef] tabular-nums">
            {formatPct(portfolioMetrics.avgCapitalUtilizationPct)}
          </div>
          <div className="mt-0.5 font-mono text-xs text-[#848e9c] tabular-nums">
            {portfolioMetrics.allocationMode === 'shared_pool'
              ? `Max ${config.maxAllocationPct ?? 25}% / asset`
              : `${(100 / Math.max(1, portfolioMetrics.activeSymbolsCount)).toFixed(1)}% / asset`}
          </div>
        </div>
      </div>

      {/* IS vs. OOS Comparison Table (only when split is active) */}
      {split && (
        <SplitComparisonTable
          split={split}
          activeView={viewMode}
          onSelectView={handleSelectView}
        />
      )}

      {/* Portfolio Equity Curve + Drawdown Curve + Individual Symbol Inspector */}
      <PortfolioCharts
        result={activeResult}
        selectedSymbol={selectedSymbol}
        onSelectSymbol={setSelectedSymbol}
        focusedTrade={focusedTrade}
        splitLineTime={split && viewMode === 'full' ? split.splitTime : null}
        overrideSymbolData={cachedLazyChart}
        isLoadingSymbolChart={isLoadingSymbolChart}
        symbolChartError={symbolChartError}
      />

      {/* Sortable Per-Asset Breakdown Table */}
      <AssetBreakdownTable
        rows={assetBreakdown}
        selectedSymbol={selectedSymbol}
        onSelectSymbol={(sym) => {
          setSelectedSymbol(sym);
          setFocusedTrade(null);
        }}
      />

      {/* Unified Trade Log with Symbol Column, Filter Dropdown & CSV Export */}
      <div className="overflow-hidden rounded-md border border-[#1e2530] bg-[#12161c]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1e2530] px-4 py-3">
          <div className="flex flex-wrap items-baseline gap-2.5">
            <h3 className="text-sm font-semibold text-[#eaecef]">Unified Trade Log</h3>
            <span className="font-mono text-xs text-[#848e9c] tabular-nums">
              {filteredTrades.length} {filteredTrades.length === 1 ? 'trade' : 'trades'}
              {tradeSymbolFilter !== 'ALL' ? ` (${tradeSymbolFilter})` : ''}
              {filteredTrades.length > 0 ? ' · Click a row to inspect asset chart' : ''}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="trade-log-symbol-filter" className="sr-only">
              Filter trades by symbol
            </label>
            <select
              id="trade-log-symbol-filter"
              aria-label="Filter trades by symbol"
              value={tradeSymbolFilter}
              onChange={(e) => setTradeSymbolFilter(e.target.value)}
              className="h-8 rounded-md border border-[#2b3139] bg-[#0b0e11] px-2.5 font-mono text-xs text-[#eaecef] transition-colors focus:border-[#f0b90b] focus:outline-none"
            >
              <option value="ALL">All Symbols ({trades.length})</option>
              {symbols.map((sym) => {
                const count = trades.filter((t) => t.symbol === sym).length;
                return (
                  <option key={sym} value={sym}>
                    {sym} ({count})
                  </option>
                );
              })}
            </select>

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredTrades.length === 0}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[#2b3139] bg-[#0b0e11] px-3 text-xs font-medium text-[#eaecef] transition-colors hover:border-[#f0b90b] hover:text-[#f0b90b] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Export CSV
            </button>
          </div>
        </div>

        {filteredTrades.length === 0 ? (
          <div className="px-4 py-10 text-center text-sm text-[#848e9c]">
            No trades were triggered
            {tradeSymbolFilter !== 'ALL' ? ` for ${tradeSymbolFilter}` : ' across the selected basket'}{' '}
            ({config.timeframe}) between {segmentStartDate} and {segmentEndDate}.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1000px] border-collapse text-left font-mono text-xs tabular-nums">
              <thead>
                <tr className="border-b border-[#1e2530] bg-[#0e1217] text-[#848e9c]">
                  <th className="px-3.5 py-2.5 font-medium">#</th>
                  <th className="px-3.5 py-2.5 font-medium">Symbol</th>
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
                {filteredTrades.map((trade) => {
                  const isSelected = focusedTrade?.id === trade.id;
                  const isWin = trade.netPnl >= 0;
                  const symRules = trade.symbol
                    ? symbolCharts[trade.symbol]?.exchangeRules
                    : undefined;
                  const tickSize = symRules?.tickSize ?? 0.01;
                  const stepSize = symRules?.stepSize ?? 0.00001;

                  return (
                    <tr
                      key={`${trade.symbol ?? 'P'}-${trade.id}`}
                      onClick={() => handleRowSelectTrade(trade)}
                      className={`cursor-pointer transition-colors hover:bg-[#19202a] ${
                        isSelected ? 'bg-[#1d2531]' : ''
                      }`}
                    >
                      <td className="px-3.5 py-2.5 text-[#848e9c]">{trade.id}</td>
                      <td className="px-3.5 py-2.5 font-semibold text-[#eaecef]">
                        {trade.symbol ?? '—'}
                      </td>
                      <td className="px-3.5 py-2.5 text-[#c9d1d9]">
                        {formatUtcTimestamp(trade.entryTime)}
                      </td>
                      <td className="px-3.5 py-2.5 text-right text-[#eaecef]">
                        {formatPrice(trade.entryPrice, tickSize)}
                      </td>
                      <td className="px-3.5 py-2.5 text-[#c9d1d9]">
                        {formatUtcTimestamp(trade.exitTime)}
                      </td>
                      <td className="px-3.5 py-2.5 text-right text-[#eaecef]">
                        {formatPrice(trade.exitPrice, tickSize)}
                      </td>
                      <td className="px-3.5 py-2.5 text-right text-[#c9d1d9]">
                        {formatQty(trade.quantity, stepSize)}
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
                            : trade.exitReason === 'Stop Loss' ||
                                trade.exitReason === 'Trailing Stop'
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
