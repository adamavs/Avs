import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Code2, Copy, Check, Play, Square, AlertCircle } from 'lucide-react';
import type { FetchProgress, TranspileResult } from '../types';

interface StrategyEditorProps {
  code: string;
  onChange: (nextCode: string) => void;
  onLoadSample: () => void;
  onRun: () => void;
  onCancel: () => void;
  isRunning: boolean;
  statusText: string | null;
  progress: FetchProgress | null;
  serverProgressPct?: number | null;
  error: string | null;
  compiledInfo: TranspileResult | null;
}

export const StrategyEditor: React.FC<StrategyEditorProps> = ({
  code,
  onChange,
  onLoadSample,
  onRun,
  onCancel,
  isRunning,
  statusText,
  progress,
  serverProgressPct = null,
  error,
  compiledInfo,
}) => {
  const [showCompiled, setShowCompiled] = useState(false);
  const [copied, setCopied] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);

  const isEmpty = code.trim().length === 0;
  const lineCount = useMemo(() => Math.max(10, code.split('\n').length), [code]);

  useEffect(() => {
    const ta = textareaRef.current;
    const gutter = gutterRef.current;
    if (!ta || !gutter) return;
    const syncHeight = () => {
      gutter.style.height = `${ta.offsetHeight}px`;
    };
    syncHeight();
    const ro = new ResizeObserver(syncHeight);
    ro.observe(ta);
    return () => ro.disconnect();
  }, []);

  const handleScroll = () => {
    if (textareaRef.current && gutterRef.current) {
      gutterRef.current.scrollTop = textareaRef.current.scrollTop;
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      if (!isRunning) onRun();
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const target = e.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const updated = `${code.slice(0, start)}  ${code.slice(end)}`;
      onChange(updated);
      requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.selectionStart = start + 2;
          textareaRef.current.selectionEnd = start + 2;
        }
      });
    }
  };

  const handleCopyCompiled = async () => {
    if (!compiledInfo?.compiledCode) return;
    try {
      await navigator.clipboard.writeText(compiledInfo.compiledCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard write unavailable in non-secure context
    }
  };

  const progressPct =
    typeof serverProgressPct === 'number' && Number.isFinite(serverProgressPct)
      ? Math.max(0, Math.min(100, Math.round(serverProgressPct)))
      : progress && typeof progress.totalSymbols === 'number' && progress.totalSymbols > 0
        ? Math.min(100, Math.round(((progress.completedSymbols ?? 0) / progress.totalSymbols) * 100))
        : progress && progress.estimatedTotal > 0
          ? Math.min(100, Math.round((progress.loaded / progress.estimatedTotal) * 100))
          : null;

  return (
    <section
      aria-label="Strategy editor"
      className="border-b border-[#1e2530] bg-[#0b0e11]"
    >
      <div className="mx-auto max-w-[1440px] px-4 py-4 sm:px-6">
        {/* Toolbar */}
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <label
              htmlFor="strategy-code-input"
              className="text-sm font-semibold text-[#eaecef]"
            >
              Strategy Code
            </label>
            <span className="text-xs text-[#848e9c]">
              JS, Pine Script v4/v5, Python, MQL4/5, or custom rules
            </span>
            {compiledInfo && (
              <span className="inline-flex flex-wrap items-center gap-1.5 text-xs text-[#848e9c]">
                <span className="hidden sm:inline" aria-hidden="true">·</span>
                <span className="font-medium text-[#eaecef]">{compiledInfo.detectedLanguage}</span>
                {compiledInfo.fromCache && <span>· Cached</span>}
                {compiledInfo.requiredTimeframes.length > 0 && (
                  <span>· MTF {compiledInfo.requiredTimeframes.join(', ')}</span>
                )}
              </span>
            )}
          </div>

          <div className="flex items-center gap-3">
            {isEmpty && (
              <button
                type="button"
                onClick={onLoadSample}
                disabled={isRunning}
                className="text-xs font-medium text-[#848e9c] underline decoration-[#474d57] underline-offset-4 transition-colors hover:text-[#eaecef] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b] whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                Load Sample
              </button>
            )}

            {compiledInfo && (
              <button
                type="button"
                aria-expanded={showCompiled}
                onClick={() => setShowCompiled((prev) => !prev)}
                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#2b3139] bg-[#12161c] px-3 text-xs font-medium text-[#b7bdc6] transition-colors hover:border-[#3c4553] hover:text-[#eaecef] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b] whitespace-nowrap shrink-0"
              >
                <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
                {showCompiled ? 'Hide Compiled JS' : 'View Compiled JS'}
              </button>
            )}

            {isRunning ? (
              <button
                type="button"
                onClick={onCancel}
                className="inline-flex h-10 items-center gap-2 rounded-md border border-[#f6465d]/50 bg-[#f6465d]/15 px-5 text-sm font-semibold text-[#f6465d] transition-colors hover:bg-[#f6465d]/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f6465d] whitespace-nowrap shrink-0"
              >
                <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                Cancel
              </button>
            ) : (
              <button
                type="button"
                onClick={onRun}
                className="inline-flex h-10 items-center gap-2 rounded-md bg-[#f0b90b] px-5 text-sm font-semibold text-[#0b0e11] transition-colors hover:bg-[#f8c828] active:bg-[#d9a608] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0e11] whitespace-nowrap shrink-0"
              >
                <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                Run Backtest
              </button>
            )}
          </div>
        </div>

        {/* Code Box with line numbers */}
        <div className="relative flex overflow-hidden rounded-md border border-[#2b3139] bg-[#12161c] focus-within:border-[#f0b90b]">
          <div
            ref={gutterRef}
            aria-hidden="true"
            className="hidden select-none overflow-hidden border-r border-[#1e2530] bg-[#0e1217] py-3 pr-3 pl-3 text-right font-mono text-xs leading-6 text-[#5e6673] tabular-nums sm:block"
            style={{ minWidth: '3.25rem' }}
          >
            {Array.from({ length: lineCount }, (_, idx) => (
              <div key={idx}>{idx + 1}</div>
            ))}
          </div>
          <textarea
            id="strategy-code-input"
            ref={textareaRef}
            value={code}
            disabled={isRunning}
            onChange={(e) => onChange(e.target.value)}
            onScroll={handleScroll}
            onKeyDown={handleKeyDown}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            rows={9}
            placeholder={`Paste any trading strategy here (Pine Script v4/v5, Python, MQL4/5, or native JS onCandle(ctx))...\n\nExample native JS:\nfunction onCandle(ctx) {\n  const fast = ctx.cached('ema12', s => ctx.ind.EMA(s.closes, 12));\n  const slow = ctx.cached('ema26', s => ctx.ind.EMA(s.closes, 26));\n  if (!ctx.position.isOpen && ctx.ind.Crossover(fast, slow, ctx.i)) ctx.buy({ stopLossPct: 2, takeProfitPct: 5 });\n  if (ctx.position.isOpen && ctx.ind.Crossunder(fast, slow, ctx.i)) ctx.sell();\n}`}
            className="code-editor h-[240px] min-h-[168px] max-h-[420px] w-full resize-y bg-transparent px-3.5 py-3 font-mono text-[13px] leading-6 text-[#eaecef] placeholder-[#4e5766] focus:outline-none disabled:opacity-60"
          />
        </div>

        {/* Progress Bar (during paginated fetch, transpilation, or background server job) */}
        {isRunning && statusText && (
          <div
            role="status"
            aria-live="polite"
            data-testid="backtest-progress-banner"
            className="mt-3 rounded-md border border-[#1e2530] bg-[#12161c] px-3.5 py-2.5"
          >
            <div className="flex items-center justify-between gap-2 text-xs text-[#c9d1d9]">
              <span>{statusText}</span>
              {typeof serverProgressPct === 'number' ? (
                <span className="font-mono text-[#f0b90b] tabular-nums">
                  {Math.max(0, Math.min(100, Math.round(serverProgressPct)))}%
                </span>
              ) : (
                progress && (
                  <span className="font-mono text-[#848e9c] tabular-nums">
                    {typeof progress.totalSymbols === 'number' && progress.totalSymbols > 0
                      ? `${progress.completedSymbols ?? 0}/${progress.totalSymbols} symbols${progressPct !== null ? ` (${progressPct}%)` : ''}`
                      : `${progress.loaded.toLocaleString()} candles · page ${progress.page}${progressPct !== null ? ` (${progressPct}%)` : ''}`}
                  </span>
                )
              )}
            </div>
            <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-[#1e2530]">
              <div
                className="h-full bg-[#f0b90b] transition-all duration-150"
                style={{ width: `${progressPct !== null ? Math.max(8, progressPct) : 35}%` }}
              />
            </div>
          </div>
        )}

        {/* Exact Error Banner */}
        {error && (
          <div
            role="alert"
            className="mt-3 flex items-start gap-2.5 rounded-md border border-[#f6465d]/40 bg-[#f6465d]/10 px-3.5 py-2.5 text-sm text-[#ff8a98]"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#f6465d]" aria-hidden="true" />
            <span className="leading-snug">{error}</span>
          </div>
        )}

        {/* Collapsible Compiled JS Audit View */}
        {showCompiled && compiledInfo && (
          <div className="mt-3 overflow-hidden rounded-md border border-[#2b3139] bg-[#0e1217]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1e2530] px-3.5 py-2">
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#848e9c]">
                <span className="font-medium text-[#eaecef]">Executed JavaScript</span>
                {compiledInfo.summary && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{compiledInfo.summary}</span>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={handleCopyCompiled}
                className="inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs font-medium text-[#848e9c] transition-colors hover:bg-[#1e2530] hover:text-[#eaecef] whitespace-nowrap shrink-0"
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-[#0ecb81]" aria-hidden="true" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    Copy JS
                  </>
                )}
              </button>
            </div>
            <pre className="max-h-[300px] overflow-auto p-3.5 font-mono text-xs leading-5 text-[#c9d1d9]">
              <code>{compiledInfo.compiledCode}</code>
            </pre>
          </div>
        )}
      </div>
    </section>
  );
};
