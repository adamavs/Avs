import { compileStrategyFunction } from './backtestEngine';
import type { Timeframe, TranspileResult } from './types';

const VALID_TIMEFRAMES: readonly Timeframe[] = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'];
const VALID_TF_SET = new Set<string>(VALID_TIMEFRAMES);
const STORAGE_CACHE_KEY = 'spotbacktest_compiled_cache_v1';
const MAX_CACHE_ENTRIES = 40;

export const SAMPLE_STRATEGY_JS = `// EMA 12 / 26 Trend Crossover with RSI Confirmation & Risk Rules
function onCandle(ctx) {
  const fastEma = ctx.cached('ema_12', (s) => ctx.ind.EMA(s.closes, 12));
  const slowEma = ctx.cached('ema_26', (s) => ctx.ind.EMA(s.closes, 26));
  const rsi14   = ctx.cached('rsi_14', (s) => ctx.ind.RSI(s.closes, 14));
  const i = ctx.i;

  // Skip indicator warm-up bars
  if (Number.isNaN(fastEma[i]) || Number.isNaN(slowEma[i]) || Number.isNaN(rsi14[i])) {
    return;
  }

  // Long entry on bullish EMA crossover when RSI is not overbought
  if (!ctx.position.isOpen && ctx.ind.Crossover(fastEma, slowEma, i) && rsi14[i] < 68) {
    ctx.buy({
      cashPct: 100,
      stopLossPct: 2.5,
      takeProfitPct: 6.0,
    });
    return;
  }

  // Exit on bearish EMA crossunder
  if (ctx.position.isOpen && ctx.ind.Crossunder(fastEma, slowEma, i)) {
    ctx.sell();
  }
}`;

interface CachedCompileRecord {
  compiledCode: string;
  detectedLanguage: string;
  requiredTimeframes: Timeframe[];
  summary: string;
  cachedAt: number;
}

const memoryCache = new Map<string, CachedCompileRecord>();

/**
 * Deterministic fast hash (FNV-1a 64-bit split) for caching transpiled strategies by exact source text.
 */
export function hashStrategySource(code: string): string {
  const normalized = code.trim();
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

function loadPersistentCache(): Record<string, CachedCompileRecord> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, CachedCompileRecord>) : {};
  } catch {
    return {};
  }
}

function savePersistentCache(cacheObj: Record<string, CachedCompileRecord>): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const entries = Object.entries(cacheObj).sort((a, b) => b[1].cachedAt - a[1].cachedAt);
    const trimmed = Object.fromEntries(entries.slice(0, MAX_CACHE_ENTRIES));
    window.localStorage.setItem(STORAGE_CACHE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors cleanly
  }
}

function getCachedTranspile(hash: string): CachedCompileRecord | null {
  const mem = memoryCache.get(hash);
  if (mem) return mem;
  const persisted = loadPersistentCache();
  const hit = persisted[hash];
  if (hit && typeof hit.compiledCode === 'string' && hit.compiledCode.trim()) {
    memoryCache.set(hash, hit);
    return hit;
  }
  return null;
}

function setCachedTranspile(hash: string, record: CachedCompileRecord): void {
  memoryCache.set(hash, record);
  const persisted = loadPersistentCache();
  persisted[hash] = record;
  savePersistentCache(persisted);
}

/**
 * Extracts explicit MTF timeframes referenced via ctx.mtf('4h') or // @mtf 4h, 1d comments.
 */
export function extractReferencedTimeframes(code: string): Timeframe[] {
  const found = new Set<Timeframe>();

  const mtfCallRegex = /ctx\.mtf\s*\(\s*['"](1m|5m|15m|30m|1h|4h|1d)['"]\s*\)/g;
  let match: RegExpExecArray | null;
  while ((match = mtfCallRegex.exec(code)) !== null) {
    if (VALID_TF_SET.has(match[1])) {
      found.add(match[1] as Timeframe);
    }
  }

  const directiveRegex = /@mtf\s+([a-zA-Z0-9,\s]+)/g;
  while ((match = directiveRegex.exec(code)) !== null) {
    const tokens = match[1].split(/[\s,]+/);
    for (const token of tokens) {
      if (VALID_TF_SET.has(token)) {
        found.add(token as Timeframe);
      }
    }
  }

  return Array.from(found);
}

/**
 * Checks whether the pasted code already conforms to the native JavaScript `onCandle(ctx)` interface.
 */
export function isNativeOnCandleJs(code: string): boolean {
  const trimmed = code.trim();
  if (!trimmed) return false;

  // Reject clear non-JS language signatures immediately
  const nonJsPatterns = [
    /\/\/@version\s*=\s*\d/i,
    /\bstrategy\s*\(/,
    /\bindicator\s*\(/,
    /\bta\.\w+\s*\(/,
    /^\s*def\s+\w+\s*\(/m,
    /^\s*import\s+(?:pandas|numpy|talib|backtrader|freqtrade)/m,
    /^\s*from\s+\w+\s+import\s+/m,
    /\bvoid\s+OnTick\s*\(/,
    /#property\s+/i,
  ];
  for (const pat of nonJsPatterns) {
    if (pat.test(trimmed)) return false;
  }

  const definesOnCandle =
    /\bfunction\s+onCandle\s*\(/.test(trimmed) ||
    /\b(?:const|let|var)\s+onCandle\s*=\s*(?:\(|[a-zA-Z_$][\w$]*\s*=>|function\s*\()/.test(trimmed);

  if (!definesOnCandle) return false;

  try {
    compileStrategyFunction(trimmed);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves any strategy code (native JS, Pine Script v4/v5, Python, MQL4/5, or custom logic)
 * into a verified, deterministic `onCandle(ctx)` JavaScript function.
 */
export async function resolveStrategyCode(
  sourceCode: string,
  signal?: AbortSignal
): Promise<TranspileResult> {
  const trimmed = sourceCode.trim();
  if (!trimmed) {
    throw new Error('Please enter or paste strategy code before running a backtest.');
  }

  // 1. Direct native JS fast path (zero API calls)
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

  // 2. Deterministic content-hash cache lookup
  const hash = hashStrategySource(trimmed);
  const cached = getCachedTranspile(hash);
  if (cached) {
    return {
      compiledCode: cached.compiledCode,
      detectedLanguage: cached.detectedLanguage,
      requiredTimeframes: cached.requiredTimeframes,
      summary: cached.summary,
      fromCache: true,
      isNativeJs: false,
    };
  }

  // 3. Server-side Gemini API transpilation
  const response = await fetch('/api/transpile', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: trimmed }),
    signal,
  });

  const payload = (await response.json().catch(() => ({}))) as {
    compiledCode?: string;
    detectedLanguage?: string;
    requiredTimeframes?: string[];
    summary?: string;
    error?: string;
  };

  if (!response.ok) {
    throw new Error(payload.error || `Transpilation failed with HTTP ${response.status}.`);
  }

  if (!payload.compiledCode || typeof payload.compiledCode !== 'string') {
    throw new Error('Transpiler did not return executable JavaScript code.');
  }

  // Verify the transpiled code compiles cleanly before caching
  try {
    compileStrategyFunction(payload.compiledCode);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Transpiled JavaScript failed syntax validation: ${msg}`);
  }

  const tfSet = new Set<Timeframe>(extractReferencedTimeframes(payload.compiledCode));
  if (Array.isArray(payload.requiredTimeframes)) {
    for (const tf of payload.requiredTimeframes) {
      if (VALID_TF_SET.has(tf)) tfSet.add(tf as Timeframe);
    }
  }

  const record: CachedCompileRecord = {
    compiledCode: payload.compiledCode,
    detectedLanguage: payload.detectedLanguage || 'Transpiled Strategy',
    requiredTimeframes: Array.from(tfSet),
    summary: payload.summary || '',
    cachedAt: Date.now(),
  };

  setCachedTranspile(hash, record);

  return {
    compiledCode: record.compiledCode,
    detectedLanguage: record.detectedLanguage,
    requiredTimeframes: record.requiredTimeframes,
    summary: record.summary,
    fromCache: false,
    isNativeJs: false,
  };
}
