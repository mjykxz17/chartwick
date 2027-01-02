import { zoneOffset } from '../../core/time';
import { getBars, getSymbolInfo } from '../../net/api';
import type { SymbolInfo } from '../../net/types';
import { askBills } from './bills';
import { coinOf, type CoinId } from './coins';
import { atMoney, chains, dayOf, nearest } from './data';
import { estimateOf, pastVol, premiumText, type Leg, type World } from './model';
import type { Draft } from './state';

/** What is known of the thing the options are on, to suggest premiums with. */
export interface Basis {
  symbol: string;
  info: SymbolInfo;
  coin: CoinId | null;
  /** Daily closes, the oldest first, and the day of the last */
  closes: number[];
  day: string;
  /** The volatility index of the S&P 500, where that is what it is about */
  vix: { value: number; day: string } | null;
  /** Yield of US Treasury bills of three months, in percent */
  rate: { value: number; day: string } | null;
}

/** The S&P 500 itself, its largest funds and its futures */
export const follows500 = (symbol: string): boolean => /(^|:)(SPX|US500|SPY|VOO|IVV|SPLG)$|(^|:)M?ES[12]!$/.test(symbol.toUpperCase());

const closesOf = async (symbol: string, limit: number): Promise<{ closes: number[]; day: string }> => {
  const r = await getBars(symbol, '1D', { limit });
  const last = r.t.at(-1);
  return { closes: r.c, day: last === undefined ? '' : dayOf(last) };
};
/** One source that is silent takes only its own suggestion away. */
const orNull = <T>(p: Promise<T | null>): Promise<T | null> => p.catch(() => null);

export async function basisOf(symbol: string): Promise<Basis> {
  const coin = coinOf(symbol);
  const [info, bars, vix, rate] = await Promise.all([
    getSymbolInfo(symbol),
    orNull(closesOf(symbol, 260)),
    follows500(symbol) ? orNull(closesOf('CBOE:VIX', 5).then((r) => (r.closes.length ? { value: r.closes[r.closes.length - 1], day: r.day } : null))) : null,
    coin ? null : askBills(),
  ]);
  return { symbol, info, coin, closes: bars?.closes ?? [], day: bars?.day ?? '', vix, rate };
}

/** Where a suggested volatility comes from */
export interface VolHint {
  /** In percent */
  value: number;
  from: 'vix' | 'past' | 'chain';
  day: string;
  /** Trading days it was taken over */
  days?: number;
}

export const spotOf = (b: Basis): number => (b.coin && chains.get(b.coin)?.index) || (b.closes.at(-1) ?? 0);

/** The volatility suggested for options that end in `days` days */
export function volHint(b: Basis, days: number): VolHint | null {
  const chain = b.coin && chains.get(b.coin);
  if (chain && chain.expiries.length) {
    const e = nearest(chain.expiries, chain.asOf, days);
    const value = e && atMoney(e);
    if (value) return { value, from: 'chain', day: dayOf(e.at) };
  }
  if (b.vix) return { value: b.vix.value, from: 'vix', day: b.vix.day };
  const aYear = b.info.kind === 'crypto' ? 365 : 252;
  // As far back as the options look ahead, but not less than a month.
  const span = Math.min(aYear, Math.max(21, Math.round((days * aYear) / 365)));
  const past = pastVol(b.closes, span, aYear);
  return past === null ? null : { value: past * 100, from: 'past', day: b.day, days: Math.min(span, b.closes.length - 1) };
}

/** Coins end at 08:00 UTC, all else when New York closes: 21:00 UTC in winter, 20:00 in summer. */
export function endOf(b: Basis, expiry: string): number {
  const at = Date.parse(`${expiry}T${b.coin ? '08' : '16'}:00:00Z`);
  return b.coin ? at : at - zoneOffset('America/New_York', at / 1000) * 1000;
}

export function worldOf(b: Basis, d: Draft, now: number): World {
  const ends = d.legs.filter((l) => l.kind !== 'asset').map((l) => endOf(b, l.expiry));
  const days = ends.length ? (Math.min(...ends) - now) / 86_400_000 : 30;
  return {
    spot: spotOf(b),
    vol: (d.vol ?? volHint(b, Math.max(1, days))?.value ?? 0) / 100,
    rate: (d.rate ?? b.rate?.value ?? 0) / 100,
    paid: d.paid / 100,
    size: d.size || (b.coin || b.info.kind === 'crypto' ? 1 : 100),
    now,
    endOf: (x) => endOf(b, x),
  };
}

/** What is shown is what is counted: 120.86 less 39.06 makes 81.80, whatever stood behind the cents. */
const asShown = (l: Leg): Leg => ({ ...l, premium: Number(premiumText(l)) });

/** The legs with premiums of now: typed ones stay, traded ones have the exchange's, all others the model's. */
export function priced(b: Basis, legs: readonly Leg[], w: World): Leg[] {
  const chain = b.coin && chains.get(b.coin);
  return legs.map((l) => {
    if (l.from === 'typed') return l;
    const e = l.kind === 'asset' ? undefined : chain?.expiries.find((x) => dayOf(x.at) === l.expiry);
    const q = l.kind === 'asset' ? undefined : e?.rows.find((r) => r.strike === l.strike)?.[l.kind];
    if (e && q) return asShown({ ...l, premium: q.mark * e.forward, from: 'quote' });
    if (l.kind === 'asset') return { ...l, premium: estimateOf(l, w), from: 'quote' };
    return asShown({ ...l, premium: estimateOf(l, w), from: 'estimate' });
  });
}

/** A day to begin with: the traded one closest to a month away, or the third Friday that is */
export function firstExpiry(b: Basis, now: number, days = 30): string {
  const chain = b.coin && chains.get(b.coin);
  const e = chain && nearest(chain.expiries, chain.asOf, days);
  return e ? dayOf(e.at) : fridayNear(now + days * 86_400_000);
}
export function fridayNear(time: number): string {
  const third = (year: number, month: number): number => {
    const first = new Date(Date.UTC(year, month, 1)).getUTCDay();
    return Date.UTC(year, month, 1 + ((5 - first + 7) % 7) + 14);
  };
  const d = new Date(time);
  const list = [-1, 0, 1].map((i) => third(d.getUTCFullYear(), d.getUTCMonth() + i));
  const best = list.reduce((a, x) => (Math.abs(x - time) < Math.abs(a - time) ? x : a));
  return new Date(best).toISOString().slice(0, 10);
}
export const strikesOf = (b: Basis) => (expiry: string): number[] => (b.coin && chains.get(b.coin)?.expiries.find((e) => dayOf(e.at) === expiry)?.rows.map((r) => r.strike)) || [];
