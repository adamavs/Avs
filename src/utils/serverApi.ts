import type {
  BacktestConfig,
  PortfolioSymbolChartData,
  ServerHealthResponse,
  ServerJobDetail,
  ServerJobSummary,
  SplitViewMode,
} from '../types';

/**
 * Validates and normalizes the user's Server URL.
 * Empty string means same-origin ("/api/...").
 * Non-empty values must use http:// or https://.
 */
export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Server URL must be empty (same origin) or a valid http:// or https:// URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Server URL must use http:// or https://.');
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

export function buildApiEndpoint(serverUrl: string, apiPath: string): string {
  const base = normalizeServerUrl(serverUrl);
  const pathSuffix = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  return base ? `${base}${pathSuffix}` : pathSuffix;
}

async function parseErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const payload = (await res.json()) as { error?: unknown };
    if (typeof payload?.error === 'string' && payload.error.trim()) {
      return payload.error.trim();
    }
  } catch {
    // ignore JSON parse error
  }
  return `${fallback} (HTTP ${res.status})`;
}

export async function checkServerHealth(
  serverUrl: string,
  signal?: AbortSignal
): Promise<ServerHealthResponse> {
  const url = buildApiEndpoint(serverUrl, '/api/health');
  let res: Response;
  try {
    res = await fetch(url, { method: 'GET', signal });
  } catch (err: unknown) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new Error(
      `Cannot reach SpotBacktest server at ${serverUrl.trim() || 'same origin'}. Ensure server.ts is running.`
    );
  }

  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Server health check failed'));
  }

  const data = (await res.json()) as Partial<ServerHealthResponse>;
  if (!data || data.ok !== true || data.mode !== 'server') {
    throw new Error('Target URL responded, but does not appear to be a SpotBacktest server.');
  }

  return {
    ok: true,
    status: data.status ?? 'ok',
    mode: 'server',
    activeJobs: typeof data.activeJobs === 'number' ? data.activeJobs : 0,
    totalJobs: typeof data.totalJobs === 'number' ? data.totalJobs : 0,
  };
}

export async function submitServerJob(
  serverUrl: string,
  config: BacktestConfig,
  code: string,
  signal?: AbortSignal
): Promise<{ jobId: string; status: 'queued' }> {
  const url = buildApiEndpoint(serverUrl, '/api/jobs');
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config, code }),
      signal,
    });
  } catch (err: unknown) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new Error(
      `Failed to submit job to ${serverUrl.trim() || 'same origin'}. Verify the server is reachable.`
    );
  }

  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to queue server backtest'));
  }

  const data = (await res.json()) as { jobId?: unknown; status?: unknown };
  if (typeof data?.jobId !== 'string' || !data.jobId) {
    throw new Error('Server returned an invalid job ID.');
  }
  return { jobId: data.jobId, status: 'queued' };
}

export async function listServerJobs(
  serverUrl: string,
  limit = 20,
  signal?: AbortSignal
): Promise<ServerJobSummary[]> {
  const url = buildApiEndpoint(serverUrl, `/api/jobs?limit=${encodeURIComponent(String(limit))}`);
  const res = await fetch(url, { method: 'GET', signal });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to load server job history'));
  }
  const data = (await res.json()) as { jobs?: unknown };
  return Array.isArray(data?.jobs) ? (data.jobs as ServerJobSummary[]) : [];
}

export async function fetchServerJob(
  serverUrl: string,
  jobId: string,
  signal?: AbortSignal
): Promise<ServerJobDetail> {
  const url = buildApiEndpoint(serverUrl, `/api/jobs/${encodeURIComponent(jobId)}`);
  const res = await fetch(url, { method: 'GET', signal });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to fetch server job'));
  }
  return (await res.json()) as ServerJobDetail;
}

export async function fetchServerJobSymbolChart(
  serverUrl: string,
  jobId: string,
  symbol: string,
  view: SplitViewMode = 'full',
  signal?: AbortSignal
): Promise<PortfolioSymbolChartData> {
  const url = buildApiEndpoint(
    serverUrl,
    `/api/jobs/${encodeURIComponent(jobId)}/chart/${encodeURIComponent(symbol)}?view=${encodeURIComponent(view)}`
  );
  const res = await fetch(url, { method: 'GET', signal });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, `Failed to load ${symbol} chart`));
  }
  return (await res.json()) as PortfolioSymbolChartData;
}

export async function cancelServerJob(
  serverUrl: string,
  jobId: string,
  signal?: AbortSignal
): Promise<{ jobId: string; status: ServerJobSummary['status'] }> {
  const url = buildApiEndpoint(serverUrl, `/api/jobs/${encodeURIComponent(jobId)}/cancel`);
  const res = await fetch(url, { method: 'POST', signal });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to cancel server job'));
  }
  return (await res.json()) as { jobId: string; status: ServerJobSummary['status'] };
}

export async function deleteServerJob(
  serverUrl: string,
  jobId: string,
  signal?: AbortSignal
): Promise<void> {
  const url = buildApiEndpoint(serverUrl, `/api/jobs/${encodeURIComponent(jobId)}`);
  const res = await fetch(url, { method: 'DELETE', signal });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to delete server job'));
  }
}
