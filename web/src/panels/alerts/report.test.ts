import { describe, expect, it } from 'vitest';
import type { AlertReportCard, AlertReportOne, AlertReportRow } from '../../net/types';
import { groupRows, linesOf, scaleOf, signed, stagger } from './report';

const card = (p: Partial<AlertReportCard> = {}): AlertReportCard => ({ scored: 0, pending: 0, overlap: 0, noDays: 0, price: 0, groups: 0, verdict: 'too_early', rank: 0, bar: 0, up: 0, typical: 0, usualUp: 0, usualSize: 0, usualLow: 0, usualHigh: 0, ...p });
const row = (alertId: string, week: Partial<AlertReportCard>, p: Partial<AlertReportRow> = {}): AlertReportRow => ({
  alertId, since: 1, state: 'current', type: 'price', symbols: ['US:SPY'], moments: 1, first: 1, last: 1, spans: { day: card(), week: card(week), month: card() }, ...p,
});

describe('the report on alerts', () => {
  it('has the clearest first, and what is no more apart', () => {
    const rows = [
      row('a', { verdict: 'no_different', rank: 0.49 }),
      row('b', { verdict: 'stands_out', rank: 0.7 }),
      row('c', { verdict: 'stands_out', rank: 0.9 }, { state: 'deleted' }),
      row('d', { verdict: 'stands_out', rank: 0.8 }),
      row('e', { groups: 2 }),
      row('f', { groups: 7 }),
      row('g', {}, { state: 'changed' }),
    ];
    expect(groupRows(rows, 'week').map((g) => `${g.group}: ${g.rows.map((r) => r.alertId).join('')}`)).toEqual(['stands_out: db', 'no_different: a', 'too_early: fe', 'changed: g', 'deleted: c']);
    expect(groupRows(rows, 'day').map((g) => g.group)).toEqual(['too_early', 'changed', 'deleted']);
  });

  it('has a scale with zero and round steps around all moves', () => {
    const s = scaleOf([-0.131, 0.159, 0.02]);
    expect(s.ticks.map((v) => Math.round(v * 100))).toEqual([-20, -10, 0, 10, 20]);
    expect([s.from, s.to]).toEqual([s.ticks[0], s.ticks.at(-1)]);
    expect(scaleOf([0.01, 0.03]).from).toBe(0);
    for (const list of [[], [0], [0.0001], [-3, 7], [-0.5]]) {
      const { from, to, ticks } = scaleOf(list);
      expect(from).toBeLessThanOrEqual(Math.min(0, ...list) + 1e-12);
      expect(to).toBeGreaterThanOrEqual(Math.max(0, ...list) - 1e-12);
      expect(to).toBeGreaterThan(from);
      expect(ticks.some((v) => Math.abs(v) < 1e-12)).toBe(true);
      expect(ticks.length).toBeLessThan(9);
    }
  });

  it('puts dots that would cover each other in rows of their own', () => {
    expect(stagger([0.5, 0.1, 0.9], 5, 0.02)).toEqual([2, 2, 2]);
    expect(new Set(stagger([0.5, 0.501, 0.502, 0.503, 0.504], 5, 0.02)).size).toBe(5);
    expect(stagger(Array<number>(40).fill(0.5), 5, 0.02).every((r) => r >= 0 && r < 5)).toBe(true);
  });

  it('puts the lengths of time of one firing together', () => {
    const one = (id: string, at: number, p: Partial<AlertReportOne>): AlertReportOne => ({ id, symbol: 'US:SPY', at, price: 5, status: 'pending', ...p });
    const r = row('a', {}, { results: { day: [one('x', 1, { status: 'scored', move: 0.1 }), one('y', 2, {})], week: [one('x', 1, {})], month: [] } });
    expect(linesOf(r).map((l) => [l.id, l.by.day?.move, l.by.week?.status, l.by.month])).toEqual([['y', undefined, undefined, undefined], ['x', 0.1, 'pending', undefined]]);
    expect(linesOf(row('a', {}))).toEqual([]);
  });

  it('writes moves with their sign, and none for nothing', () => {
    expect([0.0214, -0.0139, 0.0001, 0].map((v) => signed(v))).toEqual(['+2.1%', '−1.4%', '0.0%', '0.0%']);
  });
});
