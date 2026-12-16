import { TIMEFRAME_MS } from './backtestEngine';
import type { Candle, ExchangeSymbolRules, FetchProgress, Timeframe } from './types';

const VISION_BASE_URL = 'https://data-api.binance.vision/api/v3';
const BINANCE_COM_BASE_URL = 'https://api.binance.com/api/v3';
const KLINES_LIMIT = 1000;
const SYMBOL_REGEX = /^[A-Z0-9]{2,20}$/;

const exchangeRulesCache = new Map<string, ExchangeSymbolRules>();
const klinesCache = new Map<string, Candle[]>();

export interface ExternalKlineCache {
  get: (cacheKey: string) => Promise<Candle[] | null> | Candle[] | null;
  set: (cacheKey: string, candles: Candle[]) => Promise<void> | void;
  has?: (cacheKey: string) => boolean;
}

export function isNodeServerRuntime(): boolean {
  return (
    typeof process !== 'undefined' &&
    Boolean(process.versions?.node) &&
    typeof window === 'undefined'
  );
}

export function getBinanceBaseEndpoints(): readonly [string, string] {
  return isNodeServerRuntime()
    ? [BINANCE_COM_BASE_URL, VISION_BASE_URL]
    : [VISION_BASE_URL, BINANCE_COM_BASE_URL];
}

export const MAX_PORTFOLIO_SYMBOLS = 50;

export const TOP_10_SPOT_SYMBOLS: readonly string[] = [
  'BTCUSDT',
  'ETHUSDT',
  'BNBUSDT',
  'SOLUSDT',
  'XRPUSDT',
  'DOGEUSDT',
  'ADAUSDT',
  'LINKUSDT',
  'AVAXUSDT',
  'LTCUSDT',
];

export const TOP_30_SPOT_SYMBOLS: readonly string[] = [
  ...TOP_10_SPOT_SYMBOLS,
  'TRXUSDT',
  'SUIUSDT',
  'DOTUSDT',
  'BCHUSDT',
  'NEARUSDT',
  'UNIUSDT',
  'APTUSDT',
  'ICPUSDT',
  'XLMUSDT',
  'HBARUSDT',
  'ETCUSDT',
  'FILUSDT',
  'ATOMUSDT',
  'ARBUSDT',
  'OPUSDT',
  'VETUSDT',
  'AAVEUSDT',
  'ALGOUSDT',
  'INJUSDT',
  'SHIBUSDT',
];

export const TOP_50_SPOT_SYMBOLS: readonly string[] = [
  ...TOP_30_SPOT_SYMBOLS,
  'PEPEUSDT',
  'RENDERUSDT',
  'FETUSDT',
  'TAOUSDT',
  'WIFUSDT',
  'BONKUSDT',
  'FLOKIUSDT',
  'GRTUSDT',
  'THETAUSDT',
  'RUNEUSDT',
  'LDOUSDT',
  'SEIUSDT',
  'TIAUSDT',
  'STXUSDT',
  'IMXUSDT',
  'QNTUSDT',
  'SANDUSDT',
  'MANAUSDT',
  'POLUSDT',
  'ONDOUSDT',
];

export const TOP_10_SPOT_PRESET = TOP_10_SPOT_SYMBOLS.join(', ');
export const TOP_30_SPOT_PRESET = TOP_30_SPOT_SYMBOLS.join(', ');
export const TOP_50_SPOT_PRESET = TOP_50_SPOT_SYMBOLS.join(', ');

export function clearMarketDataCaches(): void {
  klinesCache.clear();
  exchangeRulesCache.clear();
}

export function normalizeSymbol(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function validateSymbolFormat(symbol: string): string {
  const clean = normalizeSymbol(symbol);
  if (!SYMBOL_REGEX.test(clean)) {
    throw new Error(
      `Invalid Binance Spot symbol "${symbol}". Expected an alphanumeric pair such as BTCUSDT, ETHUSDT, or SOLUSDT.`
    );
  }
  return clean;
}

/**
 * Counts unique non-empty ticker tokens in a portfolio input string without throwing.
 */
export function countPortfolioSymbolTokens(rawInput: string): number {
  const seen = new Set<string>();
  for (const token of rawInput.split(/[\s,;]+/)) {
    const clean = normalizeSymbol(token);
    if (clean.length > 0) seen.add(clean);
  }
  return seen.size;
}

/**
 * Parses and validates a comma-separated portfolio basket of 2-50 Binance Spot USDT pairs.
 */
export function parsePortfolioSymbols(rawInput: string): string[] {
  const tokens = rawInput
    .split(/[\s,;]+/)
    .map((t) => normalizeSymbol(t))
    .filter((t) => t.length > 0);

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const sym of tokens) {
    if (!seen.has(sym)) {
      seen.add(sym);
      unique.push(sym);
    }
  }

  if (unique.length < 2) {
    throw new Error('Portfolio mode requires at least 2 unique Binance Spot USDT pairs (e.g., BTCUSDT, ETHUSDT).');
  }
  if (unique.length > MAX_PORTFOLIO_SYMBOLS) {
    throw new Error(
      `Portfolio mode supports a maximum of ${MAX_PORTFOLIO_SYMBOLS} symbols (got ${unique.length}).`
    );
  }

  for (const sym of unique) {
    validateSymbolFormat(sym);
    if (!sym.endsWith('USDT') || sym.length <= 4) {
      throw new Error(
        `Portfolio symbol "${sym}" must be a Binance Spot USDT pair (e.g., BTCUSDT, SOLUSDT).`
      );
    }
  }

  return unique;
}

/**
 * Evaluates whether a multi-symbol portfolio request should display a non-blocking
 * browser memory warning (>20 symbols on <=15m timeframes over >6 months).
 */
export function getPortfolioMemoryWarning(
  symbolCount: number,
  timeframe: Timeframe,
  startDate: string,
  endDate: string
): { warn: boolean; estimatedCandles: number; rangeDays: number } {
  if (symbolCount <= 20 || TIMEFRAME_MS[timeframe] > TIMEFRAME_MS['15m']) {
    return { warn: false, estimatedCandles: 0, rangeDays: 0 };
  }
  const startMs = Date.parse(`${startDate}T00:00:00.000Z`);
  const endMs = Date.parse(`${endDate}T23:59:59.999Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return { warn: false, estimatedCandles: 0, rangeDays: 0 };
  }
  const rangeMs = endMs - startMs;
  const rangeDays = Math.round(rangeMs / 86_400_000);
  if (rangeDays <= 180) {
    return { warn: false, estimatedCandles: 0, rangeDays };
  }
  const estimatedCandles = Math.round((rangeMs / TIMEFRAME_MS[timeframe]) * symbolCount);
  return { warn: true, estimatedCandles, rangeDays };
}

export function buildKlinesCacheKey(
  symbol: string,
  timeframe: Timeframe,
  startDate: string,
  endDate: string,
  isMtf = false
): string {
  return `${isMtf ? 'mtf' : 'base'}|${normalizeSymbol(symbol)}|${timeframe}|${startDate}|${endDate}`;
}

export function parseUtcDateRange(startDate: string, endDate: string): { startMs: number; endMs: number } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    throw new Error('Start and End dates must be valid YYYY-MM-DD dates.');
  }
  const startMs = Date.parse(`${startDate}T00:00:00.000Z`);
  const endMsRaw = Date.parse(`${endDate}T23:59:59.999Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMsRaw)) {
    throw new Error('Invalid date range specified.');
  }
  if (startMs >= endMsRaw) {
    throw new Error('Start date must be earlier than End date.');
  }
  const now = Date.now();
  const endMs = Math.min(endMsRaw, now);
  if (startMs >= endMs) {
    throw new Error('Start date cannot be in the future.');
  }
  return { startMs, endMs };
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Backtest data fetch cancelled.'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Backtest data fetch cancelled.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchBinanceJson<T>(
  pathAndQuery: string,
  signal?: AbortSignal
): Promise<T> {
  const endpoints = getBinanceBaseEndpoints();
  const maxRateLimitRetries = 3;
  let lastError: Error | null = null;

  for (let idx = 0; idx < endpoints.length; idx++) {
    const url = `${endpoints[idx]}${pathAndQuery}`;

    for (let attempt = 0; attempt <= maxRateLimitRetries; attempt++) {
      try {
        const response = await fetch(url, { signal });
        if (response.ok) {
          return (await response.json()) as T;
        }

        // Handle Binance rate-limit / IP ban-warning statuses with brief exponential backoff
        if ((response.status === 429 || response.status === 418) && attempt < maxRateLimitRetries) {
          const retryAfterHeader = response.headers.get('Retry-After');
          const retryAfterSec = retryAfterHeader ? Number.parseFloat(retryAfterHeader) : NaN;
          const backoffMs =
            Number.isFinite(retryAfterSec) && retryAfterSec > 0
              ? Math.min(5000, Math.round(retryAfterSec * 1000))
              : 450 * Math.pow(2, attempt);
          await sleepWithAbort(backoffMs, signal);
          continue;
        }

        // Extract exact Binance error message if available
        let binanceMsg = `HTTP ${response.status} ${response.statusText}`;
        let binanceCode: number | undefined;
        try {
          const errBody = (await response.json()) as { code?: number; msg?: string };
          if (errBody?.msg) {
            binanceCode = errBody.code;
            binanceMsg = errBody.code !== undefined
              ? `Binance API error ${errBody.code}: ${errBody.msg}`
              : `Binance API error: ${errBody.msg}`;
          }
        } catch {
          // Ignore JSON parse error on non-JSON error body
        }

        // Business-logic 400 errors (e.g. -1121 Invalid symbol) won't succeed on fallback
        if (response.status === 400 && binanceCode !== undefined) {
          throw new Error(binanceMsg);
        }

        lastError = new Error(binanceMsg);
        break;
      } catch (err: unknown) {
        if (signal?.aborted) {
          throw new Error('Backtest data fetch cancelled.');
        }
        // Re-throw immediate Binance invalid symbol errors
        if (err instanceof Error && err.message.startsWith('Binance API error -1121')) {
          throw err;
        }
        lastError = err instanceof Error ? err : new Error(String(err));
        break;
      }
    }
  }

  throw new Error(
    lastError?.message ||
      'Unable to reach Binance Spot market data endpoints (data-api.binance.vision and api.binance.com).'
  );
}

interface BinanceExchangeFilter {
  filterType: string;
  stepSize?: string;
  tickSize?: string;
  minNotional?: string;
}

interface BinanceExchangeInfoResponse {
  symbols?: Array<{
    symbol: string;
    status: string;
    baseAsset: string;
    quoteAsset: string;
    filters: BinanceExchangeFilter[];
  }>;
}

/**
 * Fetches live Binance Spot symbol rules (stepSize, tickSize, minNotional) and validates the symbol.
 */
export async function fetchExchangeSymbolRules(
  rawSymbol: string,
  signal?: AbortSignal
): Promise<ExchangeSymbolRules> {
  const symbol = validateSymbolFormat(rawSymbol);
  const cached = exchangeRulesCache.get(symbol);
  if (cached) return cached;

  const data = await fetchBinanceJson<BinanceExchangeInfoResponse>(
    `/exchangeInfo?symbol=${encodeURIComponent(symbol)}`,
    signal
  );

  const info = data.symbols?.[0];
  if (!info) {
    throw new Error(`Symbol "${symbol}" was not found on Binance Spot.`);
  }

  let stepSize = 0.00001;
  let tickSize = 0.01;
  let minNotional = 5;

  for (const f of info.filters || []) {
    if (f.filterType === 'LOT_SIZE' && f.stepSize) {
      const parsed = Number.parseFloat(f.stepSize);
      if (Number.isFinite(parsed) && parsed > 0) stepSize = parsed;
    } else if (f.filterType === 'PRICE_FILTER' && f.tickSize) {
      const parsed = Number.parseFloat(f.tickSize);
      if (Number.isFinite(parsed) && parsed > 0) tickSize = parsed;
    } else if (
      (f.filterType === 'NOTIONAL' || f.filterType === 'MIN_NOTIONAL') &&
      f.minNotional
    ) {
      const parsed = Number.parseFloat(f.minNotional);
      if (Number.isFinite(parsed) && parsed > 0) minNotional = parsed;
    }
  }

  const rules: ExchangeSymbolRules = {
    symbol: info.symbol,
    baseAsset: info.baseAsset,
    quoteAsset: info.quoteAsset,
    stepSize,
    tickSize,
    minNotional,
  };

  exchangeRulesCache.set(symbol, rules);
  return rules;
}

type RawBinanceKline = [
  number, // 0: openTime
  string, // 1: open
  string, // 2: high
  string, // 3: low
  string, // 4: close
  string, // 5: volume
  number, // 6: closeTime
  ...unknown[],
];

/**
 * Normalizes, deduplicates, and strictly orders Binance kline tuples.
 */
export function normalizeAndDeduplicateCandles(
  rawKlines: readonly RawBinanceKline[],
  startMs: number,
  endMs: number
): Candle[] {
  const map = new Map<number, Candle>();

  for (const k of rawKlines) {
    const openTime = Number(k[0]);
    const open = Number.parseFloat(k[1]);
    const high = Number.parseFloat(k[2]);
    const low = Number.parseFloat(k[3]);
    const close = Number.parseFloat(k[4]);
    const volume = Number.parseFloat(k[5]);
    const closeTime = Number(k[6]);

    if (
      !Number.isFinite(openTime) ||
      !Number.isFinite(closeTime) ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      !Number.isFinite(volume)
    ) {
      continue;
    }
    if (openTime < startMs || openTime > endMs) continue;

    map.set(openTime, {
      time: Math.floor(openTime / 1000),
      openTime,
      closeTime,
      open,
      high,
      low,
      close,
      volume,
    });
  }

  return Array.from(map.values()).sort((a, b) => a.openTime - b.openTime);
}

export interface FetchKlinesOptions {
  symbol: string;
  timeframe: Timeframe;
  startMs: number;
  endMs: number;
  signal?: AbortSignal;
  onProgress?: (progress: FetchProgress) => void;
  cacheKey?: string;
  allowEmpty?: boolean;
  externalCache?: ExternalKlineCache;
}

/**
 * Fetches complete, paginated historical Binance Spot OHLCV klines (1,000 per request).
 * Never returns synthetic or mock data.
 */
export async function fetchBinanceKlines(options: FetchKlinesOptions): Promise<Candle[]> {
  const symbol = validateSymbolFormat(options.symbol);
  const {
    timeframe,
    startMs,
    endMs,
    signal,
    onProgress,
    cacheKey,
    allowEmpty = false,
    externalCache,
  } = options;

  if (cacheKey) {
    const cached = klinesCache.get(cacheKey);
    if (cached) {
      onProgress?.({
        timeframe,
        loaded: cached.length,
        estimatedTotal: Math.max(1, cached.length),
        page: 1,
        symbol,
      });
      return cached;
    }
    if (externalCache) {
      const diskCached = await externalCache.get(cacheKey);
      if (diskCached && (diskCached.length > 0 || allowEmpty)) {
        klinesCache.set(cacheKey, diskCached);
        onProgress?.({
          timeframe,
          loaded: diskCached.length,
          estimatedTotal: Math.max(1, diskCached.length),
          page: 1,
          symbol,
        });
        return diskCached;
      }
    }
  }

  const intervalMs = TIMEFRAME_MS[timeframe];
  const estimatedTotal = Math.max(1, Math.ceil((endMs - startMs) / intervalMs));

  const allRaw: RawBinanceKline[] = [];
  let cursor = startMs;
  let page = 0;

  while (cursor <= endMs) {
    if (signal?.aborted) {
      throw new Error('Backtest data fetch cancelled.');
    }

    page++;
    const query =
      `/klines?symbol=${encodeURIComponent(symbol)}` +
      `&interval=${encodeURIComponent(timeframe)}` +
      `&startTime=${cursor}` +
      `&endTime=${endMs}` +
      `&limit=${KLINES_LIMIT}`;

    const batch = await fetchBinanceJson<RawBinanceKline[]>(query, signal);
    if (!Array.isArray(batch) || batch.length === 0) {
      break;
    }

    for (let i = 0; i < batch.length; i++) {
      allRaw.push(batch[i]);
    }

    onProgress?.({
      timeframe,
      loaded: allRaw.length,
      estimatedTotal: Math.max(estimatedTotal, allRaw.length),
      page,
      symbol,
    });

    const lastOpenTime = Number(batch[batch.length - 1][0]);
    if (!Number.isFinite(lastOpenTime)) break;

    const nextCursor = lastOpenTime + intervalMs;
    if (nextCursor <= cursor || batch.length < KLINES_LIMIT || nextCursor > endMs) {
      break;
    }
    cursor = nextCursor;
  }

  const candles = normalizeAndDeduplicateCandles(allRaw, startMs, endMs);
  if (candles.length === 0 && !allowEmpty) {
    throw new Error(
      `Binance Spot returned 0 historical candles for ${symbol} (${timeframe}) in the requested date range.`
    );
  }
  if (cacheKey) {
    klinesCache.set(cacheKey, candles);
    if (externalCache) {
      await externalCache.set(cacheKey, candles);
    }
  }
  return candles;
}

/**
 * Fetches higher-timeframe candles with a 250-bar pre-start warm-up window
 * so HTF indicators (e.g. 4h EMA 200) are warmed up before the test start date.
 */
export async function fetchHigherTimeframeKlines(
  symbol: string,
  htf: Timeframe,
  startMs: number,
  endMs: number,
  signal?: AbortSignal,
  onProgress?: (progress: FetchProgress) => void,
  cacheKey?: string,
  allowEmpty = false,
  externalCache?: ExternalKlineCache
): Promise<Candle[]> {
  const warmupBars = 250;
  const htfStartMs = Math.max(0, startMs - warmupBars * TIMEFRAME_MS[htf]);
  return fetchBinanceKlines({
    symbol,
    timeframe: htf,
    startMs: htfStartMs,
    endMs,
    signal,
    onProgress,
    cacheKey,
    allowEmpty,
    externalCache,
  });
}

export interface PortfolioAssetMarketData {
  symbol: string;
  candles: Candle[];
  exchangeRules: ExchangeSymbolRules;
  mtfCandles: Partial<Record<Timeframe, Candle[]>>;
}

export interface FetchPortfolioDataOptions {
  symbols: readonly string[];
  timeframe: Timeframe;
  requiredMtf: readonly Timeframe[];
  startDate: string;
  endDate: string;
  startMs: number;
  endMs: number;
  signal?: AbortSignal;
  concurrency?: number;
  externalCache?: ExternalKlineCache;
  onProgress?: (info: {
    completed: number;
    total: number;
    currentSymbol: string;
    detail: string;
    fromCache: boolean;
  }) => void;
}

/**
 * Fetches exchange rules, base klines, and required MTF klines for all portfolio symbols
 * using throttled concurrency (default 3) and in-memory caching keyed by (symbol, tf, startDate, endDate).
 * Symbols listed after End Date gracefully return empty candles without crashing other symbols.
 */
export async function fetchPortfolioMarketData(
  options: FetchPortfolioDataOptions
): Promise<PortfolioAssetMarketData[]> {
  const {
    symbols,
    timeframe,
    requiredMtf,
    startDate,
    endDate,
    startMs,
    endMs,
    signal,
    concurrency = 3,
    externalCache,
    onProgress,
  } = options;

  const total = symbols.length;
  const results = new Array<PortfolioAssetMarketData>(total);
  let nextIdx = 0;
  let completed = 0;

  const worker = async () => {
    while (true) {
      if (signal?.aborted) {
        throw new Error('Backtest data fetch cancelled.');
      }
      const idx = nextIdx++;
      if (idx >= total) return;

      const symbol = symbols[idx];
      const baseKey = buildKlinesCacheKey(symbol, timeframe, startDate, endDate, false);
      const isBaseCached = klinesCache.has(baseKey) || Boolean(externalCache?.has?.(baseKey));

      onProgress?.({
        completed,
        total,
        currentSymbol: symbol,
        detail: isBaseCached
          ? `Loading cached ${Math.min(completed + 1, total)}/${total} symbols (${symbol})...`
          : `Fetching ${Math.min(completed + 1, total)}/${total} symbols (${symbol})...`,
        fromCache: isBaseCached,
      });

      const exchangeRules = await fetchExchangeSymbolRules(symbol, signal);
      const candles = await fetchBinanceKlines({
        symbol,
        timeframe,
        startMs,
        endMs,
        signal,
        cacheKey: baseKey,
        allowEmpty: true,
        externalCache,
      });

      const mtfCandles: Partial<Record<Timeframe, Candle[]>> = {};
      if (candles.length > 0) {
        for (const htf of requiredMtf) {
          const mtfKey = buildKlinesCacheKey(symbol, htf, startDate, endDate, true);
          mtfCandles[htf] = await fetchHigherTimeframeKlines(
            symbol,
            htf,
            startMs,
            endMs,
            signal,
            undefined,
            mtfKey,
            true,
            externalCache
          );
        }
      }

      results[idx] = {
        symbol,
        candles,
        exchangeRules,
        mtfCandles,
      };

      completed++;
      onProgress?.({
        completed,
        total,
        currentSymbol: symbol,
        detail: `Fetched ${completed}/${total} symbols (${symbol})`,
        fromCache: isBaseCached,
      });
    }
  };

  const workerCount = Math.min(Math.max(1, concurrency), total);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const nonEmptyCount = results.filter((r) => r.candles.length > 0).length;
  if (nonEmptyCount === 0) {
    throw new Error(
      `Binance Spot returned 0 historical candles across all selected symbols (${timeframe}) in the requested date range.`
    );
  }

  return results;
}
