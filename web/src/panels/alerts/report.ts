import type { AlertReportCard, AlertReportOne, AlertReportRow, AlertReportSpan } from '../../net/types';

export const SPANS: readonly AlertReportSpan[] = ['day', 'week', 'month'];
/** As on the server: how many independent results a verdict needs */
export const LEAST = 10;

export type ReportGroup = AlertReportCard['verdict'] | 'changed' | 'deleted';
export const GROUPS: readonly ReportGroup[] = ['stands_out', 'no_different', 'too_early', 'changed', 'deleted'];

export const rowId = (r: Pick<AlertReportRow, 'alertId' | 'since'>): string => `${r.alertId}/${r.since}`;

/** The rows under their headings: alerts as they are now by verdict, the others apart. The clearest come first. */
export function groupRows(rows: readonly AlertReportRow[], span: AlertReportSpan): Array<{ group: ReportGroup; rows: AlertReportRow[] }> {
  const of = (r: AlertReportRow): ReportGroup => (r.state === 'current' ? r.spans[span].verdict : r.state);
  return GROUPS.map((group) => {
    const list = rows.filter((r) => of(r) === group);
    if (group === 'too_early') list.sort((a, b) => b.spans[span].groups - a.spans[span].groups);
    else if (group !== 'changed' && group !== 'deleted') list.sort((a, b) => b.spans[span].rank - a.spans[span].rank);
    return { group, rows: list };
  }).filter((g) => g.rows.length > 0);
}

/** Where a scale from `from` to `to` has its marks, zero being one of them. */
export function scaleOf(values: readonly number[]): { from: number; to: number; ticks: number[] } {
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const rough = (high - low || 0.02) / 4;
  const ten = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 5, 10].find((n) => n * ten >= rough * 0.999) ?? 10) * ten;
  const a = Math.min(Math.floor(low / step + 1e-9), high - low === 0 ? -1 : 0);
  const b = Math.max(Math.ceil(high / step - 1e-9), high - low === 0 ? 1 : 0);
  const ticks = Array.from({ length: b - a + 1 }, (_, i) => (a + i) * step);
  return { from: a * step, to: b * step, ticks };
}

/** A row out of `rows` for each place from 0 to 1, so that dots nearer than `gap` do not cover each other while there is room. */
export function stagger(places: readonly number[], rows: number, gap: number): number[] {
  const order = places.map((_, i) => i).sort((a, b) => places[a] - places[b]);
  const last = Array<number>(rows).fill(-Infinity);
  // From the middle outwards
  const from = Array.from({ length: rows }, (_, i) => Math.floor((rows - 1) / 2) + (i % 2 ? (i + 1) / 2 : -i / 2)).filter((r) => r >= 0 && r < rows);
  const out = Array<number>(places.length).fill(0);
  for (const i of order) {
    const free = from.find((r) => places[i] - last[r] >= gap);
    const row = free ?? last.indexOf(Math.min(...last));
    out[i] = row;
    last[row] = places[i];
  }
  return out;
}

export interface ReportLine {
  id: string;
  symbol: string;
  at: number;
  price: number;
  by: Record<AlertReportSpan, AlertReportOne | undefined>;
}

/** Each firing with what came of it after each length of time, the newest first. */
export function linesOf(row: AlertReportRow): ReportLine[] {
  const by = new Map<string, ReportLine>();
  for (const span of SPANS) {
    for (const one of row.results?.[span] ?? []) {
      let line = by.get(one.id);
      if (!line) by.set(one.id, (line = { id: one.id, symbol: one.symbol, at: one.at, price: one.price, by: { day: undefined, week: undefined, month: undefined } }));
      line.by[span] = one;
    }
  }
  return [...by.values()].sort((a, b) => b.at - a.at);
}

/** 0.067 → '6.7%', without a sign */
export const share = (v: number, digits = 1): string => `${(v * 100).toFixed(digits)}%`;
/** 0.021 → '+2.1%', -0.014 → '−1.4%' */
export const signed = (v: number, digits = 1): string => {
  const text = share(Math.abs(v), digits);
  return Number.parseFloat(text) === 0 ? text : `${v > 0 ? '+' : '−'}${text}`;
};
