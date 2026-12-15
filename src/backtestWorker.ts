import { runBacktestSync, type RunBacktestParams } from './backtestEngine';
import { runPortfolioBacktestSync, type RunPortfolioBacktestParams } from './portfolioEngine';

type WorkerRequest =
  | RunBacktestParams
  | { type: 'portfolio'; params: RunPortfolioBacktestParams };

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  try {
    const payload = event.data;
    if ('type' in payload && payload.type === 'portfolio') {
      const result = runPortfolioBacktestSync(payload.params);
      self.postMessage({ ok: true, result });
    } else {
      const result = runBacktestSync(payload as RunBacktestParams);
      self.postMessage({ ok: true, result });
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    self.postMessage({ ok: false, error: message });
  }
};
