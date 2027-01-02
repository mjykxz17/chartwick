import { ApiError, enc, inOwnLanguage, json, request } from './api-first';
import type {
  AlertBulkAction,
  AlertDelivery,
  AlertItem,
  AlertLevels,
  AlertLogEntry,
  AlertLogQuery,
  AlertQuiet,
  AlertQuietNow,
  AlertReport,
  AlertUpsertInput,
  CompileReport,
  PineReference,
  ScriptVersion,
  SearchLimits,
  SearchPlaces,
  SearchResult,
  SymbolInfo,
  UserScript,
} from './types';

/** What the first screen asks for is in api-first.ts, and its modules import that; all others import this file. */
export * from './api-first';

/** The server asks a source slowly and says when to come again: so many ms, null for any other error. */
export function laterMs(err: unknown): number | null {
  if (!(err instanceof ApiError) || err.status !== 429) return null;
  const { retryMs } = (err.body ?? {}) as { retryMs?: unknown };
  return typeof retryMs === 'number' && retryMs >= 0 ? Math.min(60_000, Math.max(300, retryMs)) : null;
}

// --- Symbols ---

/** What is known of many symbols without asking a source, in the order asked for; null for what is no symbol. 200 at most. */
export async function getSymbolInfos(symbols: readonly string[]): Promise<Array<SymbolInfo | null>> {
  const res = await request<{ symbols: Array<SymbolInfo & { error?: string }> }>(`/api/symbol?symbols=${enc(symbols.join(','))}`);
  return res.symbols.map((x) => (x.error ? null : inOwnLanguage(x)));
}

export async function searchSymbols(query: string, signal?: AbortSignal, limits: SearchLimits = {}): Promise<SearchResult[]> {
  const more = Object.entries(limits).map(([k, v]) => (v ? `&${k}=${enc(v)}` : ''));
  const res = await request<{ results: SearchResult[] }>(`/api/search?q=${enc(query)}${more.join('')}`, { signal });
  return (res.results ?? []).map(inOwnLanguage);
}

export const searchPlaces = (): Promise<SearchPlaces> => request<SearchPlaces>('/api/search/places');

// --- Indicators and scripts ---

export const getIndicatorSource = (
  id: string,
): Promise<{ id: string; name: string; source: string }> => request(`/api/indicators/${enc(id)}/source`);

export async function listScripts(): Promise<UserScript[]> {
  return (await request<{ scripts: UserScript[] }>('/api/scripts')).scripts ?? [];
}
export const getScript = (id: string): Promise<UserScript> => request(`/api/scripts/${enc(id)}`);
export const createScript = (name: string, source: string): Promise<UserScript> =>
  request('/api/scripts', json('POST', { name, source }));
export const updateScript = (id: string, name: string, source: string): Promise<UserScript> =>
  request(`/api/scripts/${enc(id)}`, json('PUT', { name, source }));
export const deleteScript = (id: string): Promise<{ ok: boolean }> =>
  request(`/api/scripts/${enc(id)}`, { method: 'DELETE' });

export async function getScriptHistory(id: string): Promise<ScriptVersion[]> {
  return (await request<{ versions: ScriptVersion[] }>(`/api/scripts/${enc(id)}/history`)).versions ?? [];
}
export const getScriptVersion = (id: string, version: number): Promise<ScriptVersion> => request(`/api/scripts/${enc(id)}/history/${version}`);
export const restoreScript = (id: string, version: number): Promise<UserScript> => request(`/api/scripts/${enc(id)}/restore`, json('POST', { version }));
export const compilePine = (source: string, signal?: AbortSignal): Promise<CompileReport> => request('/api/pine/compile', json('POST', { source }, { signal }));
export const getPineReference = (): Promise<PineReference> => request('/api/pine/reference');

// --- Alerts ---

const query = (q: object): string => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') p.set(k, String(v));
  const text = p.toString();
  return text ? `?${text}` : '';
};

/** `email` is whether the server can send any, `silent` whether it sends nothing at all. */
export async function listAlerts(): Promise<{ alerts: AlertItem[]; email: boolean; silent: boolean }> {
  const r = await request<{ alerts: AlertItem[] | null; email?: boolean; silent?: boolean }>('/api/alerts');
  return { alerts: r.alerts ?? [], email: r.email === true, silent: r.silent === true };
}
export const createAlert = (input: AlertUpsertInput): Promise<AlertItem> => request('/api/alerts', json('POST', input));
export const updateAlert = (id: string, input: AlertUpsertInput): Promise<AlertItem> =>
  request(`/api/alerts/${enc(id)}`, json('PUT', input));
export const patchAlert = (id: string, input: Partial<AlertUpsertInput>): Promise<AlertItem> =>
  request(`/api/alerts/${enc(id)}`, json('PATCH', input));
export const cloneAlert = (id: string): Promise<AlertItem> => request(`/api/alerts/${enc(id)}/clone`, { method: 'POST' });
export const bulkAlerts = (action: AlertBulkAction, ids: string[]): Promise<{ done: number; missing?: string[] }> =>
  request('/api/alerts/bulk', json('POST', { action, ids }));
export const getQuiet = (): Promise<AlertQuietNow> => request('/api/alerts/quiet');
export const setQuiet = (q: AlertQuiet): Promise<AlertQuietNow> => request('/api/alerts/quiet', json('PUT', q));
/** Loud until then, Unix seconds of the server's clock; 0 ends it */
export const loudUntil = (until: number): Promise<AlertQuietNow> => request('/api/alerts/quiet/loud', json('POST', { until }));
export const testWebhook = (url: string, message: string): Promise<AlertDelivery> =>
  request('/api/alerts/webhook-test', json('POST', { url, message }));
export const testAlertEmail = (): Promise<AlertDelivery> => request('/api/alerts/email-test', { method: 'POST' });
export const getAlertLevels = (of: { symbol: string; session?: string; adj?: string; inputs: Record<string, unknown> }): Promise<AlertLevels> =>
  request('/api/alerts/levels', json('POST', of));
export async function getAlertsLog(q: AlertLogQuery = {}): Promise<{ entries: AlertLogEntry[]; total: number }> {
  const r = await request<{ entries: AlertLogEntry[] | null; total: number }>(`/api/alerts/log${query(q)}`);
  return { entries: r.entries ?? [], total: r.total };
}
export const alertsLogCsv = (q: AlertLogQuery = {}): string => `/api/alerts/log.csv${query(q)}`;
export const getAlertReport = (): Promise<AlertReport> => request('/api/alerts/report');
/** One row with each firing; 404 where there is none any more */
export const getAlertReportOf = (id: string, since: number): Promise<AlertReport> => request(`/api/alerts/report/${enc(id)}${query({ since })}`);
export const clearAlertsLog = (): Promise<unknown> => request('/api/alerts/log', { method: 'DELETE' });
export const deleteAlertLog = (id: string): Promise<unknown> => request(`/api/alerts/log/${enc(id)}`, { method: 'DELETE' });
