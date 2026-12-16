import { parentPort, workerData } from 'node:worker_threads';
import { runBacktestSync, type RunBacktestParams } from '../backtestEngine';
import { runPortfolioBacktestSync, type RunPortfolioBacktestParams } from '../portfolioEngine';

type WorkerTask =
  | { kind: 'single'; params: RunBacktestParams }
  | { kind: 'portfolio'; params: RunPortfolioBacktestParams };

function run(): void {
  const port = parentPort;
  if (!port) return;

  try {
    const task = workerData as WorkerTask;
    if (task.kind === 'portfolio') {
      const result = runPortfolioBacktestSync(task.params);
      port.postMessage({ ok: true, result });
    } else {
      const result = runBacktestSync(task.params);
      port.postMessage({ ok: true, result });
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    port.postMessage({ ok: false, error: message });
  }
}

run();
