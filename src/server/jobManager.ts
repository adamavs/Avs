import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import {
  buildKlinesCacheKey,
  fetchBinanceKlines,
  fetchExchangeSymbolRules,
  fetchHigherTimeframeKlines,
  fetchPortfolioMarketData,
  MAX_PORTFOLIO_SYMBOLS,
  parsePortfolioSymbols,
  parseUtcDateRange,
  validateSymbolFormat,
} from '../binanceApi';
import {
  compileStrategyFunction,
  runBacktestSync,
  TIMEFRAME_MS,
  type RunBacktestParams,
} from '../backtestEngine';
import {
  buildUnifiedTimeline,
  runPortfolioBacktestSync,
  sliceInSamplePortfolioAssets,
  type RunPortfolioBacktestParams,
} from '../portfolioEngine';
import {
  extractReferencedTimeframes,
  hashStrategySource,
  isNativeOnCandleJs,
} from '../transpiler';
import type {
  AnyBacktestResult,
  BacktestConfig,
  BacktestMetrics,
  BacktestResult,
  Candle,
  PortfolioBacktestResult,
  PortfolioSymbolChartData,
  ServerHealthResponse,
  ServerJobConfigPreview,
  ServerJobDetail,
  ServerJobSummary,
  ServerJobSummaryMetrics,
  SplitMode,
  SplitViewMode,
  Timeframe,
  TranspileResult,
} from '../types';
import {
  classifyValidationStatus,
  computeSplitIndex,
  sliceInSampleMtfCandles,
  SPLIT_RATIO_MAP,
} from '../utils/splitValidation';
import { createDiskKlineCache } from './klineDiskCache';

const JOB_ID_REGEX = /^[a-zA-Z0-9_-]{8,64}$/;
const VALID_TIMEFRAMES = new Set<Timeframe>(['1m', '5m', '15m', '30m', '1h', '4h', '1d']);
const VALID_SPLIT_MODES = new Set<SplitMode>(['off', '70/30', '80/20', '60/40']);
const MAX_CODE_CHARS = 100_000;
const SIM_TIMEOUT_MS = 120_000;
const MAX_STORED_JOBS = 100;

export type ServerTranspilerFn = (
  code: string,
  signal?: AbortSignal
) => Promise<{
  compiledCode: string;
  detectedLanguage: string;
  requiredTimeframes: Timeframe[];
  summary: string;
}>;

export interface JobManagerOptions {
  dataDir: string;
  transpileStrategy?: ServerTranspilerFn;
  maxConcurrentJobs?: number;
  simTimeoutMs?: number;
}

interface StoredJobPayload {
  job: ServerJobSummary;
  config: BacktestConfig;
  code: string;
  compiledInfo: TranspileResult | null;
  result: AnyBacktestResult | null;
}

interface StoredSymbolChartSlices {
  full: Candle[];
  inSample?: Candle[];
  outOfSample?: Candle[];
}

interface ActiveExecution {
  controller: AbortController;
  workers: Set<Worker>;
  cancelled: boolean;
}

function assertValidJobId(jobId: string): string {
  if (typeof jobId !== 'string' || !JOB_ID_REGEX.test(jobId)) {
    throw new Error('Invalid job ID format.');
  }
  return jobId;
}

function resolveConfinedPath(baseDir: string, ...segments: string[]): string {
  const absBase = path.resolve(baseDir);
  const resolved = path.resolve(absBase, ...segments);
  if (resolved !== absBase && !resolved.startsWith(absBase + path.sep)) {
    throw new Error('Resolved path escapes base directory.');
  }
  return resolved;
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function toSummaryMetrics(m: BacktestMetrics): ServerJobSummaryMetrics {
  return {
    netProfitUsd: m.netProfitUsd,
    netProfitPct: m.netProfitPct,
    winRatePct: m.winRatePct,
    maxDrawdownPct: m.maxDrawdownPct,
    profitFactor: m.profitFactor,
    totalTrades: m.totalTrades,
    finalEquity: m.finalEquity,
  };
}

function stripPortfolioCandles(res: PortfolioBacktestResult): PortfolioBacktestResult {
  const compactCharts: Record<string, PortfolioSymbolChartData> = {};
  for (const [sym, chart] of Object.entries(res.symbolCharts)) {
    compactCharts[sym] = {
      symbol: chart.symbol,
      candles: [],
      markers: chart.markers,
      exchangeRules: chart.exchangeRules,
    };
  }
  const compact: PortfolioBacktestResult = {
    ...res,
    symbolCharts: compactCharts,
    symbolChartsLazy: true,
  };
  if (res.split) {
    compact.split = {
      ...res.split,
      inSample: stripPortfolioCandles(res.split.inSample),
      outOfSample: stripPortfolioCandles(res.split.outOfSample),
    };
  }
  return compact;
}

function buildConfigPreview(
  config: BacktestConfig,
  portfolioSymbols: string[]
): ServerJobConfigPreview {
  const isPortfolio = (config.mode ?? 'single') === 'portfolio';
  if (isPortfolio) {
    const previewList =
      portfolioSymbols.length <= 4
        ? portfolioSymbols.join(', ')
        : `${portfolioSymbols.slice(0, 3).join(', ')} +${portfolioSymbols.length - 3}`;
    return {
      mode: 'portfolio',
      symbolsCount: portfolioSymbols.length,
      symbolsPreview: previewList,
      timeframe: config.timeframe,
      startDate: config.startDate,
      endDate: config.endDate,
      initialCapital: config.initialCapital,
      splitMode: config.splitMode ?? 'off',
      allocationMode: config.allocationMode ?? 'shared_pool',
      entryPriority: config.entryPriority ?? 'trend_efficiency',
    };
  }
  return {
    mode: 'single',
    symbol: config.symbol,
    timeframe: config.timeframe,
    startDate: config.startDate,
    endDate: config.endDate,
    initialCapital: config.initialCapital,
    splitMode: config.splitMode ?? 'off',
  };
}

function validateAndNormalizeInput(
  rawConfig: unknown,
  rawCode: unknown
): {
  config: BacktestConfig;
  code: string;
  portfolioSymbols: string[];
  startMs: number;
  endMs: number;
} {
  if (!rawConfig || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) {
    throw new Error('Backtest configuration object is required.');
  }
  if (typeof rawCode !== 'string' || rawCode.trim().length === 0) {
    throw new Error('Strategy code is required and must be a non-empty string.');
  }
  if (rawCode.length > MAX_CODE_CHARS) {
    throw new Error(
      `Strategy code exceeds the maximum limit of ${MAX_CODE_CHARS.toLocaleString()} characters.`
    );
  }

  const c = rawConfig as Partial<BacktestConfig>;
  const mode = c.mode === 'portfolio' ? 'portfolio' : 'single';
  const timeframe = c.timeframe as Timeframe;
  if (!VALID_TIMEFRAMES.has(timeframe)) {
    throw new Error(`Invalid timeframe "${String(c.timeframe)}".`);
  }

  const splitMode: SplitMode =
    typeof c.splitMode === 'string' && VALID_SPLIT_MODES.has(c.splitMode as SplitMode)
      ? (c.splitMode as SplitMode)
      : 'off';

  const startDate = typeof c.startDate === 'string' ? c.startDate : '';
  const endDate = typeof c.endDate === 'string' ? c.endDate : '';
  const { startMs, endMs } = parseUtcDateRange(startDate, endDate);

  const initialCapital = Number(c.initialCapital);
  const feePct = Number(c.feePct);
  const slippagePct = Number(c.slippagePct);

  if (!Number.isFinite(initialCapital) || initialCapital <= 0) {
    throw new Error('Initial Capital must be greater than 0 USDT.');
  }
  if (!Number.isFinite(feePct) || feePct < 0 || feePct >= 50) {
    throw new Error('Spot Fee % must be between 0 and 50.');
  }
  if (!Number.isFinite(slippagePct) || slippagePct < 0 || slippagePct >= 50) {
    throw new Error('Slippage % must be between 0 and 50.');
  }

  let cleanSymbol = 'BTCUSDT';
  let portfolioSymbols: string[] = [];
  const allocationMode = c.allocationMode === 'equal_weight' ? 'equal_weight' : 'shared_pool';
  const entryPriority =
    c.entryPriority === 'risk_adjusted' || c.entryPriority === 'relative_volume'
      ? c.entryPriority
      : 'trend_efficiency';
  let maxOpenPositions = Math.floor(Number(c.maxOpenPositions ?? 5));
  let maxAllocationPct = Number(c.maxAllocationPct ?? 25);

  if (mode === 'portfolio') {
    portfolioSymbols = parsePortfolioSymbols(
      typeof c.portfolioSymbols === 'string' ? c.portfolioSymbols : ''
    );
    if (allocationMode === 'shared_pool') {
      if (!Number.isInteger(maxOpenPositions) || maxOpenPositions < 1 || maxOpenPositions > MAX_PORTFOLIO_SYMBOLS) {
        throw new Error(
          `Max Open Positions must be a whole number between 1 and ${MAX_PORTFOLIO_SYMBOLS}.`
        );
      }
      if (!Number.isFinite(maxAllocationPct) || maxAllocationPct < 5 || maxAllocationPct > 100) {
        throw new Error('Max Allocation / Asset (%) must be between 5% and 100%.');
      }
    } else {
      maxOpenPositions = Math.max(1, Math.min(MAX_PORTFOLIO_SYMBOLS, maxOpenPositions || 5));
      maxAllocationPct = Math.max(5, Math.min(100, Number.isFinite(maxAllocationPct) ? maxAllocationPct : 25));
    }
    cleanSymbol = portfolioSymbols[0];
  } else {
    cleanSymbol = validateSymbolFormat(typeof c.symbol === 'string' ? c.symbol : '');
  }

  const normalizedConfig: BacktestConfig = {
    symbol: cleanSymbol,
    timeframe,
    startDate,
    endDate,
    initialCapital,
    feePct,
    slippagePct,
    splitMode,
    mode,
    portfolioSymbols:
      mode === 'portfolio'
        ? portfolioSymbols.join(', ')
        : typeof c.portfolioSymbols === 'string'
          ? c.portfolioSymbols
          : 'BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT',
    allocationMode,
    entryPriority,
    maxOpenPositions,
    maxAllocationPct,
  };

  return {
    config: normalizedConfig,
    code: rawCode,
    portfolioSymbols,
    startMs,
    endMs,
  };
}

export class ServerJobManager {
  private readonly jobsDir: string;
  private readonly indexPath: string;
  private readonly klineCache;
  private readonly transpileStrategy?: ServerTranspilerFn;
  private readonly maxConcurrentJobs: number;
  private readonly simTimeoutMs: number;

  private jobsIndex: ServerJobSummary[] = [];
  private readonly queue: string[] = [];
  private readonly active = new Map<string, ActiveExecution>();
  private readonly transpileCache = new Map<string, TranspileResult>();
  private readonly idleWaiters: Array<() => void> = [];

  constructor(options: JobManagerOptions) {
    const absData = path.resolve(options.dataDir);
    this.jobsDir = path.join(absData, 'jobs');
    this.indexPath = path.join(this.jobsDir, 'index.json');
    this.klineCache = createDiskKlineCache(path.join(absData, 'kline-cache'));
    this.transpileStrategy = options.transpileStrategy;
    this.maxConcurrentJobs = Math.max(1, options.maxConcurrentJobs ?? 2);
    this.simTimeoutMs = options.simTimeoutMs ?? SIM_TIMEOUT_MS;

    fs.mkdirSync(this.jobsDir, { recursive: true });
    this.loadAndReconcileIndex();
  }

  private loadAndReconcileIndex(): void {
    if (!fs.existsSync(this.indexPath)) {
      this.jobsIndex = [];
      return;
    }

    try {
      const raw = fs.readFileSync(this.indexPath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        this.jobsIndex = [];
        return;
      }

      let dirty = false;
      const now = Date.now();
      this.jobsIndex = parsed
        .filter((item): item is ServerJobSummary => Boolean(item && typeof item === 'object' && typeof (item as ServerJobSummary).id === 'string'))
        .map((job) => {
          if (job.status === 'queued' || job.status === 'running') {
            dirty = true;
            const reconciled: ServerJobSummary = {
              ...job,
              status: 'failed',
              progressText: 'Interrupted by server restart',
              error: 'Server restarted while this backtest job was in progress. Please re-run the job.',
              finishedAt: now,
            };
            this.patchStoredJobSummary(reconciled);
            return reconciled;
          }
          return job;
        })
        .sort((a, b) => b.createdAt - a.createdAt);

      if (dirty) {
        this.persistIndex();
      }
    } catch {
      this.jobsIndex = [];
    }
  }

  private persistIndex(): void {
    try {
      const trimmed = this.jobsIndex.slice(0, MAX_STORED_JOBS);
      writeJsonAtomic(this.indexPath, trimmed);
    } catch {
      // Non-fatal; in-memory state remains accurate
    }
  }

  private getJobFilePath(jobId: string): string {
    assertValidJobId(jobId);
    return resolveConfinedPath(this.jobsDir, `${jobId}.json`);
  }

  private getJobChartsDir(jobId: string): string {
    assertValidJobId(jobId);
    return resolveConfinedPath(this.jobsDir, `${jobId}_charts`);
  }

  private readJobPayload(jobId: string): StoredJobPayload | null {
    try {
      const filePath = this.getJobFilePath(jobId);
      if (!fs.existsSync(filePath)) return null;
      const raw = fs.readFileSync(filePath, 'utf8');
      return JSON.parse(raw) as StoredJobPayload;
    } catch {
      return null;
    }
  }

  private writeJobPayload(payload: StoredJobPayload): void {
    const filePath = this.getJobFilePath(payload.job.id);
    writeJsonAtomic(filePath, payload);
  }

  private patchStoredJobSummary(summary: ServerJobSummary): void {
    const existing = this.readJobPayload(summary.id);
    if (!existing) return;
    existing.job = summary;
    try {
      this.writeJobPayload(existing);
    } catch {
      // ignore
    }
  }

  private updateJobSummary(
    jobId: string,
    patch: Partial<ServerJobSummary>,
    persistToDisk = false
  ): ServerJobSummary | null {
    const idx = this.jobsIndex.findIndex((j) => j.id === jobId);
    if (idx === -1) return null;
    const updated: ServerJobSummary = {
      ...this.jobsIndex[idx],
      ...patch,
    };
    this.jobsIndex[idx] = updated;
    if (persistToDisk) {
      this.persistIndex();
      this.patchStoredJobSummary(updated);
    }
    return updated;
  }

  private checkIdle(): void {
    if (this.active.size === 0 && this.queue.length === 0) {
      while (this.idleWaiters.length > 0) {
        const resolve = this.idleWaiters.shift();
        resolve?.();
      }
    }
  }

  public waitForIdle(): Promise<void> {
    if (this.active.size === 0 && this.queue.length === 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.idleWaiters.push(resolve);
    });
  }

  public getHealth(): ServerHealthResponse {
    const activeJobs = this.jobsIndex.filter(
      (j) => j.status === 'queued' || j.status === 'running'
    ).length;
    return {
      ok: true,
      status: 'ok',
      mode: 'server',
      activeJobs,
      totalJobs: this.jobsIndex.length,
    };
  }

  public listJobs(limit = 20): ServerJobSummary[] {
    const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
    return this.jobsIndex.slice(0, safeLimit).map((j) => ({ ...j }));
  }

  public getJob(jobId: string): ServerJobDetail | null {
    assertValidJobId(jobId);
    const liveSummary = this.jobsIndex.find((j) => j.id === jobId);
    const stored = this.readJobPayload(jobId);
    if (!liveSummary && !stored) return null;

    const summary = liveSummary ? { ...liveSummary } : { ...stored!.job };
    return {
      ...summary,
      config: stored?.config,
      code: stored?.code,
      compiledInfo: stored?.compiledInfo ?? null,
      result: summary.status === 'completed' ? (stored?.result ?? null) : null,
    };
  }

  public getJobSymbolChart(
    jobId: string,
    rawSymbol: string,
    view: SplitViewMode = 'full'
  ): PortfolioSymbolChartData | null {
    assertValidJobId(jobId);
    const symbol = validateSymbolFormat(rawSymbol);
    const stored = this.readJobPayload(jobId);
    if (!stored || !stored.result || !('kind' in stored.result) || stored.result.kind !== 'portfolio') {
      return null;
    }

    const portfolioResult = stored.result;
    const segmentResult =
      view === 'inSample' && portfolioResult.split
        ? portfolioResult.split.inSample
        : view === 'outOfSample' && portfolioResult.split
          ? portfolioResult.split.outOfSample
          : portfolioResult;

    const metaChart = segmentResult.symbolCharts[symbol];
    if (!metaChart) return null;

    // Load per-symbol candles from disk lazily
    const chartsDir = this.getJobChartsDir(jobId);
    const symbolFile = resolveConfinedPath(chartsDir, `${symbol}.json`);
    if (!fs.existsSync(symbolFile)) {
      return metaChart;
    }

    try {
      const raw = fs.readFileSync(symbolFile, 'utf8');
      const slices = JSON.parse(raw) as StoredSymbolChartSlices;
      const candles =
        view === 'inSample'
          ? (slices.inSample ?? [])
          : view === 'outOfSample'
            ? (slices.outOfSample ?? [])
            : (slices.full ?? []);
      return {
        symbol: metaChart.symbol,
        candles,
        markers: metaChart.markers,
        exchangeRules: metaChart.exchangeRules,
      };
    } catch {
      return metaChart;
    }
  }

  public createJob(rawConfig: unknown, rawCode: unknown): { jobId: string; status: 'queued' } {
    const validated = validateAndNormalizeInput(rawConfig, rawCode);
    const jobId = `job_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const now = Date.now();

    const summary: ServerJobSummary = {
      id: jobId,
      status: 'queued',
      progressText: 'Queued on server...',
      progressPct: 0,
      createdAt: now,
      startedAt: null,
      finishedAt: null,
      error: null,
      summaryMetrics: null,
      configPreview: buildConfigPreview(validated.config, validated.portfolioSymbols),
    };

    const payload: StoredJobPayload = {
      job: summary,
      config: validated.config,
      code: validated.code,
      compiledInfo: null,
      result: null,
    };

    this.jobsIndex.unshift(summary);
    this.writeJobPayload(payload);
    this.persistIndex();

    this.queue.push(jobId);
    this.pumpQueue();

    return { jobId, status: 'queued' };
  }

  public cancelJob(jobId: string): { jobId: string; status: ServerJobSummary['status'] } | null {
    assertValidJobId(jobId);
    const existing = this.jobsIndex.find((j) => j.id === jobId);
    if (!existing) return null;

    if (existing.status === 'completed' || existing.status === 'failed' || existing.status === 'cancelled') {
      return { jobId, status: existing.status };
    }

    const qIdx = this.queue.indexOf(jobId);
    if (qIdx !== -1) {
      this.queue.splice(qIdx, 1);
    }

    const exec = this.active.get(jobId);
    if (exec) {
      exec.cancelled = true;
      exec.controller.abort();
      for (const w of exec.workers) {
        void w.terminate().catch(() => {});
      }
      exec.workers.clear();
    }

    const updated = this.updateJobSummary(
      jobId,
      {
        status: 'cancelled',
        progressText: 'Cancelled by user',
        error: null,
        finishedAt: Date.now(),
      },
      true
    );

    this.checkIdle();
    return { jobId, status: updated?.status ?? 'cancelled' };
  }

  public deleteJob(jobId: string): boolean {
    assertValidJobId(jobId);
    const idx = this.jobsIndex.findIndex((j) => j.id === jobId);
    const filePath = this.getJobFilePath(jobId);
    const chartsDir = this.getJobChartsDir(jobId);

    if (idx === -1 && !fs.existsSync(filePath)) {
      return false;
    }

    // Cancel if currently queued or active
    this.cancelJob(jobId);

    if (idx !== -1) {
      this.jobsIndex.splice(idx, 1);
      this.persistIndex();
    }

    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // ignore
    }
    try {
      if (fs.existsSync(chartsDir)) fs.rmSync(chartsDir, { recursive: true, force: true });
    } catch {
      // ignore
    }

    return true;
  }

  private pumpQueue(): void {
    while (this.active.size < this.maxConcurrentJobs && this.queue.length > 0) {
      const nextJobId = this.queue.shift();
      if (!nextJobId) break;
      const summary = this.jobsIndex.find((j) => j.id === nextJobId);
      if (!summary || summary.status !== 'queued') continue;
      void this.executeJob(nextJobId);
    }
  }

  private async resolveStrategyOnServer(
    sourceCode: string,
    signal: AbortSignal
  ): Promise<TranspileResult> {
    const trimmed = sourceCode.trim();
    if (isNativeOnCandleJs(trimmed)) {
      return {
        compiledCode: trimmed,
        detectedLanguage: 'Native JS',
        requiredTimeframes: extractReferencedTimeframes(trimmed),
        summary: 'Executed directly as native onCandle(ctx) JavaScript.',
        fromCache: false,
        isNativeJs: true,
      };
    }

    const hash = hashStrategySource(trimmed);
    const cached = this.transpileCache.get(hash);
    if (cached) {
      return { ...cached, fromCache: true };
    }

    if (!this.transpileStrategy) {
      throw new Error(
        'Non-JavaScript strategy transpilation requires GEMINI_API_KEY on the server, or paste native JavaScript defining function onCandle(ctx).'
      );
    }

    const transpiled = await this.transpileStrategy(trimmed, signal);
    // Validate compiled JS syntax safely before running simulation
    compileStrategyFunction(transpiled.compiledCode);

    const tfSet = new Set<Timeframe>(extractReferencedTimeframes(transpiled.compiledCode));
    for (const tf of transpiled.requiredTimeframes) {
      if (VALID_TIMEFRAMES.has(tf)) tfSet.add(tf);
    }

    const resolved: TranspileResult = {
      compiledCode: transpiled.compiledCode,
      detectedLanguage: transpiled.detectedLanguage,
      requiredTimeframes: Array.from(tfSet),
      summary: transpiled.summary,
      fromCache: false,
      isNativeJs: false,
    };
    this.transpileCache.set(hash, resolved);
    return resolved;
  }

  private runIsolatedSimulation<T>(
    task:
      | { kind: 'single'; params: RunBacktestParams }
      | { kind: 'portfolio'; params: RunPortfolioBacktestParams },
    exec: ActiveExecution
  ): Promise<T> {
    if (exec.cancelled || exec.controller.signal.aborted) {
      return Promise.reject(new Error('Backtest job cancelled.'));
    }

    return new Promise<T>((resolve, reject) => {
      let worker: Worker | null = null;
      let settled = false;

      const finish = (err: Error | null, value?: T) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (worker) {
          exec.workers.delete(worker);
        }
        if (err) reject(err);
        else resolve(value as T);
      };

      const timer = setTimeout(() => {
        if (worker) {
          void worker.terminate().catch(() => {});
        }
        finish(
          new Error(
            `Strategy execution timed out after ${Math.round(this.simTimeoutMs / 1000)}s (possible infinite loop).`
          )
        );
      }, this.simTimeoutMs);

      try {
        worker = new Worker(new URL('./simWorker.ts', import.meta.url), {
          workerData: task,
        });
        exec.workers.add(worker);

        worker.on('message', (msg: { ok: boolean; result?: T; error?: string }) => {
          if (msg.ok) {
            finish(null, msg.result);
          } else {
            finish(new Error(msg.error || 'Strategy execution failed.'));
          }
        });

        worker.on('error', (err: Error) => {
          finish(err);
        });

        worker.on('exit', (code) => {
          if (!settled) {
            if (exec.cancelled || exec.controller.signal.aborted) {
              finish(new Error('Backtest job cancelled.'));
            } else {
              finish(new Error(`Simulation worker exited unexpectedly (code ${code}).`));
            }
          }
        });
      } catch {
        // Clean synchronous fallback inside setImmediate if Worker loader isn't available
        setImmediate(() => {
          if (exec.cancelled || exec.controller.signal.aborted) {
            finish(new Error('Backtest job cancelled.'));
            return;
          }
          try {
            const res =
              task.kind === 'portfolio'
                ? (runPortfolioBacktestSync(task.params) as unknown as T)
                : (runBacktestSync(task.params) as unknown as T);
            finish(null, res);
          } catch (err: unknown) {
            finish(err instanceof Error ? err : new Error(String(err)));
          }
        });
      }
    });
  }

  private persistPortfolioCharts(jobId: string, fullResult: PortfolioBacktestResult): void {
    const chartsDir = this.getJobChartsDir(jobId);
    fs.mkdirSync(chartsDir, { recursive: true });

    for (const sym of fullResult.symbols) {
      const fullCandles = fullResult.symbolCharts[sym]?.candles ?? [];
      const slices: StoredSymbolChartSlices = {
        full: fullCandles,
      };
      if (fullResult.split) {
        slices.inSample = fullResult.split.inSample.symbolCharts[sym]?.candles ?? [];
        slices.outOfSample = fullResult.split.outOfSample.symbolCharts[sym]?.candles ?? [];
      }
      const symFile = resolveConfinedPath(chartsDir, `${sym}.json`);
      writeJsonAtomic(symFile, slices);
    }
  }

  private async executeJob(jobId: string): Promise<void> {
    const stored = this.readJobPayload(jobId);
    if (!stored) {
      this.pumpQueue();
      this.checkIdle();
      return;
    }

    const controller = new AbortController();
    const exec: ActiveExecution = {
      controller,
      workers: new Set(),
      cancelled: false,
    };
    this.active.set(jobId, exec);

    const setProgress = (progressText: string, progressPct: number, persist = false) => {
      if (exec.cancelled) return;
      this.updateJobSummary(
        jobId,
        {
          progressText,
          progressPct: Math.max(0, Math.min(100, Math.round(progressPct))),
        },
        persist
      );
    };

    try {
      this.updateJobSummary(
        jobId,
        {
          status: 'running',
          startedAt: Date.now(),
          progressText: 'Resolving strategy code...',
          progressPct: 2,
        },
        true
      );

      const { config, code } = stored;
      const { startMs, endMs } = parseUtcDateRange(config.startDate, config.endDate);

      const resolved = await this.resolveStrategyOnServer(code, controller.signal);
      if (exec.cancelled || controller.signal.aborted) {
        throw new Error('Backtest job cancelled.');
      }

      const requiredMtf = resolved.requiredTimeframes.filter(
        (tf) => tf !== config.timeframe && TIMEFRAME_MS[tf] >= TIMEFRAME_MS[config.timeframe]
      );

      const isPortfolio = (config.mode ?? 'single') === 'portfolio';
      const splitMode = config.splitMode ?? 'off';

      let finalResult: AnyBacktestResult;

      if (isPortfolio) {
        const portfolioSymbols = parsePortfolioSymbols(config.portfolioSymbols ?? '');
        setProgress(`Fetching 1/${portfolioSymbols.length}: ${portfolioSymbols[0]}...`, 5);

        const assets = await fetchPortfolioMarketData({
          symbols: portfolioSymbols,
          timeframe: config.timeframe,
          requiredMtf,
          startDate: config.startDate,
          endDate: config.endDate,
          startMs,
          endMs,
          signal: controller.signal,
          concurrency: 3,
          externalCache: this.klineCache,
          onProgress: (info) => {
            const pct = 5 + Math.round((info.completed / Math.max(1, info.total)) * 75);
            const label = info.fromCache
              ? `Loading cached ${Math.min(info.completed + 1, info.total)}/${info.total}: ${info.currentSymbol}...`
              : `Fetching ${Math.min(info.completed + 1, info.total)}/${info.total}: ${info.currentSymbol}...`;
            setProgress(info.completed >= info.total ? `Fetched ${info.total}/${info.total} symbols` : label, pct);
          },
        });

        if (exec.cancelled || controller.signal.aborted) {
          throw new Error('Backtest job cancelled.');
        }

        let portfolioResult: PortfolioBacktestResult;

        if (splitMode === 'off') {
          setProgress(
            `Simulating ${portfolioSymbols.length}-asset portfolio (${
              config.allocationMode === 'equal_weight' ? 'Equal-Weight Isolated' : 'Shared Pool'
            })...`,
            85
          );
          portfolioResult = await this.runIsolatedSimulation<PortfolioBacktestResult>(
            {
              kind: 'portfolio',
              params: {
                config,
                assets,
                compiledCode: resolved.compiledCode,
              },
            },
            exec
          );
        } else {
          const fullTimeline = buildUnifiedTimeline(assets);
          const splitIndex = computeSplitIndex(fullTimeline.length, splitMode);
          const splitTimestamp = fullTimeline[splitIndex];
          const isAssets = sliceInSamplePortfolioAssets(assets, splitTimestamp);

          setProgress(
            `Simulating Portfolio Full / IS (${splitIndex.toLocaleString()} bars) / OOS (${(
              fullTimeline.length - splitIndex
            ).toLocaleString()} bars)...`,
            84
          );

          const fullRes = await this.runIsolatedSimulation<PortfolioBacktestResult>(
            {
              kind: 'portfolio',
              params: { config, assets, compiledCode: resolved.compiledCode },
            },
            exec
          );
          setProgress('Simulating In-Sample portfolio segment...', 90);
          const isRes = await this.runIsolatedSimulation<PortfolioBacktestResult>(
            {
              kind: 'portfolio',
              params: { config, assets: isAssets, compiledCode: resolved.compiledCode },
            },
            exec
          );
          setProgress('Simulating Out-of-Sample portfolio segment...', 94);
          const oosRes = await this.runIsolatedSimulation<PortfolioBacktestResult>(
            {
              kind: 'portfolio',
              params: {
                config,
                assets,
                compiledCode: resolved.compiledCode,
                tradeStartTimestamp: splitTimestamp,
              },
            },
            exec
          );

          portfolioResult = {
            ...fullRes,
            split: {
              splitMode,
              isRatio: SPLIT_RATIO_MAP[splitMode],
              splitIndex,
              splitTime: Math.floor(splitTimestamp / 1000),
              inSample: isRes,
              outOfSample: oosRes,
              validationStatus: classifyValidationStatus(isRes.metrics, oosRes.metrics),
            },
          };
        }

        if (exec.cancelled || controller.signal.aborted) {
          throw new Error('Backtest job cancelled.');
        }

        setProgress('Saving mobile-friendly results & chart cache...', 97);
        this.persistPortfolioCharts(jobId, portfolioResult);
        finalResult = stripPortfolioCandles(portfolioResult);
      } else {
        const cleanSymbol = validateSymbolFormat(config.symbol);
        setProgress(`Validating ${cleanSymbol} on Binance Spot...`, 5);
        const exchangeRules = await fetchExchangeSymbolRules(cleanSymbol, controller.signal);

        setProgress(`Fetching ${cleanSymbol} ${config.timeframe} klines...`, 12);
        const baseCandles = await fetchBinanceKlines({
          symbol: cleanSymbol,
          timeframe: config.timeframe,
          startMs,
          endMs,
          signal: controller.signal,
          cacheKey: buildKlinesCacheKey(
            cleanSymbol,
            config.timeframe,
            config.startDate,
            config.endDate,
            false
          ),
          externalCache: this.klineCache,
          onProgress: (p) => {
            const ratio = Math.min(1, p.loaded / Math.max(1, p.estimatedTotal));
            setProgress(
              `Fetching ${cleanSymbol} ${p.timeframe} (${p.loaded.toLocaleString()} candles)...`,
              12 + ratio * 55
            );
          },
        });

        const mtfCandles: Partial<Record<Timeframe, Candle[]>> = {};
        for (let idx = 0; idx < requiredMtf.length; idx++) {
          const htf = requiredMtf[idx];
          setProgress(`Fetching higher-timeframe ${cleanSymbol} ${htf} klines...`, 68 + idx * 5);
          mtfCandles[htf] = await fetchHigherTimeframeKlines(
            cleanSymbol,
            htf,
            startMs,
            endMs,
            controller.signal,
            undefined,
            buildKlinesCacheKey(cleanSymbol, htf, config.startDate, config.endDate, true),
            false,
            this.klineCache
          );
        }

        if (exec.cancelled || controller.signal.aborted) {
          throw new Error('Backtest job cancelled.');
        }

        let simResult: BacktestResult;
        if (splitMode === 'off') {
          setProgress(`Simulating ${baseCandles.length.toLocaleString()} candles...`, 85);
          simResult = await this.runIsolatedSimulation<BacktestResult>(
            {
              kind: 'single',
              params: {
                config,
                candles: baseCandles,
                compiledCode: resolved.compiledCode,
                exchangeRules,
                mtfCandles,
              },
            },
            exec
          );
        } else {
          const splitIndex = computeSplitIndex(baseCandles.length, splitMode);
          const isCandles = baseCandles.slice(0, splitIndex);
          const isCutoffCloseTime = isCandles[isCandles.length - 1].closeTime;
          const isMtfCandles = sliceInSampleMtfCandles(mtfCandles, isCutoffCloseTime);

          setProgress(`Simulating Full / IS / OOS (${baseCandles.length.toLocaleString()} candles)...`, 84);
          const fullResult = await this.runIsolatedSimulation<BacktestResult>(
            {
              kind: 'single',
              params: {
                config,
                candles: baseCandles,
                compiledCode: resolved.compiledCode,
                exchangeRules,
                mtfCandles,
                tradeStartIndex: 0,
              },
            },
            exec
          );
          const inSampleResult = await this.runIsolatedSimulation<BacktestResult>(
            {
              kind: 'single',
              params: {
                config,
                candles: isCandles,
                compiledCode: resolved.compiledCode,
                exchangeRules,
                mtfCandles: isMtfCandles,
                tradeStartIndex: 0,
              },
            },
            exec
          );
          const outOfSampleResult = await this.runIsolatedSimulation<BacktestResult>(
            {
              kind: 'single',
              params: {
                config,
                candles: baseCandles,
                compiledCode: resolved.compiledCode,
                exchangeRules,
                mtfCandles,
                tradeStartIndex: splitIndex,
              },
            },
            exec
          );

          simResult = {
            ...fullResult,
            split: {
              splitMode,
              isRatio: SPLIT_RATIO_MAP[splitMode],
              splitIndex,
              splitTime: baseCandles[splitIndex].time,
              inSample: inSampleResult,
              outOfSample: outOfSampleResult,
              validationStatus: classifyValidationStatus(
                inSampleResult.metrics,
                outOfSampleResult.metrics
              ),
            },
          };
        }

        finalResult = simResult;
      }

      if (exec.cancelled || controller.signal.aborted) {
        return;
      }

      const completedSummary = this.updateJobSummary(
        jobId,
        {
          status: 'completed',
          progressText: 'Completed',
          progressPct: 100,
          finishedAt: Date.now(),
          error: null,
          summaryMetrics: toSummaryMetrics(finalResult.metrics),
        },
        false
      );

      if (completedSummary) {
        this.writeJobPayload({
          job: completedSummary,
          config,
          code,
          compiledInfo: resolved,
          result: finalResult,
        });
        this.persistIndex();
      }
    } catch (err: unknown) {
      if (exec.cancelled || controller.signal.aborted) {
        this.updateJobSummary(
          jobId,
          {
            status: 'cancelled',
            progressText: 'Cancelled by user',
            error: null,
            finishedAt: Date.now(),
          },
          true
        );
      } else {
        const message = err instanceof Error ? err.message : String(err);
        this.updateJobSummary(
          jobId,
          {
            status: 'failed',
            progressText: 'Failed',
            error: message,
            finishedAt: Date.now(),
          },
          true
        );
      }
    } finally {
      for (const w of exec.workers) {
        void w.terminate().catch(() => {});
      }
      exec.workers.clear();
      this.active.delete(jobId);
      this.pumpQueue();
      this.checkIdle();
    }
  }
}
