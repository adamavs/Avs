import fs from 'node:fs';
import path from 'node:path';
import type { ExternalKlineCache } from '../binanceApi';
import type { Candle } from '../types';

/**
 * Converts a cache key like `base|BTCUSDT|15m|2025-01-01|2025-06-01` into a strictly
 * alphanumeric/safe filename confined inside `baseDir`.
 */
export function buildSafeCacheFilePath(baseDir: string, cacheKey: string): string {
  const safeName = cacheKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 140);
  if (!safeName || safeName === '.' || safeName === '..') {
    throw new Error('Invalid kline cache key.');
  }
  const absBase = path.resolve(baseDir);
  const resolved = path.resolve(absBase, `${safeName}.json`);
  if (!resolved.startsWith(absBase + path.sep)) {
    throw new Error('Resolved cache path escapes base directory.');
  }
  return resolved;
}

function isValidCandleArray(val: unknown): val is Candle[] {
  if (!Array.isArray(val)) return false;
  if (val.length === 0) return true;
  const first = val[0] as Record<string, unknown>;
  return (
    typeof first === 'object' &&
    first !== null &&
    typeof first.time === 'number' &&
    typeof first.openTime === 'number' &&
    typeof first.closeTime === 'number' &&
    typeof first.open === 'number' &&
    typeof first.high === 'number' &&
    typeof first.low === 'number' &&
    typeof first.close === 'number' &&
    typeof first.volume === 'number'
  );
}

/**
 * Creates a filesystem-backed kline cache rooted at `./data/kline-cache/` (or custom dir for tests).
 * Uses atomic temp-file renames and strict path confinement.
 */
export function createDiskKlineCache(baseDir: string): ExternalKlineCache {
  const absBase = path.resolve(baseDir);
  fs.mkdirSync(absBase, { recursive: true });

  return {
    has(cacheKey: string): boolean {
      try {
        const filePath = buildSafeCacheFilePath(absBase, cacheKey);
        return fs.existsSync(filePath);
      } catch {
        return false;
      }
    },

    get(cacheKey: string): Candle[] | null {
      try {
        const filePath = buildSafeCacheFilePath(absBase, cacheKey);
        if (!fs.existsSync(filePath)) return null;
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed: unknown = JSON.parse(raw);
        if (!isValidCandleArray(parsed)) return null;
        return parsed;
      } catch {
        return null;
      }
    },

    set(cacheKey: string, candles: Candle[]): void {
      try {
        fs.mkdirSync(absBase, { recursive: true });
        const filePath = buildSafeCacheFilePath(absBase, cacheKey);
        const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmpPath, JSON.stringify(candles), 'utf8');
        fs.renameSync(tmpPath, filePath);
      } catch {
        // Disk cache failures are non-fatal; live data was already fetched
      }
    },
  };
}
