// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SymbolLogo } from './symbol-logo';

let report: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void;
const watched = new Set<Element>();
class Observer {
  constructor(fn: typeof report) {
    report = fn;
  }
  observe = (el: Element): void => void watched.add(el);
  unobserve = (el: Element): void => void watched.delete(el);
}

let make: () => SymbolLogo;
const see = (el: Element, isIntersecting = true): void => {
  if (watched.has(el)) report([{ target: el, isIntersecting }]);
};
const rest = (): void => void vi.advanceTimersByTime(100);
const img = (l: SymbolLogo): HTMLImageElement | null => l.el.querySelector('img');
const painted = (l: SymbolLogo): boolean => l.el.classList.contains('painted');

// Each copy of the painter asks for the added pictures. Nobody answers: a refused question would be asked again, in the middle of a later test.
const noAnswer = (): Promise<Response> => new Promise(() => undefined);
// The first reading of the modules takes seconds, on a busy machine more than a hook may.
beforeAll(() => {
  vi.stubGlobal('fetch', noAnswer);
  return import('./logos/painter');
}, 60_000);
beforeEach(async () => {
  vi.stubGlobal('fetch', noAnswer);
  vi.useFakeTimers();
  vi.stubGlobal('IntersectionObserver', Observer);
  vi.resetModules();
  watched.clear();
  const { symbolLogo } = await import('./symbol-logo');
  await import('./logos/painter');
  make = () => {
    const l = symbolLogo();
    document.body.append(l.el);
    return l;
  };
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('logo of a symbol', () => {
  it('has a letter that tells shares with numbers apart', async () => {
    const { letterOf } = await import('./symbol-logo');
    expect(['AAPL', 'nq', '^VIX', '1INCHUSDT', ''].map((c) => letterOf(c, 'Other Name'))).toEqual(['A', 'N', 'V', '1', '']);
    expect([letterOf('00700', 'Tencent Holdings'), letterOf('600519', '贵州茅台'), letterOf('000660'), letterOf('7203', '3M')]).toEqual(['T', '贵', '60', 'M']);
  });

  it('is a letter until the picture is there, and asks only for what is seen', () => {
    const l = make();
    l.set('US:AAPL', 'AAPL');
    rest();
    expect([l.el.textContent, img(l), painted(l)]).toEqual(['A', null, false]);
    see(l.el);
    rest();
    expect([img(l)?.getAttribute('src'), painted(l)]).toEqual(['/api/logo/US%3AAAPL', false]);
    img(l)?.dispatchEvent(new Event('load'));
    expect(painted(l)).toBe(true);
    // Another one of the same needs no waiting.
    const other = make();
    other.set('US:AAPL', 'AAPL');
    expect(img(other)).not.toBeNull();
  });

  it('asks for nothing that only passes by', () => {
    const l = make();
    l.set('US:AAPL', 'AAPL');
    see(l.el);
    see(l.el, false);
    rest();
    expect(img(l)).toBeNull();
    see(l.el);
    rest();
    expect(img(l)).not.toBeNull();
  });

  it('never shows a late picture on another symbol', () => {
    const l = make();
    l.set('US:AAPL', 'AAPL');
    see(l.el);
    rest();
    const late = img(l);
    l.set('US:MSFT', 'MSFT');
    late?.dispatchEvent(new Event('load'));
    expect([l.el.textContent, img(l), painted(l)]).toEqual(['M', null, false]);
    see(l.el);
    rest();
    late?.dispatchEvent(new Event('error'));
    expect(img(l)?.getAttribute('src')).toBe('/api/logo/US%3AMSFT');
  });

  it('keeps the letter when there is none, and asks again only later', () => {
    const l = make();
    const draw = (): void => {
      l.set('US:ZZZ', 'ZZZ');
      see(l.el);
      rest();
    };
    draw();
    img(l)?.dispatchEvent(new Event('error'));
    expect([l.el.textContent, img(l), painted(l)]).toEqual(['Z', null, false]);
    draw();
    expect(img(l)).toBeNull();
    // The server may only have been busy: a row that stands still asks three times by itself, each time after a longer wait.
    for (const wait of [20_000, 40_000, 80_000]) {
      vi.advanceTimersByTime(wait - 1000);
      draw();
      expect(img(l)).toBeNull();
      vi.advanceTimersByTime(1000);
      see(l.el);
      rest();
      expect(img(l)).not.toBeNull();
      img(l)?.dispatchEvent(new Event('error'));
    }
    vi.advanceTimersByTime(170_000);
    see(l.el);
    rest();
    expect(img(l)).toBeNull();
    draw();
    expect(img(l)).not.toBeNull();
  });

  it('leaves connections free for prices, and passes over rows that have gone meanwhile', () => {
    const asked = (l: SymbolLogo): boolean => Boolean(img(l)?.getAttribute('src'));
    const all = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((c) => {
      const l = make();
      l.set(`US:${c}`, c);
      see(l.el);
      return l;
    });
    rest();
    expect(all.map(asked)).toEqual([true, true, true, true, false, false, false]);
    const flag = make();
    flag.set('TVC:NI225', 'NI225');
    see(flag.el);
    rest();
    expect(asked(flag)).toBe(true);
    all[4].set('US:X', 'X');
    all[5].el.remove();
    img(all[0])?.dispatchEvent(new Event('load'));
    expect(all.map(asked)).toEqual([true, true, true, true, false, false, true]);
    // One that comes back is asked for after all.
    document.body.append(all[5].el);
    all[5].set('US:F', 'F');
    see(all[5].el);
    rest();
    img(all[1])?.dispatchEvent(new Event('error'));
    expect(asked(all[5])).toBe(true);
  });

  it('takes the pictures that were added to the server as soon as it knows of them', async () => {
    vi.resetModules();
    let answer: (r: Response) => void = () => undefined;
    const asked = vi.fn((_url: string) => new Promise<Response>((ok) => (answer = ok)));
    vi.stubGlobal('fetch', asked);
    const { symbolLogo } = await import('./symbol-logo');
    await import('./logos/painter');
    expect(asked.mock.calls.map(([url]) => url)).toEqual(['/api/logos']);
    const [coin, share, other] = [symbolLogo(), symbolLogo(), symbolLogo()];
    document.body.append(coin.el, share.el, other.el);
    coin.set('BTCUSDT', 'BTCUSDT');
    share.set('US:AAPL', 'AAPL');
    other.set('US:MSFT', 'MSFT');
    for (const l of [coin, share, other]) see(l.el);
    rest();
    expect([coin, share].map((l) => img(l)?.getAttribute('src'))).toEqual(['/api/logo/BTCUSDT', '/api/logo/US%3AAAPL']);
    for (const l of [coin, share]) img(l)?.dispatchEvent(new Event('load'));
    answer(new Response(JSON.stringify({ pictures: { BTC: 'b1', 'US:AAPL': 'a1' } }), { headers: { 'content-type': 'application/json' } }));
    await vi.waitFor(() => expect(painted(share)).toBe(false));
    for (const l of [coin, share, other]) see(l.el);
    rest();
    expect([coin, share, other].map((l) => img(l)?.getAttribute('src'))).toEqual(['/api/logo/BTC?v=b1', '/api/logo/US%3AAAPL?v=a1', '/api/logo/US%3AMSFT']);
    vi.unstubAllGlobals();
  });

  it('shows two flags when both are there', () => {
    const l = make();
    l.set('FX:EURUSD', 'EUR/USD');
    see(l.el);
    rest();
    const [a, b] = Array.from(l.el.querySelectorAll('img'));
    a.dispatchEvent(new Event('load'));
    expect(painted(l)).toBe(false);
    b.dispatchEvent(new Event('load'));
    expect([painted(l), l.el.classList.contains('pair')]).toEqual([true, true]);
    l.set('US:AAPL', 'AAPL');
    expect(l.el.classList.contains('pair')).toBe(false);
  });
});
