import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  History,
  Link2,
  Loader2,
  RotateCcw,
  Server,
  XCircle,
} from 'lucide-react';
import {
  countPortfolioSymbolTokens,
  getPortfolioMemoryWarning,
  MAX_PORTFOLIO_SYMBOLS,
  TOP_10_SPOT_PRESET,
  TOP_30_SPOT_PRESET,
  TOP_50_SPOT_PRESET,
} from '../binanceApi';
import { PWAInstallButton } from './PWAInstallButton';
import type {
  BacktestConfig,
  BacktestMode,
  EntryPriorityMode,
  ExecutionMode,
  PortfolioAllocationMode,
  ServerHealthResponse,
  SplitMode,
  Timeframe,
} from '../types';

const TIMEFRAMES: readonly Timeframe[] = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'];

const SPLIT_OPTIONS: ReadonlyArray<{ value: SplitMode; label: string }> = [
  { value: 'off', label: 'Off' },
  { value: '70/30', label: '70% / 30%' },
  { value: '80/20', label: '80% / 20%' },
  { value: '60/40', label: '60% / 40%' },
];

const ALLOCATION_OPTIONS: ReadonlyArray<{ value: PortfolioAllocationMode; label: string }> = [
  { value: 'shared_pool', label: 'Shared Pool' },
  { value: 'equal_weight', label: 'Equal-Weight Isolated' },
];

const ENTRY_PRIORITY_OPTIONS: ReadonlyArray<{ value: EntryPriorityMode; label: string }> = [
  { value: 'trend_efficiency', label: 'Trend-Efficiency Momentum (Recommended)' },
  { value: 'risk_adjusted', label: 'Risk-Adjusted Momentum (Return / ATR%)' },
  { value: 'relative_volume', label: 'Relative Volume (Legacy)' },
];

const PORTFOLIO_PRESETS: ReadonlyArray<{ label: string; value: string }> = [
  { label: 'Top 10 Spot', value: TOP_10_SPOT_PRESET },
  { label: 'Top 30 Spot', value: TOP_30_SPOT_PRESET },
  { label: 'Top 50 Spot', value: TOP_50_SPOT_PRESET },
];

const POPULAR_SYMBOLS = [
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'BNBUSDT',
  'XRPUSDT',
  'ADAUSDT',
  'AVAXUSDT',
  'DOGEUSDT',
  'LINKUSDT',
  'SUIUSDT',
  'DOTUSDT',
  'LTCUSDT',
];

interface ConfigBarProps {
  config: BacktestConfig;
  disabled: boolean;
  onChange: (next: BacktestConfig) => void;
  onResetDefaults: () => void;
  executionMode: ExecutionMode;
  onExecutionModeChange: (mode: ExecutionMode) => void;
  serverUrl: string;
  onServerUrlChange: (url: string) => void;
  onTestServerHealth: () => void;
  serverHealthState: 'idle' | 'testing' | 'ok' | 'error';
  serverHealthMessage: string | null;
  serverHealthData: ServerHealthResponse | null;
  onOpenJobsDrawer: () => void;
  activeServerJobsCount: number;
}

export const ConfigBar: React.FC<ConfigBarProps> = ({
  config,
  disabled,
  onChange,
  onResetDefaults,
  executionMode,
  onExecutionModeChange,
  serverUrl,
  onServerUrlChange,
  onTestServerHealth,
  serverHealthState,
  serverHealthMessage,
  serverHealthData,
  onOpenJobsDrawer,
  activeServerJobsCount,
}) => {
  const [showServerUrlBar, setShowServerUrlBar] = useState(false);

  const mode: BacktestMode = config.mode ?? 'single';
  const allocationMode: PortfolioAllocationMode = config.allocationMode ?? 'shared_pool';
  const entryPriority: EntryPriorityMode = config.entryPriority ?? 'trend_efficiency';
  const isPortfolio = mode === 'portfolio';
  const isServerMode = executionMode === 'server';

  const symbolTokenCount = isPortfolio
    ? countPortfolioSymbolTokens(config.portfolioSymbols ?? '')
    : 0;
  const memoryWarning = isPortfolio
    ? getPortfolioMemoryWarning(symbolTokenCount, config.timeframe, config.startDate, config.endDate)
    : { warn: false, estimatedCandles: 0, rangeDays: 0 };

  const update = <K extends keyof BacktestConfig>(key: K, value: BacktestConfig[K]) => {
    onChange({ ...config, [key]: value });
  };

  return (
    <section
      aria-label="Backtest configuration"
      className="border-b border-[#1e2530] bg-[#12161c]"
    >
      <div className="mx-auto max-w-[1440px] px-4 py-3.5 sm:px-6">
        {/* Compact brand, mode toggles & actions header line */}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-base font-semibold tracking-tight text-[#eaecef] whitespace-nowrap shrink-0">
              SpotBacktest
            </h1>

            {/* Segmented Mode Toggle: Single Asset | Portfolio */}
            <div
              role="group"
              aria-label="Backtest mode"
              className="inline-flex items-center rounded-md border border-[#2b3139] bg-[#0b0e11] p-0.5"
            >
              <button
                type="button"
                aria-pressed={!isPortfolio}
                disabled={disabled}
                onClick={() => update('mode', 'single')}
                className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b] disabled:opacity-60 ${
                  !isPortfolio
                    ? 'bg-[#2b3139] text-[#eaecef]'
                    : 'text-[#848e9c] hover:text-[#eaecef]'
                }`}
              >
                Single Asset
              </button>
              <button
                type="button"
                aria-pressed={isPortfolio}
                disabled={disabled}
                onClick={() => update('mode', 'portfolio')}
                className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b] disabled:opacity-60 ${
                  isPortfolio
                    ? 'bg-[#2b3139] text-[#eaecef]'
                    : 'text-[#848e9c] hover:text-[#eaecef]'
                }`}
              >
                Portfolio
              </button>
            </div>

            {/* Execution Mode Toggle: Browser (Local) | Server (Background) */}
            <div
              role="group"
              aria-label="Execution mode"
              className="inline-flex items-center rounded-md border border-[#2b3139] bg-[#0b0e11] p-0.5"
            >
              <button
                type="button"
                aria-pressed={!isServerMode}
                disabled={disabled}
                onClick={() => onExecutionModeChange('browser')}
                className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b] disabled:opacity-60 ${
                  !isServerMode
                    ? 'bg-[#2b3139] text-[#eaecef]'
                    : 'text-[#848e9c] hover:text-[#eaecef]'
                }`}
              >
                Browser (Local)
              </button>
              <button
                type="button"
                aria-pressed={isServerMode}
                disabled={disabled}
                onClick={() => onExecutionModeChange('server')}
                className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b] disabled:opacity-60 ${
                  isServerMode
                    ? 'bg-[#f0b90b]/20 text-[#f0b90b]'
                    : 'text-[#848e9c] hover:text-[#eaecef]'
                }`}
              >
                <Server className="h-3 w-3" aria-hidden="true" />
                Server (Background)
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs text-[#848e9c]">
            <span className="hidden xl:inline whitespace-nowrap">
              Binance Spot · Long-Only · Next-Open Fill
            </span>

            {isServerMode && (
              <button
                type="button"
                aria-expanded={showServerUrlBar}
                onClick={() => setShowServerUrlBar((prev) => !prev)}
                className={`inline-flex h-7 items-center gap-1.5 rounded border px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b] whitespace-nowrap shrink-0 ${
                  showServerUrlBar || serverUrl
                    ? 'border-[#f0b90b]/50 bg-[#0b0e11] text-[#f0b90b]'
                    : 'border-[#2b3139] bg-[#0b0e11] text-[#848e9c] hover:border-[#3e4756] hover:text-[#eaecef]'
                }`}
              >
                <Link2 className="h-3 w-3" aria-hidden="true" />
                Server URL
              </button>
            )}

            <button
              type="button"
              onClick={onOpenJobsDrawer}
              data-testid="open-server-jobs-btn"
              className="inline-flex h-7 items-center gap-1.5 rounded border border-[#2b3139] bg-[#0b0e11] px-2 text-xs font-medium text-[#c9d1d9] transition-colors hover:border-[#f0b90b]/60 hover:text-[#eaecef] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b] whitespace-nowrap shrink-0"
            >
              <History className="h-3 w-3 text-[#f0b90b]" aria-hidden="true" />
              Server Jobs
              {activeServerJobsCount > 0 && (
                <span className="ml-0.5 rounded bg-[#f0b90b]/20 px-1 font-mono text-[10px] font-semibold text-[#f0b90b] tabular-nums">
                  {activeServerJobsCount}
                </span>
              )}
            </button>

            <PWAInstallButton disabled={disabled} />

            <button
              type="button"
              disabled={disabled}
              onClick={onResetDefaults}
              className="inline-flex h-7 items-center gap-1.5 rounded border border-[#2b3139] bg-[#0b0e11] px-2 text-xs font-medium text-[#848e9c] transition-colors hover:border-[#3e4756] hover:text-[#eaecef] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              Reset Defaults
            </button>
          </div>
        </div>

        {/* Collapsible Server URL bar (shown when toggled in Server mode) */}
        {isServerMode && showServerUrlBar && (
          <div
            data-testid="server-url-bar"
            className="mb-3 rounded-md border border-[#2b3139] bg-[#0b0e11] px-3 py-2.5"
          >
            <div className="flex flex-wrap items-center gap-2">
              <label
                htmlFor="cfg-server-url"
                className="text-xs font-medium text-[#848e9c] whitespace-nowrap"
              >
                Backend URL
              </label>
              <input
                id="cfg-server-url"
                type="url"
                value={serverUrl}
                disabled={disabled}
                onChange={(e) => onServerUrlChange(e.target.value)}
                placeholder="Empty = same origin (or https://your-vps.example.com)"
                spellCheck={false}
                autoComplete="off"
                className="h-8 min-w-[220px] flex-1 rounded border border-[#2b3139] bg-[#12161c] px-2.5 font-mono text-xs text-[#eaecef] placeholder-[#5e6673] transition-colors focus:border-[#f0b90b] focus:outline-none disabled:opacity-60"
              />
              <button
                type="button"
                onClick={onTestServerHealth}
                disabled={serverHealthState === 'testing'}
                data-testid="test-server-health-btn"
                className="inline-flex h-8 items-center gap-1.5 rounded border border-[#2b3139] bg-[#12161c] px-3 text-xs font-medium text-[#eaecef] transition-colors hover:border-[#f0b90b] hover:text-[#f0b90b] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b] disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {serverHealthState === 'testing' && (
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                )}
                Test Connection
              </button>
            </div>
            {serverHealthMessage && (
              <div
                data-testid="server-health-status"
                className={`mt-2 flex items-center gap-1.5 font-mono text-[11px] ${
                  serverHealthState === 'ok'
                    ? 'text-[#0ecb81]'
                    : serverHealthState === 'error'
                      ? 'text-[#ff8a98]'
                      : 'text-[#848e9c]'
                }`}
              >
                {serverHealthState === 'ok' && (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                )}
                {serverHealthState === 'error' && (
                  <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>
                  {serverHealthMessage}
                  {serverHealthState === 'ok' && serverHealthData
                    ? ` · ${serverHealthData.activeJobs} active / ${serverHealthData.totalJobs} saved jobs`
                    : ''}
                </span>
              </div>
            )}
          </div>
        )}

        {/* Portfolio-Only Controls */}
        {isPortfolio && (
          <div className="mb-3 space-y-3">
            {/* Row 1: Symbols Input + Presets + Allocation Mode */}
            <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-12">
              <div className="flex flex-col gap-1 sm:col-span-8 lg:col-span-9">
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                  <label
                    htmlFor="cfg-portfolio-symbols"
                    className="text-xs font-medium text-[#848e9c]"
                  >
                    Symbols (2–{MAX_PORTFOLIO_SYMBOLS} USDT pairs)
                    {symbolTokenCount > 0 && (
                      <span
                        data-testid="portfolio-symbol-count"
                        className={`ml-1.5 font-mono text-[11px] tabular-nums ${
                          symbolTokenCount > MAX_PORTFOLIO_SYMBOLS
                            ? 'text-[#f6465d]'
                            : 'text-[#c9d1d9]'
                        }`}
                      >
                        · {symbolTokenCount} selected
                      </span>
                    )}
                  </label>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {PORTFOLIO_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        disabled={disabled}
                        onClick={() => update('portfolioSymbols', preset.value)}
                        className="rounded border border-[#2b3139] bg-[#0b0e11] px-2 py-0.5 font-mono text-[11px] font-medium text-[#f0b90b] transition-colors hover:border-[#f0b90b]/70 hover:bg-[#1a1f27] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b] disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
                <input
                  id="cfg-portfolio-symbols"
                  type="text"
                  value={config.portfolioSymbols ?? ''}
                  disabled={disabled}
                  onChange={(e) => update('portfolioSymbols', e.target.value.toUpperCase())}
                  placeholder="BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT"
                  spellCheck={false}
                  autoComplete="off"
                  className="h-10 w-full rounded-md border border-[#2b3139] bg-[#0b0e11] px-3 font-mono text-xs font-medium text-[#eaecef] placeholder-[#5e6673] transition-colors focus:border-[#f0b90b] focus:outline-none disabled:opacity-60"
                />
              </div>

              <div className="flex flex-col gap-1 sm:col-span-4 lg:col-span-3">
                <label
                  htmlFor="cfg-allocation-mode"
                  className="text-xs font-medium text-[#848e9c]"
                >
                  Allocation Mode
                </label>
                <select
                  id="cfg-allocation-mode"
                  value={allocationMode}
                  disabled={disabled}
                  onChange={(e) =>
                    update('allocationMode', e.target.value as PortfolioAllocationMode)
                  }
                  className="h-10 w-full rounded-md border border-[#2b3139] bg-[#0b0e11] px-2.5 font-mono text-xs font-medium text-[#eaecef] transition-colors focus:border-[#f0b90b] focus:outline-none disabled:opacity-60"
                >
                  {ALLOCATION_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Row 2: Shared Pool Entry Priority & Risk Controls */}
            {allocationMode === 'shared_pool' && (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-12">
                <div className="col-span-2 flex flex-col gap-1 sm:col-span-6 lg:col-span-6">
                  <label
                    htmlFor="cfg-entry-priority"
                    className="text-xs font-medium text-[#848e9c]"
                  >
                    Entry Priority
                  </label>
                  <select
                    id="cfg-entry-priority"
                    value={entryPriority}
                    disabled={disabled}
                    onChange={(e) => update('entryPriority', e.target.value as EntryPriorityMode)}
                    className="h-10 w-full rounded-md border border-[#2b3139] bg-[#0b0e11] px-2.5 font-mono text-xs font-medium text-[#eaecef] transition-colors focus:border-[#f0b90b] focus:outline-none disabled:opacity-60"
                  >
                    {ENTRY_PRIORITY_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="col-span-1 flex flex-col gap-1 sm:col-span-3 lg:col-span-3">
                  <label
                    htmlFor="cfg-max-positions"
                    className="text-xs font-medium text-[#848e9c]"
                  >
                    Max Open Positions
                  </label>
                  <input
                    id="cfg-max-positions"
                    type="number"
                    min="1"
                    max={MAX_PORTFOLIO_SYMBOLS}
                    step="1"
                    value={
                      typeof config.maxOpenPositions === 'number' &&
                      Number.isFinite(config.maxOpenPositions)
                        ? config.maxOpenPositions
                        : ''
                    }
                    disabled={disabled}
                    onChange={(e) => {
                      const v = e.target.value === '' ? NaN : Number(e.target.value);
                      update('maxOpenPositions', v);
                    }}
                    className="h-10 w-full rounded-md border border-[#2b3139] bg-[#0b0e11] px-3 font-mono text-sm text-[#eaecef] tabular-nums transition-colors focus:border-[#f0b90b] focus:outline-none disabled:opacity-60"
                  />
                </div>

                <div className="col-span-1 flex flex-col gap-1 sm:col-span-3 lg:col-span-3">
                  <label
                    htmlFor="cfg-max-allocation"
                    className="text-xs font-medium text-[#848e9c]"
                  >
                    Max Allocation / Asset (%)
                  </label>
                  <input
                    id="cfg-max-allocation"
                    type="number"
                    min="5"
                    max="100"
                    step="1"
                    value={
                      typeof config.maxAllocationPct === 'number' &&
                      Number.isFinite(config.maxAllocationPct)
                        ? config.maxAllocationPct
                        : ''
                    }
                    disabled={disabled}
                    onChange={(e) => {
                      const v = e.target.value === '' ? NaN : Number(e.target.value);
                      update('maxAllocationPct', v);
                    }}
                    className="h-10 w-full rounded-md border border-[#2b3139] bg-[#0b0e11] px-3 font-mono text-sm text-[#eaecef] tabular-nums transition-colors focus:border-[#f0b90b] focus:outline-none disabled:opacity-60"
                  />
                </div>
              </div>
            )}

            {/* Non-blocking memory usage warning (>20 symbols on <=15m over >6 months) */}
            {memoryWarning.warn && (
              <div
                role="status"
                data-testid="portfolio-memory-warning"
                className="flex items-start gap-2 rounded-md border border-[#f0b90b]/35 bg-[#f0b90b]/10 px-3 py-2 text-xs text-[#f3d476]"
              >
                <AlertTriangle
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#f0b90b]"
                  aria-hidden="true"
                />
                <span>
                  High memory usage notice: {symbolTokenCount} symbols on {config.timeframe} over{' '}
                  {memoryWarning.rangeDays} days (~{memoryWarning.estimatedCandles.toLocaleString()}{' '}
                  candles) may consume significant browser memory and take longer to fetch.
                  Consider 1h/4h/1d or a shorter range.
                </span>
              </div>
            )}
          </div>
        )}

        {/* Compact Config Controls Grid */}
        <div
          className={`grid grid-cols-2 gap-3 sm:grid-cols-4 ${
            isPortfolio ? 'lg:grid-cols-7' : 'lg:grid-cols-8'
          }`}
        >
          {/* Single Asset Symbol (hidden in Portfolio mode) */}
          {!isPortfolio && (
            <div className="flex flex-col gap-1">
              <label
                htmlFor="cfg-symbol"
                className="text-xs font-medium text-[#848e9c]"
              >
                Symbol
              </label>
              <input
                id="cfg-symbol"
                type="text"
                list="binance-spot-symbols"
                value={config.symbol}
                disabled={disabled}
                onChange={(e) => update('symbol', e.target.value.toUpperCase())}
                placeholder="BTCUSDT"
                spellCheck={false}
                autoComplete="off"
                className="h-10 w-full rounded-md border border-[#2b3139] bg-[#0b0e11] px-3 font-mono text-sm font-medium text-[#eaecef] placeholder-[#5e6673] transition-colors focus:border-[#f0b90b] focus:outline-none disabled:opacity-60"
              />
              <datalist id="binance-spot-symbols">
                {POPULAR_SYMBOLS.map((sym) => (
                  <option key={sym} value={sym} />
                ))}
              </datalist>
            </div>
          )}

          {/* Timeframe */}
          <div className="flex flex-col gap-1">
            <label
              htmlFor="cfg-timeframe"
              className="text-xs font-medium text-[#848e9c]"
            >
              Timeframe
            </label>
            <select
              id="cfg-timeframe"
              value={config.timeframe}
              disabled={disabled}
              onChange={(e) => update('timeframe', e.target.value as Timeframe)}
              className="h-10 w-full rounded-md border border-[#2b3139] bg-[#0b0e11] px-3 font-mono text-sm font-medium text-[#eaecef] transition-colors focus:border-[#f0b90b] focus:outline-none disabled:opacity-60"
            >
              {TIMEFRAMES.map((tf) => (
                <option key={tf} value={tf}>
                  {tf}
                </option>
              ))}
            </select>
          </div>

          {/* Start Date */}
          <div className="flex flex-col gap-1">
            <label
              htmlFor="cfg-start-date"
              className="text-xs font-medium text-[#848e9c]"
            >
              Start Date (UTC)
            </label>
            <input
              id="cfg-start-date"
              type="date"
              value={config.startDate}
              disabled={disabled}
              onChange={(e) => update('startDate', e.target.value)}
              className="h-10 w-full rounded-md border border-[#2b3139] bg-[#0b0e11] px-2.5 font-mono text-xs text-[#eaecef] tabular-nums transition-colors focus:border-[#f0b90b] focus:outline-none disabled:opacity-60"
            />
          </div>

          {/* End Date */}
          <div className="flex flex-col gap-1">
            <label
              htmlFor="cfg-end-date"
              className="text-xs font-medium text-[#848e9c]"
            >
              End Date (UTC)
            </label>
            <input
              id="cfg-end-date"
              type="date"
              value={config.endDate}
              disabled={disabled}
              onChange={(e) => update('endDate', e.target.value)}
              className="h-10 w-full rounded-md border border-[#2b3139] bg-[#0b0e11] px-2.5 font-mono text-xs text-[#eaecef] tabular-nums transition-colors focus:border-[#f0b90b] focus:outline-none disabled:opacity-60"
            />
          </div>

          {/* Initial Capital */}
          <div className="flex flex-col gap-1">
            <label
              htmlFor="cfg-capital"
              className="text-xs font-medium text-[#848e9c]"
            >
              Initial Capital (USDT)
            </label>
            <input
              id="cfg-capital"
              type="number"
              min="10"
              step="100"
              value={Number.isFinite(config.initialCapital) ? config.initialCapital : ''}
              disabled={disabled}
              onChange={(e) => {
                const v = e.target.value === '' ? NaN : Number(e.target.value);
                update('initialCapital', v);
              }}
              className="h-10 w-full rounded-md border border-[#2b3139] bg-[#0b0e11] px-3 font-mono text-sm text-[#eaecef] tabular-nums transition-colors focus:border-[#f0b90b] focus:outline-none disabled:opacity-60"
            />
          </div>

          {/* Spot Fee % */}
          <div className="flex flex-col gap-1">
            <label
              htmlFor="cfg-fee"
              className="text-xs font-medium text-[#848e9c]"
            >
              Spot Fee (%)
            </label>
            <input
              id="cfg-fee"
              type="number"
              min="0"
              max="5"
              step="0.01"
              value={Number.isFinite(config.feePct) ? config.feePct : ''}
              disabled={disabled}
              onChange={(e) => {
                const v = e.target.value === '' ? NaN : Number(e.target.value);
                update('feePct', v);
              }}
              className="h-10 w-full rounded-md border border-[#2b3139] bg-[#0b0e11] px-3 font-mono text-sm text-[#eaecef] tabular-nums transition-colors focus:border-[#f0b90b] focus:outline-none disabled:opacity-60"
            />
          </div>

          {/* Slippage % */}
          <div className="flex flex-col gap-1">
            <label
              htmlFor="cfg-slippage"
              className="text-xs font-medium text-[#848e9c]"
            >
              Slippage (%)
            </label>
            <input
              id="cfg-slippage"
              type="number"
              min="0"
              max="5"
              step="0.01"
              value={Number.isFinite(config.slippagePct) ? config.slippagePct : ''}
              disabled={disabled}
              onChange={(e) => {
                const v = e.target.value === '' ? NaN : Number(e.target.value);
                update('slippagePct', v);
              }}
              className="h-10 w-full rounded-md border border-[#2b3139] bg-[#0b0e11] px-3 font-mono text-sm text-[#eaecef] tabular-nums transition-colors focus:border-[#f0b90b] focus:outline-none disabled:opacity-60"
            />
          </div>

          {/* IS / OOS Split */}
          <div className="flex flex-col gap-1">
            <label
              htmlFor="cfg-split-mode"
              className="text-xs font-medium text-[#848e9c]"
            >
              IS / OOS Split
            </label>
            <select
              id="cfg-split-mode"
              value={config.splitMode ?? 'off'}
              disabled={disabled}
              onChange={(e) => update('splitMode', e.target.value as SplitMode)}
              className="h-10 w-full rounded-md border border-[#2b3139] bg-[#0b0e11] px-2.5 font-mono text-sm font-medium text-[#eaecef] transition-colors focus:border-[#f0b90b] focus:outline-none disabled:opacity-60"
            >
              {SPLIT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
    </section>
  );
};
