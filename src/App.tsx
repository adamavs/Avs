import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
} from './binanceApi';
import { runBacktestSandboxed, TIMEFRAME_MS } from './backtestEngine';
import {
  buildUnifiedTimeline,
  runPortfolioBacktestSandboxed,
  sliceInSamplePortfolioAssets,
} from './portfolioEngine';
import { ConfigBar } from './components/ConfigBar';
import { ResultsPanel } from './components/ResultsPanel';
import { ServerJobsDrawer } from './components/ServerJobsDrawer';
import { StrategyEditor } from './components/StrategyEditor';
import { resolveStrategyCode, SAMPLE_STRATEGY_JS } from './transpiler';
import type {
  AnyBacktestResult,
  BacktestConfig,
  BacktestResult,
  Candle,
  ExecutionMode,
  FetchProgress,
  PortfolioBacktestResult,
  PortfolioSymbolChartData,
  ServerHealthResponse,
  ServerJobSummary,
  SplitViewMode,
  Timeframe,
  TranspileResult,
} from './types';
import {
  cancelServerJob,
  checkServerHealth,
  deleteServerJob,
  fetchServerJob,
  fetchServerJobSymbolChart,
  listServerJobs,
  normalizeServerUrl,
  submitServerJob,
} from './utils/serverApi';
import {
  classifyValidationStatus,
  computeSplitIndex,
  sliceInSampleMtfCandles,
  SPLIT_RATIO_MAP,
} from './utils/splitValidation';
import {
  clearStoredState,
  createDefaultConfig,
  loadActiveJobId,
  loadExecutionMode,
  loadServerUrl,
  loadStoredCode,
  loadStoredConfig,
  saveActiveJobId,
  saveExecutionMode,
  saveServerUrl,
  saveStoredCode,
  saveStoredConfig,
} from './utils/storage';

const CODE_SAVE_DEBOUNCE_MS = 350;
const SERVER_POLL_INTERVAL_MS = 2000;

export default function App() {
  const [config, setConfig] = useState<BacktestConfig>(() => loadStoredConfig());
  const [code, setCode] = useState<string>(() => loadStoredCode());
  const [executionMode, setExecutionMode] = useState<ExecutionMode>(() => loadExecutionMode());
  const [serverUrl, setServerUrl] = useState<string>(() => loadServerUrl());
  const [activeJobId, setActiveJobId] = useState<string | null>(() => loadActiveJobId());
  const [loadedJobId, setLoadedJobId] = useState<string | null>(null);

  const [isRunning, setIsRunning] = useState(false);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [progress, setProgress] = useState<FetchProgress | null>(null);
  const [serverProgressPct, setServerProgressPct] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [compiledInfo, setCompiledInfo] = useState<TranspileResult | null>(null);
  const [result, setResult] = useState<AnyBacktestResult | null>(null);

  // Server connection health & jobs drawer state
  const [serverHealthState, setServerHealthState] = useState<'idle' | 'testing' | 'ok' | 'error'>(
    'idle'
  );
  const [serverHealthMessage, setServerHealthMessage] = useState<string | null>(null);
  const [serverHealthData, setServerHealthData] = useState<ServerHealthResponse | null>(null);
  const [isJobsDrawerOpen, setIsJobsDrawerOpen] = useState(false);
  const [serverJobs, setServerJobs] = useState<ServerJobSummary[]>([]);
  const [serverJobsLoading, setServerJobsLoading] = useState(false);
  const [serverJobsError, setServerJobsError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const lastSavedConfigRef = useRef<BacktestConfig>(config);
  const lastSavedCodeRef = useRef<string>(code);
  const pendingCodeRef = useRef<string | null>(null);
  const codeSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Persist config
  useEffect(() => {
    if (lastSavedConfigRef.current === config) return;
    lastSavedConfigRef.current = config;
    saveStoredConfig(config);
  }, [config]);

  // Persist executionMode
  useEffect(() => {
    saveExecutionMode(executionMode);
  }, [executionMode]);

  // Persist serverUrl (only persist when empty or valid http/https URL so typing isn't clobbered)
  useEffect(() => {
    const trimmed = serverUrl.trim();
    if (!trimmed) {
      saveServerUrl('');
      return;
    }
    try {
      const normalized = normalizeServerUrl(trimmed);
      saveServerUrl(normalized);
    } catch {
      // Wait until user finishes typing a valid URL
    }
  }, [serverUrl]);

  // Persist activeJobId
  useEffect(() => {
    saveActiveJobId(activeJobId);
  }, [activeJobId]);

  // Persist code (debounced)
  useEffect(() => {
    if (lastSavedCodeRef.current === code) return;
    pendingCodeRef.current = code;
    if (codeSaveTimerRef.current !== null) {
      clearTimeout(codeSaveTimerRef.current);
    }
    codeSaveTimerRef.current = setTimeout(() => {
      codeSaveTimerRef.current = null;
      pendingCodeRef.current = null;
      lastSavedCodeRef.current = code;
      saveStoredCode(code);
    }, CODE_SAVE_DEBOUNCE_MS);

    return () => {
      if (codeSaveTimerRef.current !== null) {
        clearTimeout(codeSaveTimerRef.current);
        codeSaveTimerRef.current = null;
      }
    };
  }, [code]);

  useEffect(() => {
    const flushPendingCode = () => {
      if (pendingCodeRef.current !== null) {
        saveStoredCode(pendingCodeRef.current);
        lastSavedCodeRef.current = pendingCodeRef.current;
        pendingCodeRef.current = null;
      }
    };
    window.addEventListener('beforeunload', flushPendingCode);
    window.addEventListener('pagehide', flushPendingCode);
    return () => {
      window.removeEventListener('beforeunload', flushPendingCode);
      window.removeEventListener('pagehide', flushPendingCode);
    };
  }, []);

  const refreshServerJobs = useCallback(
    async (silent = false) => {
      if (!silent) {
        setServerJobsLoading(true);
        setServerJobsError(null);
      }
      try {
        const jobs = await listServerJobs(serverUrl, 20);
        setServerJobs(jobs);
        if (!silent) setServerJobsError(null);
      } catch (err: unknown) {
        if (!silent) {
          setServerJobsError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!silent) setServerJobsLoading(false);
      }
    },
    [serverUrl]
  );

  // Lightly load recent server jobs on mount/when switching to server mode so the active badge stays current
  useEffect(() => {
    if (executionMode === 'server' || activeJobId) {
      void refreshServerJobs(true);
    }
  }, [executionMode, activeJobId, refreshServerJobs]);

  // Refresh server jobs when drawer opens, and poll while open if any job is active
  useEffect(() => {
    if (!isJobsDrawerOpen) return;
    void refreshServerJobs(false);
    const interval = setInterval(() => {
      void refreshServerJobs(true);
    }, 3000);
    return () => clearInterval(interval);
  }, [isJobsDrawerOpen, refreshServerJobs]);

  // Auto-resume & poll active background server job (runs on mount if activeJobId persisted in localStorage!)
  useEffect(() => {
    if (!activeJobId) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const controller = new AbortController();

    const pollOnce = async () => {
      try {
        const detail = await fetchServerJob(serverUrl, activeJobId, controller.signal);
        if (cancelled) return;

        if (detail.status === 'queued' || detail.status === 'running') {
          setIsRunning(true);
          setProgress(null);
          setStatusText(detail.progressText || 'Running on server...');
          setServerProgressPct(detail.progressPct);
          if (detail.compiledInfo) setCompiledInfo(detail.compiledInfo);
          setError(null);
          timer = setTimeout(() => {
            void pollOnce();
          }, SERVER_POLL_INTERVAL_MS);
          return;
        }

        if (detail.status === 'completed') {
          setIsRunning(false);
          setProgress(null);
          setStatusText(null);
          setServerProgressPct(null);
          setError(null);
          if (detail.compiledInfo) setCompiledInfo(detail.compiledInfo);
          if (detail.result) {
            setResult(detail.result);
            setLoadedJobId(detail.id);
          }
          void refreshServerJobs(true);
          return;
        }

        if (detail.status === 'failed') {
          setIsRunning(false);
          setProgress(null);
          setStatusText(null);
          setServerProgressPct(null);
          setError(detail.error || 'Server backtest job failed.');
          setActiveJobId(null);
          void refreshServerJobs(true);
          return;
        }

        // cancelled
        setIsRunning(false);
        setProgress(null);
        setStatusText(null);
        setServerProgressPct(null);
        setActiveJobId(null);
        void refreshServerJobs(true);
      } catch (err: unknown) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        // If job no longer exists on server (404), quietly clear stale localStorage activeJobId
        if (msg.includes('not found') || msg.includes('HTTP 404')) {
          setActiveJobId(null);
          setIsRunning(false);
          setStatusText(null);
          setServerProgressPct(null);
          return;
        }
        // Transient network hiccup (e.g. phone waking up): keep retrying
        setStatusText(`Reconnecting to server job (${msg})...`);
        timer = setTimeout(() => {
          void pollOnce();
        }, SERVER_POLL_INTERVAL_MS * 2);
      }
    };

    void pollOnce();

    return () => {
      cancelled = true;
      controller.abort();
      if (timer !== null) clearTimeout(timer);
    };
  }, [activeJobId, serverUrl, refreshServerJobs]);

  const handleTestServerHealth = useCallback(async () => {
    setServerHealthState('testing');
    setServerHealthMessage('Checking server connection...');
    setServerHealthData(null);
    try {
      const normalized = normalizeServerUrl(serverUrl);
      const health = await checkServerHealth(normalized);
      setServerHealthState('ok');
      setServerHealthData(health);
      setServerHealthMessage(
        `Connected to ${normalized || 'same-origin server'} (mode: ${health.mode})`
      );
      void refreshServerJobs(true);
    } catch (err: unknown) {
      setServerHealthState('error');
      setServerHealthMessage(err instanceof Error ? err.message : String(err));
    }
  }, [serverUrl, refreshServerJobs]);

  const handleResetDefaults = useCallback(() => {
    if (codeSaveTimerRef.current !== null) {
      clearTimeout(codeSaveTimerRef.current);
      codeSaveTimerRef.current = null;
    }
    pendingCodeRef.current = null;
    clearStoredState();

    const defaults = createDefaultConfig();
    lastSavedConfigRef.current = defaults;
    lastSavedCodeRef.current = '';
    setConfig(defaults);
    setCode('');
    setExecutionMode('browser');
    setServerUrl('');
    setActiveJobId(null);
    setLoadedJobId(null);
    setServerHealthState('idle');
    setServerHealthMessage(null);
    setServerHealthData(null);
    setServerProgressPct(null);
    setError(null);
    setCompiledInfo(null);
    setResult(null);
  }, []);

  const handleCancel = useCallback(async () => {
    if (executionMode === 'server' && activeJobId) {
      const jobToCancel = activeJobId;
      setActiveJobId(null);
      setIsRunning(false);
      setStatusText(null);
      setProgress(null);
      setServerProgressPct(null);
      try {
        await cancelServerJob(serverUrl, jobToCancel);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        void refreshServerJobs(true);
      }
      return;
    }

    abortRef.current?.abort();
    abortRef.current = null;
    setIsRunning(false);
    setStatusText(null);
    setProgress(null);
    setServerProgressPct(null);
  }, [executionMode, activeJobId, serverUrl, refreshServerJobs]);

  const handleSelectServerJob = useCallback(
    async (job: ServerJobSummary) => {
      setError(null);
      if (job.status === 'queued' || job.status === 'running') {
        setExecutionMode('server');
        setActiveJobId(job.id);
        setIsRunning(true);
        setStatusText(job.progressText || 'Running on server...');
        setServerProgressPct(job.progressPct);
        setIsJobsDrawerOpen(false);
        return;
      }

      if (job.status === 'failed') {
        setError(job.error || 'Selected server job failed.');
        setIsJobsDrawerOpen(false);
        return;
      }

      if (job.status === 'cancelled') {
        setError('Selected server job was cancelled before completion.');
        setIsJobsDrawerOpen(false);
        return;
      }

      // Load completed job result on demand
      try {
        const detail = await fetchServerJob(serverUrl, job.id);
        if (detail.compiledInfo) setCompiledInfo(detail.compiledInfo);
        if (detail.result) {
          setResult(detail.result);
          setLoadedJobId(detail.id);
          setActiveJobId(detail.id);
        }
        setIsRunning(false);
        setStatusText(null);
        setServerProgressPct(null);
        setIsJobsDrawerOpen(false);
      } catch (err: unknown) {
        setServerJobsError(err instanceof Error ? err.message : String(err));
      }
    },
    [serverUrl]
  );

  const handleCancelDrawerJob = useCallback(
    async (jobId: string) => {
      try {
        await cancelServerJob(serverUrl, jobId);
        if (activeJobId === jobId) {
          setActiveJobId(null);
          setIsRunning(false);
          setStatusText(null);
          setServerProgressPct(null);
        }
        await refreshServerJobs(false);
      } catch (err: unknown) {
        setServerJobsError(err instanceof Error ? err.message : String(err));
      }
    },
    [serverUrl, activeJobId, refreshServerJobs]
  );

  const handleDeleteDrawerJob = useCallback(
    async (jobId: string) => {
      try {
        await deleteServerJob(serverUrl, jobId);
        if (activeJobId === jobId) {
          setActiveJobId(null);
          setIsRunning(false);
          setStatusText(null);
          setServerProgressPct(null);
        }
        if (loadedJobId === jobId) {
          setLoadedJobId(null);
        }
        await refreshServerJobs(false);
      } catch (err: unknown) {
        setServerJobsError(err instanceof Error ? err.message : String(err));
      }
    },
    [serverUrl, activeJobId, loadedJobId, refreshServerJobs]
  );

  const handleLoadSymbolChart = useCallback(
    async (symbol: string, view: SplitViewMode): Promise<PortfolioSymbolChartData | null> => {
      if (!loadedJobId) return null;
      return fetchServerJobSymbolChart(serverUrl, loadedJobId, symbol, view);
    },
    [serverUrl, loadedJobId]
  );

  const handleRunBacktest = useCallback(async () => {
    setError(null);

    if (!code.trim()) {
      setError('Paste strategy code (or click "Load Sample") before running a backtest.');
      return;
    }

    const isPortfolio = (config.mode ?? 'single') === 'portfolio';
    const allocationMode = config.allocationMode ?? 'shared_pool';

    let cleanSymbol = config.symbol;
    let portfolioSymbols: string[] = [];
    let startMs: number;
    let endMs: number;

    try {
      if (isPortfolio) {
        portfolioSymbols = parsePortfolioSymbols(config.portfolioSymbols ?? '');
        if (allocationMode === 'shared_pool') {
          const maxPos = config.maxOpenPositions ?? 5;
          const maxAlloc = config.maxAllocationPct ?? 25;
          if (!Number.isInteger(maxPos) || maxPos < 1 || maxPos > MAX_PORTFOLIO_SYMBOLS) {
            throw new Error(
              `Max Open Positions must be a whole number between 1 and ${MAX_PORTFOLIO_SYMBOLS}.`
            );
          }
          if (!Number.isFinite(maxAlloc) || maxAlloc < 5 || maxAlloc > 100) {
            throw new Error('Max Allocation / Asset (%) must be between 5% and 100%.');
          }
        }
      } else {
        cleanSymbol = validateSymbolFormat(config.symbol);
      }

      const parsedRange = parseUtcDateRange(config.startDate, config.endDate);
      startMs = parsedRange.startMs;
      endMs = parsedRange.endMs;

      if (!Number.isFinite(config.initialCapital) || config.initialCapital <= 0) {
        throw new Error('Initial Capital must be greater than 0 USDT.');
      }
      if (!Number.isFinite(config.feePct) || config.feePct < 0 || config.feePct >= 50) {
        throw new Error('Spot Fee % must be between 0 and 50.');
      }
      if (!Number.isFinite(config.slippagePct) || config.slippagePct < 0 || config.slippagePct >= 50) {
        throw new Error('Slippage % must be between 0 and 50.');
      }
    } catch (validationErr: unknown) {
      setError(validationErr instanceof Error ? validationErr.message : String(validationErr));
      return;
    }

    // =========================================================================
    // SERVER (BACKGROUND) EXECUTION MODE
    // =========================================================================
    if (executionMode === 'server') {
      try {
        const normalizedUrl = normalizeServerUrl(serverUrl);
        const submitConfig: BacktestConfig = isPortfolio
          ? {
              ...config,
              mode: 'portfolio',
              portfolioSymbols: portfolioSymbols.join(', '),
              allocationMode,
              entryPriority: config.entryPriority ?? 'trend_efficiency',
              maxOpenPositions: Math.max(
                1,
                Math.min(MAX_PORTFOLIO_SYMBOLS, Math.floor(config.maxOpenPositions ?? 5))
              ),
              maxAllocationPct: Math.max(5, Math.min(100, config.maxAllocationPct ?? 25)),
              splitMode: config.splitMode ?? 'off',
            }
          : {
              ...config,
              mode: 'single',
              symbol: cleanSymbol,
              splitMode: config.splitMode ?? 'off',
            };

        setIsRunning(true);
        setProgress(null);
        setServerProgressPct(0);
        setStatusText('Submitting background job to server...');

        const created = await submitServerJob(normalizedUrl, submitConfig, code);
        setConfig(submitConfig);
        setLoadedJobId(null);
        setActiveJobId(created.jobId);
        setStatusText('Queued on server...');
        void refreshServerJobs(true);
      } catch (err: unknown) {
        setIsRunning(false);
        setStatusText(null);
        setServerProgressPct(null);
        setError(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    // =========================================================================
    // BROWSER (LOCAL) EXECUTION MODE — 100% Preserved Behavior
    // =========================================================================
    setActiveJobId(null);
    setLoadedJobId(null);
    setServerProgressPct(null);

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsRunning(true);
    setProgress(null);

    try {
      // 1. Resolve or transpile strategy code ONCE per run (instant for native JS or cache hit)
      setStatusText('Resolving strategy code...');
      const resolved = await resolveStrategyCode(code, controller.signal);
      setCompiledInfo(resolved);

      const requiredMtf = resolved.requiredTimeframes.filter(
        (tf) => tf !== config.timeframe && TIMEFRAME_MS[tf] >= TIMEFRAME_MS[config.timeframe]
      );

      if (isPortfolio) {
        // PORTFOLIO MODE
        setStatusText(`Fetching 1/${portfolioSymbols.length} symbols (${portfolioSymbols[0]})...`);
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
          onProgress: (info) => {
            setStatusText(info.detail);
            setProgress({
              timeframe: config.timeframe,
              loaded: info.completed,
              estimatedTotal: info.total,
              page: 1,
              symbol: info.currentSymbol,
              completedSymbols: info.completed,
              totalSymbols: info.total,
            });
          },
        });

        setProgress(null);
        const normalizedConfig: BacktestConfig = {
          ...config,
          mode: 'portfolio',
          portfolioSymbols: portfolioSymbols.join(', '),
          allocationMode,
          entryPriority: config.entryPriority ?? 'trend_efficiency',
          maxOpenPositions: Math.max(
            1,
            Math.min(MAX_PORTFOLIO_SYMBOLS, Math.floor(config.maxOpenPositions ?? 5))
          ),
          maxAllocationPct: Math.max(5, Math.min(100, config.maxAllocationPct ?? 25)),
          splitMode: config.splitMode ?? 'off',
        };
        const splitMode = normalizedConfig.splitMode ?? 'off';

        let portfolioResult: PortfolioBacktestResult;

        if (splitMode === 'off') {
          setStatusText(
            `Simulating ${portfolioSymbols.length}-asset portfolio (${
              allocationMode === 'shared_pool' ? 'Shared Pool' : 'Equal-Weight Isolated'
            })...`
          );
          portfolioResult = await runPortfolioBacktestSandboxed({
            config: normalizedConfig,
            assets,
            compiledCode: resolved.compiledCode,
          });
        } else {
          const fullTimeline = buildUnifiedTimeline(assets);
          const splitIndex = computeSplitIndex(fullTimeline.length, splitMode);
          const splitTimestamp = fullTimeline[splitIndex];
          const isAssets = sliceInSamplePortfolioAssets(assets, splitTimestamp);

          setStatusText(
            `Simulating Portfolio Full, In-Sample (${splitIndex.toLocaleString()} bars), and Out-of-Sample (${(
              fullTimeline.length - splitIndex
            ).toLocaleString()} bars)...`
          );

          const [fullRes, isRes, oosRes] = await Promise.all([
            runPortfolioBacktestSandboxed({
              config: normalizedConfig,
              assets,
              compiledCode: resolved.compiledCode,
            }),
            runPortfolioBacktestSandboxed({
              config: normalizedConfig,
              assets: isAssets,
              compiledCode: resolved.compiledCode,
            }),
            runPortfolioBacktestSandboxed({
              config: normalizedConfig,
              assets,
              compiledCode: resolved.compiledCode,
              tradeStartTimestamp: splitTimestamp,
            }),
          ]);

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

        if (controller.signal.aborted) return;
        setConfig(normalizedConfig);
        setResult(portfolioResult);
        return;
      }

      // SINGLE ASSET MODE (100% Preserved Behavior)
      setStatusText(`Validating ${cleanSymbol} on Binance Spot...`);
      const exchangeRules = await fetchExchangeSymbolRules(cleanSymbol, controller.signal);

      setStatusText(`Fetching ${cleanSymbol} ${config.timeframe} klines from Binance Spot...`);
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
        onProgress: (p) => {
          setProgress(p);
          setStatusText(`Fetching ${cleanSymbol} ${p.timeframe} klines from Binance Spot...`);
        },
      });

      const mtfCandles: Partial<Record<Timeframe, Candle[]>> = {};
      for (const htf of requiredMtf) {
        setProgress(null);
        setStatusText(`Fetching higher-timeframe ${cleanSymbol} ${htf} klines for MTF alignment...`);
        mtfCandles[htf] = await fetchHigherTimeframeKlines(
          cleanSymbol,
          htf,
          startMs,
          endMs,
          controller.signal,
          (p) => {
            setProgress(p);
            setStatusText(`Fetching higher-timeframe ${cleanSymbol} ${htf} klines...`);
          },
          buildKlinesCacheKey(cleanSymbol, htf, config.startDate, config.endDate, true)
        );
      }

      setProgress(null);
      const normalizedConfig: BacktestConfig = {
        ...config,
        mode: 'single',
        symbol: cleanSymbol,
        splitMode: config.splitMode ?? 'off',
      };
      const splitMode = normalizedConfig.splitMode ?? 'off';

      let simResult: BacktestResult;

      if (splitMode === 'off') {
        setStatusText(`Simulating ${baseCandles.length.toLocaleString()} candles...`);
        simResult = await runBacktestSandboxed({
          config: normalizedConfig,
          candles: baseCandles,
          compiledCode: resolved.compiledCode,
          exchangeRules,
          mtfCandles,
        });
      } else {
        const splitIndex = computeSplitIndex(baseCandles.length, splitMode);
        const isCandles = baseCandles.slice(0, splitIndex);
        const isCutoffCloseTime = isCandles[isCandles.length - 1].closeTime;
        const isMtfCandles = sliceInSampleMtfCandles(mtfCandles, isCutoffCloseTime);

        setStatusText(
          `Simulating Full, In-Sample (${isCandles.length.toLocaleString()}), and Out-of-Sample (${(
            baseCandles.length - splitIndex
          ).toLocaleString()}) candles...`
        );

        const [fullResult, inSampleResult, outOfSampleResult] = await Promise.all([
          runBacktestSandboxed({
            config: normalizedConfig,
            candles: baseCandles,
            compiledCode: resolved.compiledCode,
            exchangeRules,
            mtfCandles,
            tradeStartIndex: 0,
          }),
          runBacktestSandboxed({
            config: normalizedConfig,
            candles: isCandles,
            compiledCode: resolved.compiledCode,
            exchangeRules,
            mtfCandles: isMtfCandles,
            tradeStartIndex: 0,
          }),
          runBacktestSandboxed({
            config: normalizedConfig,
            candles: baseCandles,
            compiledCode: resolved.compiledCode,
            exchangeRules,
            mtfCandles,
            tradeStartIndex: splitIndex,
          }),
        ]);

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

      if (controller.signal.aborted) return;
      setConfig(normalizedConfig);
      setResult(simResult);
    } catch (err: unknown) {
      if (controller.signal.aborted) return;
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setIsRunning(false);
        setStatusText(null);
        setProgress(null);
      }
    }
  }, [code, config, executionMode, serverUrl, refreshServerJobs]);

  const activeServerJobsCount = useMemo(
    () => serverJobs.filter((j) => j.status === 'queued' || j.status === 'running').length,
    [serverJobs]
  );

  const serverLabel = serverUrl.trim() || 'Same-origin backend (/api)';

  return (
    <div className="min-h-screen bg-[#0b0e11] text-[#eaecef]">
      <main>
        {/* Section 1: Compact Config Bar */}
        <ConfigBar
          config={config}
          disabled={isRunning}
          onChange={setConfig}
          onResetDefaults={handleResetDefaults}
          executionMode={executionMode}
          onExecutionModeChange={(nextMode) => {
            setExecutionMode(nextMode);
            setError(null);
          }}
          serverUrl={serverUrl}
          onServerUrlChange={(nextUrl) => {
            setServerUrl(nextUrl);
            setServerHealthState('idle');
            setServerHealthMessage(null);
          }}
          onTestServerHealth={handleTestServerHealth}
          serverHealthState={serverHealthState}
          serverHealthMessage={serverHealthMessage}
          serverHealthData={serverHealthData}
          onOpenJobsDrawer={() => setIsJobsDrawerOpen(true)}
          activeServerJobsCount={activeServerJobsCount}
        />

        {/* Section 2: Strategy Code Box */}
        <StrategyEditor
          code={code}
          onChange={setCode}
          onLoadSample={() => {
            setCode(SAMPLE_STRATEGY_JS);
            setError(null);
          }}
          onRun={handleRunBacktest}
          onCancel={handleCancel}
          isRunning={isRunning}
          statusText={statusText}
          progress={progress}
          serverProgressPct={serverProgressPct}
          error={error}
          compiledInfo={compiledInfo}
        />

        {/* Section 3: Results Panel */}
        <ResultsPanel
          result={result}
          onLoadSymbolChart={loadedJobId ? handleLoadSymbolChart : undefined}
        />
      </main>

      {/* Server Jobs History Drawer */}
      <ServerJobsDrawer
        isOpen={isJobsDrawerOpen}
        onClose={() => setIsJobsDrawerOpen(false)}
        jobs={serverJobs}
        activeJobId={activeJobId}
        loadedJobId={loadedJobId}
        loading={serverJobsLoading}
        error={serverJobsError}
        serverLabel={serverLabel}
        onRefresh={() => void refreshServerJobs(false)}
        onSelectJob={(job) => void handleSelectServerJob(job)}
        onCancelJob={(jobId) => void handleCancelDrawerJob(jobId)}
        onDeleteJob={(jobId) => void handleDeleteDrawerJob(jobId)}
      />
    </div>
  );
}
