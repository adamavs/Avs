import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, Type } from '@google/genai';
import { ServerJobManager } from './src/server/jobManager';
import type { SplitViewMode, Timeframe } from './src/types';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

const VALID_TIMEFRAMES = new Set<Timeframe>(['1m', '5m', '15m', '30m', '1h', '4h', '1d']);
const VALID_CHART_VIEWS = new Set<SplitViewMode>(['full', 'inSample', 'outOfSample']);
const MAX_CODE_CHARS = 100_000;

function createGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

const TRANSPILER_SYSTEM_INSTRUCTION = `You are a deterministic quantitative trading strategy compiler for a Binance Spot (Long-Only, No Leverage, Zero Look-Ahead) backtesting engine.

Your sole job is to translate user-provided strategy code (Pine Script v4/v5, Python / pandas / Backtrader / Freqtrade / TA-Lib, MQL4/5, non-standard JavaScript, or structured trading rules) into an EXACT, deterministic JavaScript function with the signature:

function onCandle(ctx) {
  // ...
}

CRITICAL FIDELITY RULES:
1. STRICTLY PRESERVE every single indicator parameter, period, threshold, entry condition, exit condition, position sizing rule, stop loss, take profit, trailing stop, and pyramiding rule from the user's code.
2. NEVER invent extra filters, trend filters, cooldowns, or risk rules that were not in the user's source code.
3. NEVER use look-ahead indexing (only read up to current index ctx.i).
4. Spot-Only (Long-Only): If the original strategy mentions shorts, ignore short entries (or treat short entry signals as closing an existing long position ONLY if the original strategy reverses/closes longs on short signals, such as Pine Script strategy.entry("Short", strategy.short) which closes an open long in TradingView).
5. Output pure valid JavaScript (ES2022) with NO TypeScript type annotations, NO import/export statements, NO markdown code fences inside compiledCode.

AVAILABLE ENGINE API ON \`ctx\` (passed on every closed candle \`i\`):
- \`ctx.i\`: current zero-based closed candle index (integer)
- \`ctx.candle\`: current closed candle \`{ time, openTime, closeTime, open, high, low, close, volume }\`
- \`ctx.candles\`: array-like view of closed candles from index \`0\` to \`ctx.i\` (length is \`ctx.i + 1\`)
- \`ctx.open\`, \`ctx.high\`, \`ctx.low\`, \`ctx.close\`, \`ctx.volume\`: current candle numbers
- \`ctx.opens\`, \`ctx.highs\`, \`ctx.lows\`, \`ctx.closes\`, \`ctx.volumes\`: numeric arrays of closed values from \`0\` to \`ctx.i\`
- \`ctx.state\`: persistent plain JS object \`{}\` preserved across all candles (use it to cache precomputed indicator series on \`ctx.i === 0\` or store custom state/counters!)
- \`ctx.position\`: \`{ isOpen: boolean, qty: number, avgEntryPrice: number, entryIndex: number, entryTime: number, unrealizedPnl: number, stopLoss: number | null, takeProfit: number | null, trailingStopPct: number | null, trailingStopOffset: number | null, entriesCount: number }\`
- \`ctx.cash\`: available USDT cash balance
- \`ctx.equity\`: total account equity (\`cash + position.qty * close\`)
- \`ctx.initialCapital\`: starting USDT balance
- \`ctx.timeframe\`: base timeframe string (e.g. "1h")
- \`ctx.symbol\`: symbol string (e.g. "BTCUSDT")

ORDER METHODS (evaluated at bar i close, filled at bar i+1 open):
- \`ctx.buy(options?)\`: submits a Spot market Buy order for next bar's Open.
  Optional \`options\` object:
  - \`cashPct\`: number (0-100, default 100 if no other sizing provided)
  - \`equityPct\`: number (0-100)
  - \`usdtAmount\`: number (fixed USDT spend)
  - \`qty\`: number (fixed base asset quantity)
  - \`stopLoss\`: number (absolute price level)
  - \`takeProfit\`: number (absolute price level)
  - \`stopLossPct\`: number (percentage below entry price, e.g. 2 means 2% stop loss)
  - \`takeProfitPct\`: number (percentage above entry price, e.g. 5 means 5% take profit)
  - \`trailingStopPct\`: number (percentage trail from highest high since entry, e.g. 3 means 3% trail)
  - \`trailingStopOffset\`: number (absolute price distance trail from highest high since entry)
  - \`allowPyramid\`: boolean (default false; set true ONLY if strategy explicitly pyramids)
  - \`maxPyramids\`: number (max total entries if pyramiding)
- \`ctx.sell(options?)\`: submits a Spot market Sell order for next bar's Open.
  Optional \`options\` object:
  - \`pct\`: number (0-100 of held position, default 100)
  - \`qty\`: number (base asset quantity to sell)
  - \`reason\`: string (optional label, default "Signal")
- \`ctx.setStopLoss(priceOrNull)\`: updates active stop loss price for open position
- \`ctx.setTakeProfit(priceOrNull)\`: updates active take profit price for open position
- \`ctx.setTrailingStop(pctOrNull, offsetOrNull?)\`: updates trailing stop for open position

BUILT-IN DETERMINISTIC INDICATOR LIBRARY ON \`ctx.ind\` (PRECOMPUTE ON FULL SERIES OR CALL WITH CACHED SERIES):
IMPORTANT PERFORMANCE PATTERN:
Inside \`onCandle(ctx)\`, DO NOT recompute full-array indicators from scratch on every single candle O(N^2) if the dataset has 10,000+ candles! Instead, use \`ctx.cached(key, fn)\` which computes an indicator ONCE on the full causal series and returns the cached value/array cleanly (causal indicators at index \`i\` depend strictly on bars \`0..i\`):
Example:
\`\`\`js
function onCandle(ctx) {
  const fast = ctx.cached('ema_9', (s) => ctx.ind.EMA(s.closes, 9));
  const slow = ctx.cached('ema_21', (s) => ctx.ind.EMA(s.closes, 21));
  const rsi = ctx.cached('rsi_14', (s) => ctx.ind.RSI(s.closes, 14));
  const i = ctx.i;
  if (Number.isNaN(fast[i]) || Number.isNaN(slow[i]) || Number.isNaN(rsi[i])) return;
  if (!ctx.position.isOpen && ctx.ind.Crossover(fast, slow, i) && rsi[i] < 70) {
    ctx.buy({ stopLossPct: 2, takeProfitPct: 6 });
  } else if (ctx.position.isOpen && ctx.ind.Crossunder(fast, slow, i)) {
    ctx.sell();
  }
}
\`\`\`
In \`ctx.cached(key, (s) => ...)\`, \`s\` has \`{ candles, opens, highs, lows, closes, volumes }\` for the base timeframe.

EXACT SIGNATURES OF \`ctx.ind\`:
- \`ctx.ind.SMA(source, length)\` -> \`number[]\`
- \`ctx.ind.EMA(source, length)\` -> \`number[]\`
- \`ctx.ind.RMA(source, length)\` -> \`number[]\`
- \`ctx.ind.WMA(source, length)\` -> \`number[]\`
- \`ctx.ind.RSI(source, length)\` -> \`number[]\`
- \`ctx.ind.MACD(source, fast=12, slow=26, signal=9)\` -> \`{ macd: number[], signal: number[], histogram: number[] }\`
- \`ctx.ind.ATR(candles, length=14)\` -> \`number[]\`
- \`ctx.ind.BollingerBands(source, length=20, mult=2)\` -> \`{ upper: number[], middle: number[], lower: number[] }\`
- \`ctx.ind.VWAP(candles)\` -> \`number[]\`
- \`ctx.ind.SuperTrend(candles, period=10, multiplier=3)\` -> \`{ supertrend: number[], direction: number[] }\` (direction is 1 for bullish/uptrend, -1 for bearish/downtrend)
- \`ctx.ind.Stochastic(candles, kLength=14, kSmooth=1, dSmooth=3)\` -> \`{ k: number[], d: number[] }\`
- \`ctx.ind.ADX(candles, diLength=14, adxSmoothing=14)\` -> \`{ adx: number[], plusDI: number[], minusDI: number[] }\`
- \`ctx.ind.Highest(source, length)\` -> \`number[]\`
- \`ctx.ind.Lowest(source, length)\` -> \`number[]\`
- \`ctx.ind.Crossover(seriesA, seriesB, index)\` -> \`boolean\` (true when seriesA[index-1] <= seriesB[index-1] && seriesA[index] > seriesB[index])
- \`ctx.ind.Crossunder(seriesA, seriesB, index)\` -> \`boolean\` (true when seriesA[index-1] >= seriesB[index-1] && seriesA[index] < seriesB[index])

MULTI-TIMEFRAME (MTF) API (Strictly non-repainting — only closed HTF bars):
If the strategy references a higher timeframe (valid Binance Spot timeframes: "1m", "5m", "15m", "30m", "1h", "4h", "1d"):
- Include that timeframe in the JSON field \`requiredTimeframes\`.
- Access strictly closed higher-timeframe data via \`ctx.mtf(tf)\`, which returns \`null\` if no HTF bar has closed yet, or:
  \`{ index: number, candle: Candle, candles: Candle[], opens: number[], highs: number[], lows: number[], closes: number[], volumes: number[], cached: (key, (s) => result) => result }\`
- Example:
\`\`\`js
const htf = ctx.mtf('4h');
if (!htf) return;
const htfEma200 = htf.cached('ema_200', (s) => ctx.ind.EMA(s.closes, 200));
const trendUp = htf.candle.close > htfEma200[htf.index];
\`\`\`

Always check for \`Number.isNaN(...)\` during indicator warm-up periods before generating Buy/Sell signals.`;

class HttpStatusError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message);
    this.name = 'HttpStatusError';
  }
}

async function transpileStrategyWithGemini(
  code: string,
  signal?: AbortSignal
): Promise<{
  compiledCode: string;
  detectedLanguage: string;
  requiredTimeframes: Timeframe[];
  summary: string;
}> {
  if (typeof code !== 'string' || code.trim().length === 0) {
    throw new HttpStatusError(400, 'Strategy code is required and must be a non-empty string.');
  }
  if (code.length > MAX_CODE_CHARS) {
    throw new HttpStatusError(
      400,
      `Strategy code exceeds the maximum limit of ${MAX_CODE_CHARS.toLocaleString()} characters.`
    );
  }
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const ai = createGeminiClient();
  if (!ai) {
    throw new HttpStatusError(
      503,
      'GEMINI_API_KEY is not configured on the server. Configure it in Settings > Secrets, or paste native JavaScript conforming to onCandle(ctx).'
    );
  }

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `Transpile the following trading strategy into an exact deterministic JavaScript onCandle(ctx) function for the Binance Spot backtester:\n\n\`\`\`\n${code}\n\`\`\``,
    config: {
      systemInstruction: TRANSPILER_SYSTEM_INSTRUCTION,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          compiledCode: {
            type: Type.STRING,
            description:
              'Pure executable JavaScript defining function onCandle(ctx) { ... } with no markdown fences and no TypeScript syntax.',
          },
          detectedLanguage: {
            type: Type.STRING,
            description:
              'Detected source language or framework, e.g. "Pine Script v5", "Python", "MQL5", "JavaScript", or "Custom Rules".',
          },
          requiredTimeframes: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description:
              'Higher Binance Spot timeframes explicitly referenced by the strategy (from 1m, 5m, 15m, 30m, 1h, 4h, 1d). Empty array if single-timeframe.',
          },
          summary: {
            type: Type.STRING,
            description:
              'One concise factual sentence describing the exact entry, exit, and risk rules transpiled.',
          },
        },
        required: ['compiledCode', 'detectedLanguage', 'requiredTimeframes', 'summary'],
      },
    },
  });

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const rawText = (response.text ?? '').trim();
  if (!rawText) {
    throw new HttpStatusError(502, 'Transpiler returned an empty response.');
  }

  let parsed: {
    compiledCode?: unknown;
    detectedLanguage?: unknown;
    requiredTimeframes?: unknown;
    summary?: unknown;
  };
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new HttpStatusError(502, 'Transpiler returned malformed JSON output.');
  }

  if (typeof parsed.compiledCode !== 'string' || !parsed.compiledCode.trim()) {
    throw new HttpStatusError(502, 'Transpiler did not produce valid compiled JavaScript.');
  }

  const cleanedCode = parsed.compiledCode
    .trim()
    .replace(/^```(?:javascript|js)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const requiredTimeframes: Timeframe[] = Array.isArray(parsed.requiredTimeframes)
    ? Array.from(
        new Set(
          parsed.requiredTimeframes.filter(
            (tf): tf is Timeframe => typeof tf === 'string' && VALID_TIMEFRAMES.has(tf as Timeframe)
          )
        )
      )
    : [];

  return {
    compiledCode: cleanedCode,
    detectedLanguage:
      typeof parsed.detectedLanguage === 'string' ? parsed.detectedLanguage : 'Strategy',
    requiredTimeframes,
    summary: typeof parsed.summary === 'string' ? parsed.summary : '',
  };
}

function isValidationMessage(msg: string): boolean {
  return (
    msg.includes('Invalid job ID') ||
    msg.includes('Invalid symbol') ||
    msg.includes('Strategy code') ||
    msg.includes('Backtest configuration') ||
    msg.includes('Config object') ||
    msg.includes('Portfolio Mode') ||
    msg.includes('Max Open Positions') ||
    msg.includes('Max Allocation') ||
    msg.includes('Initial Capital') ||
    msg.includes('Spot Fee') ||
    msg.includes('Slippage') ||
    msg.includes('Timeframe') ||
    msg.includes('Date') ||
    msg.includes('escapes base directory')
  );
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '512kb' }));

  // CORS headers for /api/* so the GitHub Pages PWA (/Avs/) can also communicate with this VPS backend
  app.use('/api', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    return next();
  });

  const jobManager = new ServerJobManager({
    dataDir: path.resolve(__dirname, 'data'),
    transpileStrategy: transpileStrategyWithGemini,
    maxConcurrentJobs: 2,
  });

  app.get('/api/health', (_req, res) => {
    res.json(jobManager.getHealth());
  });

  app.post('/api/jobs', (req, res) => {
    try {
      const { config, code } = req.body ?? {};
      const created = jobManager.createJob(config, code);
      return res.status(202).json(created);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Invalid backtest job request.';
      const status = isValidationMessage(message) ? 400 : 500;
      return res.status(status).json({ error: message });
    }
  });

  app.get('/api/jobs', (req, res) => {
    const rawLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 20;
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(50, Math.floor(rawLimit))) : 20;
    return res.json({ jobs: jobManager.listJobs(limit) });
  });

  app.get('/api/jobs/:id', (req, res) => {
    try {
      const detail = jobManager.getJob(req.params.id);
      if (!detail) {
        return res.status(404).json({ error: 'Job not found.' });
      }
      return res.json(detail);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to load job.';
      return res.status(isValidationMessage(message) ? 400 : 500).json({ error: message });
    }
  });

  app.get('/api/jobs/:id/chart/:symbol', (req, res) => {
    try {
      const rawView = typeof req.query.view === 'string' ? req.query.view : 'full';
      if (!VALID_CHART_VIEWS.has(rawView as SplitViewMode)) {
        return res
          .status(400)
          .json({ error: 'Invalid view parameter. Expected full, inSample, or outOfSample.' });
      }
      const chart = jobManager.getJobSymbolChart(
        req.params.id,
        req.params.symbol,
        rawView as SplitViewMode
      );
      if (!chart) {
        return res.status(404).json({ error: 'Symbol chart not found for this job.' });
      }
      return res.json(chart);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to load symbol chart.';
      return res.status(isValidationMessage(message) ? 400 : 500).json({ error: message });
    }
  });

  app.post('/api/jobs/:id/cancel', (req, res) => {
    try {
      const cancelled = jobManager.cancelJob(req.params.id);
      if (!cancelled) {
        return res.status(404).json({ error: 'Job not found.' });
      }
      return res.json(cancelled);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to cancel job.';
      return res.status(isValidationMessage(message) ? 400 : 500).json({ error: message });
    }
  });

  app.delete('/api/jobs/:id', (req, res) => {
    try {
      const deleted = jobManager.deleteJob(req.params.id);
      if (!deleted) {
        return res.status(404).json({ error: 'Job not found.' });
      }
      return res.json({ deleted: true, jobId: req.params.id });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to delete job.';
      return res.status(isValidationMessage(message) ? 400 : 500).json({ error: message });
    }
  });

  app.post('/api/transpile', async (req, res) => {
    try {
      const { code } = req.body ?? {};
      const transpiled = await transpileStrategyWithGemini(code);
      return res.json(transpiled);
    } catch (err: unknown) {
      if (err instanceof HttpStatusError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      const message = err instanceof Error ? err.message : 'Unknown transpilation error';
      console.error('[transpile error]', message);
      return res.status(500).json({
        error: `Strategy transpilation failed: ${message}`,
      });
    }
  });

  if (IS_PROD) {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SpotBacktest server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
