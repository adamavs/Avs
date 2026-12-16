import { useCallback, useEffect, useRef, useState } from 'react';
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
import { StrategyEditor } from './components/StrategyEditor';
import { resolveStrategyCode, SAMPLE_STRATEGY_JS } from './transpiler';
import type {
  AnyBacktestResult,
  BacktestConfig,
  BacktestResult,
  Candle,
  FetchProgress,
  PortfolioBacktestResult,
  Timeframe,
  TranspileResult,
} from './types';
import {
  classifyValidationStatus,
  computeSplitIndex,
  sliceInSampleMtfCandles,
  SPLIT_RATIO_MAP,
} from './utils/splitValidation';
import {
  clearStoredState,
  createDefaultConfig,
  loadStoredCode,
  loadStoredConfig,
  saveStoredCode,
  saveStoredConfig,
} from './utils/storage';

const CODE_SAVE_DEBOUNCE_MS = 350;

export default function App() {
  const [config, setConfig] = useState<BacktestConfig>(() => loadStoredConfig());
  const [code, setCode] = useState<string>(() => loadStoredCode());
  const [isRunning, setIsRunning] = useState(false);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [progress, setProgress] = useState<FetchProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [compiledInfo, setCompiledInfo] = useState<TranspileResult | null>(null);
  const [result, setResult] = useState<AnyBacktestResult | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const lastSavedConfigRef = useRef<BacktestConfig>(config);
  const lastSavedCodeRef = useRef<string>(code);
  const pendingCodeRef = useRef<string | null>(null);
  const codeSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (lastSavedConfigRef.current === config) return;
    lastSavedConfigRef.current = config;
    saveStoredConfig(config);
  }, [config]);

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
    setError(null);
    setCompiledInfo(null);
    setResult(null);
  }, []);

  const handleCancel = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsRunning(false);
    setStatusText(null);
    setProgress(null);
  }, []);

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
        // ============================================================
        // PORTFOLIO MODE
        // ============================================================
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

      // ============================================================
      // SINGLE ASSET MODE (100% Preserved Behavior)
      // ============================================================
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
  }, [code, config]);

  return (
    <div className="min-h-screen bg-[#0b0e11] text-[#eaecef]">
      <main>
        {/* Section 1: Compact Config Bar */}
        <ConfigBar
          config={config}
          disabled={isRunning}
          onChange={setConfig}
          onResetDefaults={handleResetDefaults}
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
          error={error}
          compiledInfo={compiledInfo}
        />

        {/* Section 3: Results Panel */}
        <ResultsPanel result={result} />
      </main>
    </div>
  );
}
