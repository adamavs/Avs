import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clearMarketDataCaches } from '../binanceApi';
import type { BacktestConfig, Candle, PortfolioBacktestResult } from '../types';
import { buildSafeCacheFilePath, createDiskKlineCache } from './klineDiskCache';
import { ServerJobManager } from './jobManager';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function generateSyntheticBinanceKlines(
  startMs: number,
  count: number,
  stepMs: number,
  basePrice: number
): unknown[][] {
  const rows: unknown[][] = [];
  for (let i = 0; i < count; i++) {
    const openTime = startMs + i * stepMs;
    const closeTime = openTime + stepMs - 1;
    // Smooth sine-wave price action that produces deterministic EMA crossovers
    const wave = Math.sin(i / 4) * (basePrice * 0.04) + (i * basePrice * 0.0005);
    const open = Number((basePrice + wave).toFixed(2));
    const close = Number((basePrice + wave + Math.cos(i / 3) * (basePrice * 0.01)).toFixed(2));
    const high = Number((Math.max(open, close) * 1.008).toFixed(2));
    const low = Number((Math.min(open, close) * 0.992).toFixed(2));
    const volume = 120 + (i % 15) * 10;
    rows.push([
      openTime,
      String(open),
      String(high),
      String(low),
      String(close),
      String(volume),
      closeTime,
      String(volume * close),
      100,
      '0',
      '0',
      '0',
    ]);
  }
  return rows;
}

const SAMPLE_NATIVE_STRATEGY = `
function onCandle(ctx) {
  const fast = ctx.cached('ema_5', (s) => ctx.ind.EMA(s.closes, 5));
  const slow = ctx.cached('ema_12', (s) => ctx.ind.EMA(s.closes, 12));
  const i = ctx.i;
  if (Number.isNaN(fast[i]) || Number.isNaN(slow[i])) return;
  if (!ctx.position.isOpen && ctx.ind.Crossover(fast, slow, i)) {
    ctx.buy({ stopLossPct: 4, takeProfitPct: 10 });
  } else if (ctx.position.isOpen && ctx.ind.Crossunder(fast, slow, i)) {
    ctx.sell();
  }
}
`;

function createMockBinanceFetch(counts: { klineRequests: number }) {
  const stepMs = 86_400_000; // 1d
  const startMs = Date.UTC(2025, 0, 1);
  const basePrices: Record<string, number> = {
    BTCUSDT: 90000,
    ETHUSDT: 3200,
    SOLUSDT: 180,
  };

  return async (input: string | URL | Request): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(urlStr);

    if (url.pathname.endsWith('/api/v3/exchangeInfo')) {
      const sym = (url.searchParams.get('symbol') || 'BTCUSDT').toUpperCase();
      const body = {
        symbols: [
          {
            symbol: sym,
            status: 'TRADING',
            baseAsset: sym.replace(/USDT$/, ''),
            quoteAsset: 'USDT',
            filters: [
              { filterType: 'LOT_SIZE', stepSize: '0.0001', minQty: '0.0001' },
              { filterType: 'PRICE_FILTER', tickSize: '0.01' },
              { filterType: 'NOTIONAL', minNotional: '10' },
            ],
          },
        ],
      };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.pathname.endsWith('/api/v3/klines')) {
      counts.klineRequests += 1;
      const sym = (url.searchParams.get('symbol') || 'BTCUSDT').toUpperCase();
      const reqStart = Number(url.searchParams.get('startTime') || startMs);
      const reqEnd = Number(url.searchParams.get('endTime') || startMs + 60 * stepMs);
      const all = generateSyntheticBinanceKlines(startMs, 90, stepMs, basePrices[sym] ?? 100);
      const filtered = all.filter((row) => {
        const ot = Number(row[0]);
        return ot >= reqStart && ot <= reqEnd;
      });
      return new Response(JSON.stringify(filtered), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ msg: 'Not Found' }), { status: 404 });
  };
}

test('disk kline cache confines paths safely and round-trips candle arrays', () => {
  const tmpDir = makeTempDir('spotbacktest-cache-');
  try {
    const cacheDir = path.join(tmpDir, 'kline-cache');
    const safePath = buildSafeCacheFilePath(cacheDir, '../../etc/passwd');
    assert.ok(safePath.startsWith(path.resolve(cacheDir) + path.sep));
    assert.ok(!safePath.includes('..'));

    const cache = createDiskKlineCache(cacheDir);
    const candles: Candle[] = [
      {
        time: 1735689600,
        openTime: 1735689600000,
        closeTime: 1735775999999,
        open: 100,
        high: 110,
        low: 95,
        close: 105,
        volume: 500,
      },
    ];
    cache.set('BTCUSDT|1d|2025-01-01|2025-03-01|base', candles);
    const loaded = cache.get('BTCUSDT|1d|2025-01-01|2025-03-01|base');
    assert.deepEqual(loaded, candles);

    // Corrupt file should gracefully return null
    fs.writeFileSync(safePath, '{corrupted json', 'utf8');
    assert.equal(cache.get('../../etc/passwd'), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ServerJobManager validates inputs and rejects invalid job IDs', () => {
  const tmpDir = makeTempDir('spotbacktest-jobs-val-');
  try {
    const manager = new ServerJobManager({ dataDir: tmpDir });
    assert.throws(() => manager.createJob(null, SAMPLE_NATIVE_STRATEGY), /Backtest configuration/);
    assert.throws(() => manager.createJob({ symbol: 'BTCUSDT' }, '   '), /Strategy code/);
    assert.throws(() => manager.getJob('../evil'), /Invalid job ID/);
    assert.throws(() => manager.deleteJob('bad/id'), /Invalid job ID/);
    assert.equal(manager.getJob('job_nonexistent123'), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ServerJobManager runs single-asset job, caches klines on disk, and survives restart', async () => {
  const tmpDir = makeTempDir('spotbacktest-jobs-single-');
  const origFetch = globalThis.fetch;
  const counts = { klineRequests: 0 };
  clearMarketDataCaches();
  globalThis.fetch = createMockBinanceFetch(counts) as typeof fetch;

  try {
    const manager = new ServerJobManager({ dataDir: tmpDir });
    const config: BacktestConfig = {
      symbol: 'BTCUSDT',
      timeframe: '1d',
      startDate: '2025-01-01',
      endDate: '2025-03-20',
      initialCapital: 10000,
      feePct: 0.1,
      slippagePct: 0.05,
      splitMode: 'off',
      mode: 'single',
    };

    const { jobId } = manager.createJob(config, SAMPLE_NATIVE_STRATEGY);
    await manager.waitForIdle();

    const detail = manager.getJob(jobId);
    assert.ok(detail);
    assert.equal(detail.status, 'completed');
    assert.equal(detail.progressPct, 100);
    assert.ok(detail.result && !('kind' in detail.result));
    assert.ok(detail.summaryMetrics);
    assert.ok(counts.klineRequests >= 1);

    // Clear in-memory kline cache and restart manager from same dataDir
    clearMarketDataCaches();
    const klineCountBeforeSecondRun = counts.klineRequests;

    const restartedManager = new ServerJobManager({ dataDir: tmpDir });
    const restoredList = restartedManager.listJobs(20);
    assert.equal(restoredList.length, 1);
    assert.equal(restoredList[0].id, jobId);
    assert.equal(restoredList[0].status, 'completed');

    // Run same range again -> should hit disk kline cache without any new Binance klines HTTP fetch!
    const { jobId: jobId2 } = restartedManager.createJob(config, SAMPLE_NATIVE_STRATEGY);
    await restartedManager.waitForIdle();
    const detail2 = restartedManager.getJob(jobId2);
    assert.equal(detail2?.status, 'completed');
    assert.equal(counts.klineRequests, klineCountBeforeSecondRun);
  } finally {
    globalThis.fetch = origFetch;
    clearMarketDataCaches();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ServerJobManager runs portfolio IS/OOS job with lazy symbol charts and deletes cleanly', async () => {
  const tmpDir = makeTempDir('spotbacktest-jobs-port-');
  const origFetch = globalThis.fetch;
  const counts = { klineRequests: 0 };
  clearMarketDataCaches();
  globalThis.fetch = createMockBinanceFetch(counts) as typeof fetch;

  try {
    const manager = new ServerJobManager({ dataDir: tmpDir });
    const config: BacktestConfig = {
      symbol: 'BTCUSDT',
      timeframe: '1d',
      startDate: '2025-01-01',
      endDate: '2025-03-20',
      initialCapital: 10000,
      feePct: 0.1,
      slippagePct: 0.05,
      splitMode: '70/30',
      mode: 'portfolio',
      portfolioSymbols: 'BTCUSDT, ETHUSDT, SOLUSDT',
      allocationMode: 'shared_pool',
      entryPriority: 'trend_efficiency',
      maxOpenPositions: 3,
      maxAllocationPct: 35,
    };

    const { jobId } = manager.createJob(config, SAMPLE_NATIVE_STRATEGY);
    await manager.waitForIdle();

    const detail = manager.getJob(jobId);
    assert.ok(detail);
    assert.equal(detail.status, 'completed');
    assert.ok(detail.result && 'kind' in detail.result && detail.result.kind === 'portfolio');
    const portResult = detail.result as PortfolioBacktestResult;
    assert.equal(portResult.symbolChartsLazy, true);
    // Compact payload should strip raw candles in symbolCharts
    assert.equal(portResult.symbolCharts.BTCUSDT.candles.length, 0);
    assert.ok(portResult.split);

    // On-demand chart endpoint returns full, inSample, and outOfSample candles
    const fullEth = manager.getJobSymbolChart(jobId, 'ETHUSDT', 'full');
    const isEth = manager.getJobSymbolChart(jobId, 'ETHUSDT', 'inSample');
    const oosEth = manager.getJobSymbolChart(jobId, 'ETHUSDT', 'outOfSample');
    assert.ok(fullEth && fullEth.candles.length > 30);
    assert.ok(isEth && isEth.candles.length > 0 && isEth.candles.length < fullEth.candles.length);
    assert.ok(oosEth && oosEth.candles.length > 0);

    // Delete job removes both JSON and chart folder
    const deleted = manager.deleteJob(jobId);
    assert.equal(deleted, true);
    assert.equal(manager.getJob(jobId), null);
    assert.equal(manager.listJobs(20).length, 0);
  } finally {
    globalThis.fetch = origFetch;
    clearMarketDataCaches();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ServerJobManager isolates broken strategy errors without crashing the queue', async () => {
  const tmpDir = makeTempDir('spotbacktest-jobs-err-');
  const origFetch = globalThis.fetch;
  const counts = { klineRequests: 0 };
  clearMarketDataCaches();
  globalThis.fetch = createMockBinanceFetch(counts) as typeof fetch;

  try {
    const manager = new ServerJobManager({ dataDir: tmpDir });
    const config: BacktestConfig = {
      symbol: 'BTCUSDT',
      timeframe: '1d',
      startDate: '2025-01-01',
      endDate: '2025-03-10',
      initialCapital: 10000,
      feePct: 0.1,
      slippagePct: 0.05,
      splitMode: 'off',
      mode: 'single',
    };

    const brokenStrategy = `
      function onCandle(ctx) {
        if (ctx.i === 5) throw new Error('Intentional user strategy explosion');
      }
    `;

    const { jobId: badJobId } = manager.createJob(config, brokenStrategy);
    const { jobId: goodJobId } = manager.createJob(config, SAMPLE_NATIVE_STRATEGY);
    await manager.waitForIdle();

    const badJob = manager.getJob(badJobId);
    const goodJob = manager.getJob(goodJobId);
    assert.equal(badJob?.status, 'failed');
    assert.match(badJob?.error ?? '', /Intentional user strategy explosion/);
    assert.equal(goodJob?.status, 'completed');
  } finally {
    globalThis.fetch = origFetch;
    clearMarketDataCaches();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ServerJobManager marks interrupted running jobs as failed on restart', () => {
  const tmpDir = makeTempDir('spotbacktest-jobs-reconcile-');
  try {
    const jobsDir = path.join(tmpDir, 'jobs');
    fs.mkdirSync(jobsDir, { recursive: true });
    const stalledIndex = [
      {
        id: 'job_stalled_001',
        status: 'running',
        progressText: 'Fetching 5/10 symbols...',
        progressPct: 45,
        createdAt: Date.now() - 10_000,
        startedAt: Date.now() - 9_000,
        finishedAt: null,
        error: null,
        summaryMetrics: null,
        configPreview: {
          mode: 'single',
          symbol: 'BTCUSDT',
          timeframe: '1h',
          startDate: '2025-01-01',
          endDate: '2025-02-01',
          initialCapital: 10000,
          splitMode: 'off',
        },
      },
    ];
    fs.writeFileSync(path.join(jobsDir, 'index.json'), JSON.stringify(stalledIndex), 'utf8');

    const manager = new ServerJobManager({ dataDir: tmpDir });
    const list = manager.listJobs(20);
    assert.equal(list.length, 1);
    assert.equal(list[0].status, 'failed');
    assert.match(list[0].error ?? '', /restarted/i);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
