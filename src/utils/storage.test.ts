import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearStoredState,
  CODE_STORAGE_KEY,
  CONFIG_STORAGE_KEY,
  createDefaultConfig,
  loadStoredCode,
  loadStoredConfig,
  sanitizeStoredConfig,
  saveStoredCode,
  saveStoredConfig,
  type StorageLike,
} from './storage';
import type { BacktestConfig } from '../types';

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };
}

test('saveStoredConfig / loadStoredConfig and saveStoredCode / loadStoredCode round-trip every field', () => {
  const mem = createMemoryStorage();
  const custom: BacktestConfig = {
    mode: 'portfolio',
    symbol: 'SOLUSDT',
    portfolioSymbols: 'BTCUSDT, ETHUSDT, SOLUSDT, AVAXUSDT',
    timeframe: '4h',
    startDate: '2025-11-01',
    endDate: '2026-02-15',
    initialCapital: 25000,
    feePct: 0.075,
    slippagePct: 0.02,
    splitMode: '70/30',
    allocationMode: 'shared_pool',
    entryPriority: 'risk_adjusted',
    maxOpenPositions: 12,
    maxAllocationPct: 20,
  };
  const strategyCode = 'function onCandle(ctx) { if (ctx.i === 5) ctx.buy(); }';

  assert.equal(saveStoredConfig(custom, mem), true);
  assert.equal(saveStoredCode(strategyCode, mem), true);

  const restoredConfig = loadStoredConfig(createDefaultConfig(), mem);
  assert.deepEqual(restoredConfig, custom);
  assert.equal(loadStoredCode(mem), strategyCode);

  // Resetting clears both keys and restores defaults cleanly
  assert.equal(clearStoredState(mem), true);
  assert.equal(mem.store.has(CONFIG_STORAGE_KEY), false);
  assert.equal(mem.store.has(CODE_STORAGE_KEY), false);
  assert.equal(loadStoredCode(mem), '');
  const defaults = createDefaultConfig();
  assert.deepEqual(loadStoredConfig(defaults, mem), defaults);
});

test('sanitizeStoredConfig and loadStoredConfig recover safely from malformed JSON and out-of-range values', () => {
  const mem = createMemoryStorage();
  const fallback = createDefaultConfig();

  // Corrupt JSON string
  mem.store.set(CONFIG_STORAGE_KEY, '{not-valid-json');
  assert.deepEqual(loadStoredConfig(fallback, mem), fallback);

  // Partially valid payload with corrupted/out-of-range fields
  const partial = sanitizeStoredConfig(
    {
      mode: 'invalid_mode',
      symbol: 'ethusdt',
      timeframe: '99m',
      startDate: 'not-a-date',
      endDate: '2026-01-15',
      initialCapital: -500,
      feePct: 0.08,
      slippagePct: NaN,
      splitMode: '80/20',
      allocationMode: 'equal_weight',
      entryPriority: 'bogus',
      maxOpenPositions: 999,
      maxAllocationPct: 2,
    },
    fallback
  );

  assert.equal(partial.mode, fallback.mode);
  assert.equal(partial.symbol, 'ETHUSDT');
  assert.equal(partial.timeframe, fallback.timeframe);
  assert.equal(partial.startDate, fallback.startDate);
  assert.equal(partial.endDate, '2026-01-15');
  assert.equal(partial.initialCapital, fallback.initialCapital);
  assert.equal(partial.feePct, 0.08);
  assert.equal(partial.slippagePct, fallback.slippagePct);
  assert.equal(partial.splitMode, '80/20');
  assert.equal(partial.allocationMode, 'equal_weight');
  assert.equal(partial.entryPriority, fallback.entryPriority);
  assert.equal(partial.maxOpenPositions, fallback.maxOpenPositions);
  assert.equal(partial.maxAllocationPct, fallback.maxAllocationPct);
});

test('storage helpers handle throwing Storage implementations (private mode / quota errors) without throwing', () => {
  const throwingStorage: StorageLike = {
    getItem: () => {
      throw new Error('SecurityError: storage denied');
    },
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
    removeItem: () => {
      throw new Error('SecurityError: storage denied');
    },
  };

  const defaults = createDefaultConfig();
  assert.deepEqual(loadStoredConfig(defaults, throwingStorage), defaults);
  assert.equal(loadStoredCode(throwingStorage), '');
  assert.equal(saveStoredConfig(defaults, throwingStorage), false);
  assert.equal(saveStoredCode('function onCandle() {}', throwingStorage), false);
  assert.equal(clearStoredState(throwingStorage), false);
});
