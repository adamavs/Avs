import type {
  BacktestConfig,
  BacktestMode,
  EntryPriorityMode,
  ExecutionMode,
  PortfolioAllocationMode,
  SplitMode,
  Timeframe,
} from '../types';
import { getDefaultDateRange } from './format';

export const CONFIG_STORAGE_KEY = 'spotbacktest:config:v1';
export const CODE_STORAGE_KEY = 'spotbacktest:code:v1';
export const EXECUTION_MODE_STORAGE_KEY = 'spotbacktest:executionMode:v1';
export const SERVER_URL_STORAGE_KEY = 'spotbacktest:serverUrl:v1';
export const ACTIVE_JOB_ID_STORAGE_KEY = 'spotbacktest:activeJobId:v1';

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const VALID_MODES = new Set<BacktestMode>(['single', 'portfolio']);
const VALID_EXECUTION_MODES = new Set<ExecutionMode>(['browser', 'server']);
const VALID_TIMEFRAMES = new Set<Timeframe>(['1m', '5m', '15m', '30m', '1h', '4h', '1d']);
const VALID_SPLIT_MODES = new Set<SplitMode>(['off', '70/30', '80/20', '60/40']);
const VALID_ALLOCATION_MODES = new Set<PortfolioAllocationMode>(['shared_pool', 'equal_weight']);
const VALID_ENTRY_PRIORITIES = new Set<EntryPriorityMode>([
  'trend_efficiency',
  'risk_adjusted',
  'relative_volume',
]);
const DATE_YYYY_MM_DD = /^\d{4}-\d{2}-\d{2}$/;
const JOB_ID_REGEX = /^[a-zA-Z0-9_-]{8,64}$/;

export const DEFAULT_PORTFOLIO_SYMBOLS = 'BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT';

export function createDefaultConfig(): BacktestConfig {
  const defaultRange = getDefaultDateRange(90);
  return {
    symbol: 'BTCUSDT',
    timeframe: '1h',
    startDate: defaultRange.startDate,
    endDate: defaultRange.endDate,
    initialCapital: 10000,
    feePct: 0.1,
    slippagePct: 0.05,
    splitMode: 'off',
    mode: 'single',
    portfolioSymbols: DEFAULT_PORTFOLIO_SYMBOLS,
    allocationMode: 'shared_pool',
    entryPriority: 'trend_efficiency',
    maxOpenPositions: 5,
    maxAllocationPct: 25,
  };
}

function getBrowserStorage(explicit?: StorageLike | null): StorageLike | null {
  if (explicit !== undefined) return explicit;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function isValidIsoDate(val: unknown): val is string {
  if (typeof val !== 'string' || !DATE_YYYY_MM_DD.test(val)) return false;
  return Number.isFinite(Date.parse(`${val}T00:00:00.000Z`));
}

/**
 * Validates and normalizes a custom backend Server URL.
 * Empty string means same-origin ("/api/...").
 * Non-empty values must use http:// or https://.
 */
export function sanitizeServerUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return '';
  }
}

/**
 * Validates and merges untrusted stored config JSON against safe defaults.
 * Any missing, corrupted, or out-of-type field gracefully falls back to `fallback`.
 */
export function sanitizeStoredConfig(raw: unknown, fallback: BacktestConfig): BacktestConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...fallback };
  }

  const obj = raw as Record<string, unknown>;

  const mode =
    typeof obj.mode === 'string' && VALID_MODES.has(obj.mode as BacktestMode)
      ? (obj.mode as BacktestMode)
      : fallback.mode;

  const symbol =
    typeof obj.symbol === 'string' && obj.symbol.trim().length > 0
      ? obj.symbol.trim().toUpperCase().slice(0, 32)
      : fallback.symbol;

  const portfolioSymbols =
    typeof obj.portfolioSymbols === 'string'
      ? obj.portfolioSymbols.toUpperCase().slice(0, 2000)
      : fallback.portfolioSymbols;

  const timeframe =
    typeof obj.timeframe === 'string' && VALID_TIMEFRAMES.has(obj.timeframe as Timeframe)
      ? (obj.timeframe as Timeframe)
      : fallback.timeframe;

  const startDate = isValidIsoDate(obj.startDate) ? obj.startDate : fallback.startDate;
  const endDate = isValidIsoDate(obj.endDate) ? obj.endDate : fallback.endDate;

  const initialCapital =
    typeof obj.initialCapital === 'number' &&
    Number.isFinite(obj.initialCapital) &&
    obj.initialCapital > 0
      ? obj.initialCapital
      : fallback.initialCapital;

  const feePct =
    typeof obj.feePct === 'number' && Number.isFinite(obj.feePct) && obj.feePct >= 0 && obj.feePct < 50
      ? obj.feePct
      : fallback.feePct;

  const slippagePct =
    typeof obj.slippagePct === 'number' &&
    Number.isFinite(obj.slippagePct) &&
    obj.slippagePct >= 0 &&
    obj.slippagePct < 50
      ? obj.slippagePct
      : fallback.slippagePct;

  const splitMode =
    typeof obj.splitMode === 'string' && VALID_SPLIT_MODES.has(obj.splitMode as SplitMode)
      ? (obj.splitMode as SplitMode)
      : fallback.splitMode;

  const allocationMode =
    typeof obj.allocationMode === 'string' &&
    VALID_ALLOCATION_MODES.has(obj.allocationMode as PortfolioAllocationMode)
      ? (obj.allocationMode as PortfolioAllocationMode)
      : fallback.allocationMode;

  const entryPriority =
    typeof obj.entryPriority === 'string' &&
    VALID_ENTRY_PRIORITIES.has(obj.entryPriority as EntryPriorityMode)
      ? (obj.entryPriority as EntryPriorityMode)
      : fallback.entryPriority;

  const maxOpenPositions =
    typeof obj.maxOpenPositions === 'number' &&
    Number.isFinite(obj.maxOpenPositions) &&
    obj.maxOpenPositions >= 1 &&
    obj.maxOpenPositions <= 50
      ? Math.floor(obj.maxOpenPositions)
      : fallback.maxOpenPositions;

  const maxAllocationPct =
    typeof obj.maxAllocationPct === 'number' &&
    Number.isFinite(obj.maxAllocationPct) &&
    obj.maxAllocationPct >= 5 &&
    obj.maxAllocationPct <= 100
      ? obj.maxAllocationPct
      : fallback.maxAllocationPct;

  return {
    symbol,
    timeframe,
    startDate,
    endDate,
    initialCapital,
    feePct,
    slippagePct,
    splitMode,
    mode,
    portfolioSymbols,
    allocationMode,
    entryPriority,
    maxOpenPositions,
    maxAllocationPct,
  };
}

export function loadStoredConfig(
  fallback: BacktestConfig = createDefaultConfig(),
  storage?: StorageLike | null
): BacktestConfig {
  const store = getBrowserStorage(storage);
  if (!store) return { ...fallback };

  try {
    const serialized = store.getItem(CONFIG_STORAGE_KEY);
    if (!serialized) return { ...fallback };
    const parsed: unknown = JSON.parse(serialized);
    return sanitizeStoredConfig(parsed, fallback);
  } catch {
    return { ...fallback };
  }
}

export function saveStoredConfig(
  config: BacktestConfig,
  storage?: StorageLike | null
): boolean {
  const store = getBrowserStorage(storage);
  if (!store) return false;

  try {
    const clean = sanitizeStoredConfig(config, createDefaultConfig());
    store.setItem(CONFIG_STORAGE_KEY, JSON.stringify(clean));
    return true;
  } catch {
    return false;
  }
}

export function loadStoredCode(storage?: StorageLike | null): string {
  const store = getBrowserStorage(storage);
  if (!store) return '';

  try {
    const raw = store.getItem(CODE_STORAGE_KEY);
    return typeof raw === 'string' ? raw : '';
  } catch {
    return '';
  }
}

export function saveStoredCode(code: string, storage?: StorageLike | null): boolean {
  const store = getBrowserStorage(storage);
  if (!store) return false;

  try {
    store.setItem(CODE_STORAGE_KEY, code);
    return true;
  } catch {
    return false;
  }
}

export function loadExecutionMode(storage?: StorageLike | null): ExecutionMode {
  const store = getBrowserStorage(storage);
  if (!store) return 'browser';

  try {
    const raw = store.getItem(EXECUTION_MODE_STORAGE_KEY);
    return raw && VALID_EXECUTION_MODES.has(raw as ExecutionMode)
      ? (raw as ExecutionMode)
      : 'browser';
  } catch {
    return 'browser';
  }
}

export function saveExecutionMode(mode: ExecutionMode, storage?: StorageLike | null): boolean {
  const store = getBrowserStorage(storage);
  if (!store) return false;

  try {
    const safeMode: ExecutionMode = VALID_EXECUTION_MODES.has(mode) ? mode : 'browser';
    store.setItem(EXECUTION_MODE_STORAGE_KEY, safeMode);
    return true;
  } catch {
    return false;
  }
}

export function loadServerUrl(storage?: StorageLike | null): string {
  const store = getBrowserStorage(storage);
  if (!store) return '';

  try {
    const raw = store.getItem(SERVER_URL_STORAGE_KEY);
    return sanitizeServerUrl(raw);
  } catch {
    return '';
  }
}

export function saveServerUrl(serverUrl: string, storage?: StorageLike | null): boolean {
  const store = getBrowserStorage(storage);
  if (!store) return false;

  try {
    const clean = sanitizeServerUrl(serverUrl);
    if (!clean) {
      store.removeItem(SERVER_URL_STORAGE_KEY);
    } else {
      store.setItem(SERVER_URL_STORAGE_KEY, clean);
    }
    return true;
  } catch {
    return false;
  }
}

export function loadActiveJobId(storage?: StorageLike | null): string | null {
  const store = getBrowserStorage(storage);
  if (!store) return null;

  try {
    const raw = store.getItem(ACTIVE_JOB_ID_STORAGE_KEY);
    return raw && JOB_ID_REGEX.test(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function saveActiveJobId(jobId: string | null, storage?: StorageLike | null): boolean {
  const store = getBrowserStorage(storage);
  if (!store) return false;

  try {
    if (!jobId || !JOB_ID_REGEX.test(jobId)) {
      store.removeItem(ACTIVE_JOB_ID_STORAGE_KEY);
    } else {
      store.setItem(ACTIVE_JOB_ID_STORAGE_KEY, jobId);
    }
    return true;
  } catch {
    return false;
  }
}

export function clearStoredState(storage?: StorageLike | null): boolean {
  const store = getBrowserStorage(storage);
  if (!store) return false;

  try {
    store.removeItem(CONFIG_STORAGE_KEY);
    store.removeItem(CODE_STORAGE_KEY);
    store.removeItem(EXECUTION_MODE_STORAGE_KEY);
    store.removeItem(SERVER_URL_STORAGE_KEY);
    store.removeItem(ACTIVE_JOB_ID_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

