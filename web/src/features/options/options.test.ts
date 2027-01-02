import { describe, expect, it } from 'vitest';
import type { SymbolInfo } from '../../net/types';
import { endOf, follows500, fridayNear, priced, volHint, worldOf, type Basis } from './basis';
import { coinOf } from './coins';
import { atMoney, greeksHere, ivAt, nameOf, nearMoney, totals, type Expiry, type Quote } from './data';
import { position, premiumText } from './model';
import { usual } from './smile';
import { emptyDraft, readLook } from './state';

const quote = (iv: number, open = 1): Quote => ({ bid: null, ask: 0.1, last: null, mark: 0.1, iv, open, volume: 2 });
const expiry = (forward = 100): Expiry => ({ code: '8JAN27', at: 1_800_000_000, forward, rows: [80, 90, 110, 120].map((strike) => ({ strike, call: quote(50 + strike / 10, 3), put: quote(40 + strike / 10, 6) })) });

describe('the chain', () => {
  it('knows bitcoin and ether by any exchange', () => {
    for (const s of ['BITSTAMP:BTCUSD', 'BTCUSDT', 'BINANCE:BTCUSDT.P', 'BTC']) expect(coinOf(s)).toBe('BTC');
    expect(coinOf('BINANCE:ETHUSDT')).toBe('ETH');
    for (const s of ['US:SPY', 'ETHBTC', 'BINANCE:BTCDOMUSDT', 'US:ETH.X', 'BITSTAMP:BTCUSD/US:AAPL', 'BINANCE:WBTCUSDT']) expect(coinOf(s)).toBeNull();
  });
  it('takes the volatility of the option out of the money, and that at the price between two strikes', () => {
    const e = expiry();
    expect(ivAt(e.rows[0], 100)).toBe(48);
    expect(ivAt(e.rows[3], 100)).toBe(62);
    expect(atMoney(e)).toBeCloseTo((49 + 61) / 2);
    expect(atMoney({ ...e, rows: [] })).toBeNull();
    expect(atMoney(expiry(500))).toBe(52);
  });
  it('shows strikes around the price, adds up and names', () => {
    const e = expiry();
    expect(nearMoney(e, 1).map((r) => r.strike)).toEqual([90, 110]);
    expect(nearMoney(expiry(500), 2).map((r) => r.strike)).toEqual([110, 120]);
    expect(totals([e])).toEqual({ calls: 12, puts: 24, volume: 16 });
    expect(nameOf('BTC', e, 110, 'put')).toBe('BTC-8JAN27-110-P');
    expect(greeksHere(e, { strike: 1 }, 'call', 0)).toBeNull();
  });
  it('begins with a week, a month, a quarter and half a year', () => {
    const at = (days: number): Expiry => ({ ...expiry(), code: String(days), at: days * 86_400 });
    expect(usual([1, 8, 28, 60, 95, 190, 300].map(at), 0)).toEqual(['8', '28', '95', '190']);
    expect(usual([at(5)], 0)).toEqual(['5']);
  });
});

describe('suggested premiums', () => {
  const basis = (over: Partial<Basis> = {}): Basis => ({ symbol: 'US:SPY', info: { symbol: 'US:SPY' } as SymbolInfo, coin: null, closes: Array.from({ length: 260 }, (_, i) => 100 * Math.exp(i % 2 ? 0.01 : 0)), day: '2026-12-22', vix: null, rate: { value: 4, day: '2026-12-22' }, ...over });
  const now = Date.UTC(2026, 11, 23);

  it('end when New York closes, in winter and in summer', () => {
    const end = (day: string, over?: Partial<Basis>): string => new Date(endOf(basis(over), day)).toISOString();
    expect(end('2027-01-15')).toBe('2027-01-15T21:00:00.000Z');
    expect(end('2027-03-12')).toBe('2027-03-12T21:00:00.000Z');
    expect(end('2027-03-15')).toBe('2027-03-15T20:00:00.000Z');
    expect(end('2027-11-05')).toBe('2027-11-05T20:00:00.000Z');
    expect(end('2027-11-08')).toBe('2027-11-08T21:00:00.000Z');
    expect(end('2027-07-30', { coin: 'BTC' })).toBe('2027-07-30T08:00:00.000Z');
  });
  it('come from the VIX for the S&P 500 only, else from its own past', () => {
    for (const s of ['TVC:SPX', 'US:SPY', 'SPY', 'CME_MINI:ES1!']) expect(follows500(s)).toBe(true);
    for (const s of ['US:QQQ', 'US:SPYG', 'US:ES', 'TVC:NDX']) expect(follows500(s)).toBe(false);
    expect(volHint(basis({ vix: { value: 17.35, day: '2026-12-22' } }), 30)).toEqual({ value: 17.35, from: 'vix', day: '2026-12-22' });
    const past = volHint(basis(), 90);
    expect(past).toMatchObject({ from: 'past', days: 62 });
    expect(past?.value).toBeCloseTo(100 * 0.01 * Math.sqrt((252 * 62) / 61), 6);
    expect(volHint(basis({ closes: [1, 2] }), 90)).toBeNull();
  });
  it('are marked as such, and typed ones stay', () => {
    const b = basis();
    const legs = [
      { kind: 'call', side: 1, count: 1, strike: 100, expiry: '2027-01-15', premium: 0, from: 'estimate' },
      { kind: 'put', side: 1, count: 1, strike: 100, expiry: '2027-01-15', premium: 7, from: 'typed' },
      { kind: 'asset', side: 1, count: 1, strike: 0, expiry: '', premium: 0, from: 'estimate' },
    ] as const;
    const w = worldOf(b, { ...emptyDraft('US:SPY'), legs: [...legs] }, now);
    expect([w.rate, w.size]).toEqual([0.04, 100]);
    const got = priced(b, legs, w);
    expect(got.map((l) => l.from)).toEqual(['estimate', 'typed', 'quote']);
    expect(got[0].premium).toBeGreaterThan(0);
    expect(got[1].premium).toBe(7);
    expect(got[2].premium).toBe(w.spot);
  });
  it('count as they are shown: a spread is worth what its two premiums say', () => {
    const legs = ([730, 750] as const).map((strike, i) => ({ kind: 'call' as const, side: i ? (-1 as const) : (1 as const), count: 1, strike, expiry: '2028-01-21', premium: 0, from: 'estimate' as const }));
    const b = basis({ closes: basis().closes.map((c) => c * 7.31) });
    const w = worldOf(b, { ...emptyDraft('US:SPY'), vol: 30, legs }, now);
    const got = priced(b, legs, w);
    for (const l of got) expect(Number(premiumText(l))).toBe(l.premium);
    const p = position(got, w);
    expect(p.cost).toBeCloseTo((Number(premiumText(got[0])) - Number(premiumText(got[1]))) * 100, 9);
    expect(Math.abs(p.at(w.spot, now))).toBeLessThan(0.01);
  });
  it('end on a third Friday', () => {
    expect(fridayNear(Date.UTC(2027, 0, 22))).toBe('2027-01-15');
    expect(fridayNear(Date.UTC(2026, 11, 30))).toBe('2026-12-18');
  });
});

it('reads what a browser kept, whatever it is', () => {
  for (const raw of [null, 3, 'x', [], { draft: 7 }, { draft: { legs: 'x' } }]) expect(readLook(raw).draft.legs).toEqual([]);
  const leg = { kind: 'call', side: -1, count: 2, strike: 100, expiry: '2027-01-15', premium: 3, from: 'typed' };
  const kept = readLook({ view: 'payoff', draft: { symbol: 'US:SPY', legs: [leg, { ...leg, strike: -1 }, { ...leg, expiry: 'soon' }, { ...leg, kind: 'x' }, { ...leg, premium: Infinity }], vol: 20 } });
  expect(kept).toMatchObject({ view: 'payoff', coin: 'BTC', draft: { symbol: 'US:SPY', legs: [leg], vol: 20, rate: null } });
  expect(readLook({ draft: { legs: Array(50).fill(leg) } }).draft.legs).toHaveLength(8);
});
