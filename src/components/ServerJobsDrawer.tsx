import React, { useEffect } from 'react';
import {
  CheckCircle2,
  Clock,
  Loader2,
  RefreshCw,
  Server,
  Square,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type { ServerJobSummary } from '../types';
import { formatPct, formatSignedPct, formatSignedUsd, formatUtcTimestamp } from '../utils/format';

interface ServerJobsDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  jobs: ServerJobSummary[];
  activeJobId: string | null;
  loadedJobId: string | null;
  loading: boolean;
  error: string | null;
  serverLabel: string;
  onRefresh: () => void;
  onSelectJob: (job: ServerJobSummary) => void;
  onCancelJob: (jobId: string) => void;
  onDeleteJob: (jobId: string) => void;
}

function formatDuration(startedAt: number | null, finishedAt: number | null): string | null {
  if (!startedAt) return null;
  const end = finishedAt ?? Date.now();
  const sec = Math.max(0, Math.round((end - startedAt) / 1000));
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${mins}m ${rem}s`;
}

export const ServerJobsDrawer: React.FC<ServerJobsDrawerProps> = ({
  isOpen,
  onClose,
  jobs,
  activeJobId,
  loadedJobId,
  loading,
  error,
  serverLabel,
  onRefresh,
  onSelectJob,
  onCancelJob,
  onDeleteJob,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Server background jobs"
      data-testid="server-jobs-drawer"
      className="fixed inset-0 z-50 flex justify-end bg-[#0b0e11]/75 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-full w-full max-w-md flex-col border-l border-[#1e2530] bg-[#12161c] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-[#1e2530] px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Server className="h-4 w-4 shrink-0 text-[#f0b90b]" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-[#eaecef]">Server Jobs</h2>
              <span className="font-mono text-xs text-[#848e9c] tabular-nums">
                ({jobs.length})
              </span>
            </div>
            <p className="mt-0.5 truncate font-mono text-[11px] text-[#6e7785]">{serverLabel}</p>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              aria-label="Refresh jobs"
              className="inline-flex h-8 w-8 items-center justify-center rounded border border-[#2b3139] bg-[#0b0e11] text-[#848e9c] transition-colors hover:border-[#474d57] hover:text-[#eaecef] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b] disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-[#f0b90b]' : ''}`}
                aria-hidden="true"
              />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close server jobs drawer"
              className="inline-flex h-8 w-8 items-center justify-center rounded border border-[#2b3139] bg-[#0b0e11] text-[#848e9c] transition-colors hover:border-[#474d57] hover:text-[#eaecef] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-3">
          {error && (
            <div
              role="alert"
              className="mb-3 rounded-md border border-[#f6465d]/40 bg-[#f6465d]/10 px-3 py-2 text-xs text-[#ff8a98]"
            >
              {error}
            </div>
          )}

          {jobs.length === 0 ? (
            <div className="rounded-md border border-[#1e2530] bg-[#0b0e11] px-4 py-10 text-center">
              <p className="text-sm font-medium text-[#c9d1d9]">No server jobs yet</p>
              <p className="mt-1.5 text-xs text-[#848e9c]">
                Switch Execution Mode to <span className="text-[#eaecef]">Server (Background)</span>{' '}
                and run a backtest. Jobs stay saved on the server even after you close the browser.
              </p>
            </div>
          ) : (
            <ul className="space-y-2.5">
              {jobs.map((job) => {
                const isRunningOrQueued = job.status === 'queued' || job.status === 'running';
                const isSelected = loadedJobId === job.id || activeJobId === job.id;
                const preview = job.configPreview;
                const title =
                  preview.mode === 'portfolio'
                    ? `Portfolio (${preview.symbolsCount ?? 0} pairs)`
                    : (preview.symbol ?? 'BTCUSDT');
                const duration = formatDuration(job.startedAt, job.finishedAt);

                return (
                  <li
                    key={job.id}
                    data-testid={`server-job-item-${job.id}`}
                    className={`rounded-md border transition-colors ${
                      isSelected
                        ? 'border-[#f0b90b]/60 bg-[#171d26]'
                        : 'border-[#1e2530] bg-[#0b0e11] hover:border-[#2b3139]'
                    }`}
                  >
                    <div className="p-3">
                      {/* Top row: status + title + actions */}
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => onSelectJob(job)}
                          className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b] rounded"
                        >
                          <div className="flex items-center gap-1.5">
                            {job.status === 'completed' && (
                              <CheckCircle2
                                className="h-3.5 w-3.5 shrink-0 text-[#0ecb81]"
                                aria-hidden="true"
                              />
                            )}
                            {job.status === 'running' && (
                              <Loader2
                                className="h-3.5 w-3.5 shrink-0 animate-spin text-[#f0b90b]"
                                aria-hidden="true"
                              />
                            )}
                            {job.status === 'queued' && (
                              <Clock
                                className="h-3.5 w-3.5 shrink-0 text-[#f0b90b]"
                                aria-hidden="true"
                              />
                            )}
                            {(job.status === 'failed' || job.status === 'cancelled') && (
                              <XCircle
                                className="h-3.5 w-3.5 shrink-0 text-[#f6465d]"
                                aria-hidden="true"
                              />
                            )}
                            <span className="truncate font-mono text-xs font-semibold text-[#eaecef]">
                              {title}
                            </span>
                            <span className="font-mono text-[11px] text-[#848e9c]">
                              · {preview.timeframe}
                            </span>
                            {preview.splitMode !== 'off' && (
                              <span className="font-mono text-[10px] text-[#f0b90b]">
                                · {preview.splitMode}
                              </span>
                            )}
                          </div>

                          <div className="mt-1 font-mono text-[11px] text-[#6e7785] tabular-nums">
                            {preview.startDate} → {preview.endDate}
                            {duration ? ` · ${duration}` : ''}
                          </div>
                          {preview.mode === 'portfolio' && preview.symbolsPreview && (
                            <div className="mt-0.5 truncate font-mono text-[10px] text-[#6e7785]">
                              {preview.symbolsPreview}
                            </div>
                          )}
                        </button>

                        <div className="flex shrink-0 items-center gap-1">
                          {isRunningOrQueued && (
                            <button
                              type="button"
                              onClick={() => onCancelJob(job.id)}
                              aria-label={`Cancel job ${job.id}`}
                              title="Cancel job"
                              className="inline-flex h-7 items-center gap-1 rounded border border-[#f6465d]/40 bg-[#f6465d]/10 px-2 text-[11px] font-medium text-[#f6465d] transition-colors hover:bg-[#f6465d]/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f6465d]"
                            >
                              <Square className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
                              Stop
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onDeleteJob(job.id)}
                            aria-label={`Delete job ${job.id}`}
                            title="Delete job"
                            className="inline-flex h-7 w-7 items-center justify-center rounded border border-[#2b3139] bg-[#12161c] text-[#848e9c] transition-colors hover:border-[#f6465d]/50 hover:text-[#f6465d] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b]"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>

                      {/* Progress bar while queued/running */}
                      {isRunningOrQueued && (
                        <div className="mt-2.5">
                          <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-[#c9d1d9] tabular-nums">
                            <span className="truncate">{job.progressText}</span>
                            <span className="shrink-0 text-[#f0b90b]">{job.progressPct}%</span>
                          </div>
                          <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-[#1e2530]">
                            <div
                              className="h-full bg-[#f0b90b] transition-all duration-200"
                              style={{ width: `${Math.max(6, job.progressPct)}%` }}
                            />
                          </div>
                        </div>
                      )}

                      {/* Summary metrics when completed */}
                      {job.status === 'completed' && job.summaryMetrics && (
                        <button
                          type="button"
                          onClick={() => onSelectJob(job)}
                          className="mt-2.5 grid w-full grid-cols-3 gap-2 rounded border border-[#1e2530] bg-[#12161c] px-2.5 py-1.5 text-left font-mono text-[11px] tabular-nums transition-colors hover:border-[#3e4756]"
                        >
                          <div>
                            <div className="text-[10px] text-[#6e7785]">Net PnL</div>
                            <div
                              className={
                                job.summaryMetrics.netProfitUsd >= 0
                                  ? 'font-medium text-[#0ecb81]'
                                  : 'font-medium text-[#f6465d]'
                              }
                            >
                              {formatSignedPct(job.summaryMetrics.netProfitPct)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[10px] text-[#6e7785]">Max DD</div>
                            <div className="text-[#f6465d]">
                              -{formatPct(job.summaryMetrics.maxDrawdownPct)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[10px] text-[#6e7785]">Trades</div>
                            <div className="text-[#eaecef]">
                              {job.summaryMetrics.totalTrades} ({formatPct(job.summaryMetrics.winRatePct)})
                            </div>
                          </div>
                          <div className="col-span-3 flex items-center justify-between border-t border-[#1e2530] pt-1 text-[10px] text-[#848e9c]">
                            <span>{formatSignedUsd(job.summaryMetrics.netProfitUsd)}</span>
                            <span className="text-[#f0b90b]">Click to load result →</span>
                          </div>
                        </button>
                      )}

                      {/* Error message when failed */}
                      {job.status === 'failed' && job.error && (
                        <p className="mt-2 line-clamp-2 font-mono text-[11px] text-[#ff8a98]">
                          {job.error}
                        </p>
                      )}

                      {job.status === 'cancelled' && (
                        <p className="mt-1.5 font-mono text-[11px] text-[#848e9c]">
                          Cancelled
                        </p>
                      )}

                      {/* Footer timestamp */}
                      <div className="mt-2 flex items-center justify-between font-mono text-[10px] text-[#5e6673] tabular-nums">
                        <span>{formatUtcTimestamp(job.createdAt)} UTC</span>
                        <span className="uppercase">{job.status}</span>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
};
