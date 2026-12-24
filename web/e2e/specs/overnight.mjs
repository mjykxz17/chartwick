import { PHONE, ready, until } from '../lib.mjs';
import { clickEvery, closeMenus, drawn, longPress, rightClick, spot } from '../menus.mjs';
import { detailChecks } from './details.mjs';

// Thursday noon in Singapore, 23:00 on Wednesday in New York: no free source has a price of a US stock now.
const NOW = Date.UTC(2026, 11, 17, 4, 0);
const CLOSE = Date.UTC(2026, 11, 16, 21, 0) / 1000;
export const serverArgs = ['-tick', '0', '-now', String(NOW / 1000)];

const symbolOf = () => window.__chartwick.chart().symbol;
const block = (id, root = '[data-panel="details"]') => `${root} .dt-block[data-block="${id}"]`;
const future = `${block('price')} .dt-future`;

/** What stands in for the price of a US stock while its market is closed, and the figures of a coin's network. */
export default async function (t) {
  const start = async (options) => {
    const page = await t.open(options);
    await page.clock.setFixedTime(new Date(NOW));
    await page.evaluate(() => { window.__chartwick.panels.setSize('right', 340); window.__chartwick.panels.open('details'); });
    return page;
  };
  const show = async (page, symbol) => {
    await page.evaluate((s) => { window.__chartwick.workspace.setSymbol(s); window.__chartwick.workspace.setInterval('1D'); }, symbol);
    await ready(page);
    await until(page, ([sel, code]) => document.querySelector(sel)?.textContent.includes(code), [block('price'), symbol.split(':').at(-1)]);
  };
  const line = (page, name) => until(page, ([s, n]) => { const e = document.querySelector(s); return e?.checkVisibility() && e.textContent.includes(n); }, [future, name]);
  const none = async (page) => {
    await page.waitForFunction((s) => /\d/.test(document.querySelector(s)?.textContent ?? ''), `${block('price')} .dt-last`);
    await drawn(page);
    t.equal(await page.locator(future).isVisible(), false, 'a future where none belongs');
  };
  const seen = () => ({ clicked: [], disabled: [], failures: [] });
  const page = await start();
  const api = (path) => page.evaluate(async (p) => (await fetch(p)).json(), path);
  const checks = {
    ...detailChecks,
    'watchlist.open': { read: symbolOf, want: (_i, _b, now) => /^CME:(ES|NQ)$/.test(now), undo: false, after: (p) => show(p, 'US:SPY') },
  };

  await t.step('the future of the index since the close, named as what it is', async () => {
    for (const [symbol, code, name] of [['US:SPY', 'CME:ES', 'S&P 500 future since the close'], ['TVC:SPX', 'CME:ES', 'S&P 500 future since the close'], ['US:QQQ', 'CME:NQ', 'Nasdaq-100 future since the close']]) {
      await show(page, symbol);
      await line(page, name);
      const b = await api(`/api/bars?symbol=${code}&tf=15m&limit=600&session=eth`);
      const from = b.c[b.t.indexOf(CLOSE - 900)];
      const want = 100 * (b.c.at(-1) / from - 1);
      const got = parseFloat((await page.locator(`${future} b`).textContent()).replace('−', '-'));
      t.ok(Math.abs(got - want) < 0.006, `${symbol}: ${got}, the bars say ${want}`);
      const tip = await page.locator(future).getAttribute('data-tip');
      t.ok(tip.includes('not the price of') && tip.includes('last close'), tip);
    }
    await t.shot(page, 'future');
  });

  await t.step('of a member of the index, and not of anything else', async () => {
    let m = {};
    for (let i = 0; i < 40 && !m.index && !m.ndx; i++) {
      m = await api('/api/markets/facts?symbol=US:MSFT');
      if (!m.index && !m.ndx) await page.waitForTimeout(500);
    }
    if (m.ndx || m.index === '500') {
      await show(page, 'US:MSFT');
      await line(page, m.ndx ? 'Nasdaq-100' : 'S&P 500');
    } else console.log('    the fixture has no members of an index');
    for (const symbol of ['BITSTAMP:BTCUSD', 'CBOE:VIX']) {
      await show(page, symbol);
      await none(page);
    }
  });

  await t.step('every entry of its menu', async () => {
    await show(page, 'US:SPY');
    await line(page, 'S&P 500');
    const all = seen();
    await clickEvery(t, page, 'the future', async () => { await page.click(future, { button: 'right' }); await page.waitForSelector('.menu-pop'); }, checks, all, (x) => !x.parent);
    t.equal(all.failures, [], 'failures');
    t.ok(all.clicked.some((x) => x.includes('watchlist.open')), all.clicked.join(', '));
  });

  await t.step('gone while the market is open, and after a change of the contract', async () => {
    await page.clock.setFixedTime(new Date(NOW + 11 * 3600_000)); // 10:00 in New York
    await show(page, 'US:QQQ');
    await none(page);
    await page.clock.setFixedTime(new Date(NOW));
    await show(page, 'US:SPY');
    await line(page, 'S&P 500');
    // The next page begins with another symbol: what it asks for SPY is then seen.
    await show(page, 'US:QQQ');
    await page.waitForTimeout(800);
    const p = await start();
    await p.route(/api\/events\?symbol=CME%3AES/, (r) => r.fulfill({ json: { status: 'ok', events: [{ kind: 'roll', date: '2026-12-17', from: 'ESZ2026', to: 'ESH2027' }] } }));
    const asked = p.waitForResponse((r) => r.url().includes('events?symbol=CME%3AES'));
    await show(p, 'US:SPY');
    await asked;
    await none(p);
    await p.close();
    await page.waitForTimeout(1500); // the first page still hears what the other one saved
  });

  const chain = block('chain');
  const rows = (p, root = chain) => p.locator(`${root} .dt-pick`).evaluateAll((l) => l.map((e) => [e.dataset.figure, e.children[1].textContent]));

  await t.step('the figures of a coin: rows, a picture, where they are from', async () => {
    await show(page, 'BITSTAMP:BTCUSD');
    await page.waitForSelector(`${chain} .dt-pick`);
    const r = (await api('/api/company/chain?symbol=BITSTAMP:BTCUSD')).data;
    const got = await rows(page);
    t.equal(got.map((x) => x[0]), r.figures.map((f) => f.id), 'the rows');
    t.equal(got.map((x) => x[0]), ['fees', 'revenue', 'tvl', 'supply', 'addresses', 'active', 'transactions', 'hashrate', 'mvrv'], 'all there are');
    t.ok(got[0][1].endsWith(' USD') && got[3][1].endsWith(' BTC') && got[7][1].endsWith('EH/s'), JSON.stringify(got));
    t.ok((await page.locator(`${chain} .dt-source`).textContent()).includes('Coin Metrics, DefiLlama'), 'the sources');
    await page.click(`${chain} [data-figure="hashrate"]`);
    await page.waitForSelector(`${chain} .dt-pick.on[data-figure="hashrate"]`);
    const picture = page.locator(`${chain} svg.dt-chain`);
    await picture.scrollIntoViewIfNeeded();
    const before = await page.locator(`${chain} .dt-read`).textContent();
    await picture.hover({ position: { x: 40, y: 40 } });
    t.ok((await page.locator(`${chain} .dt-read`).textContent()) !== before, 'the day under the pointer');
    await page.locator(chain).screenshot({ path: `${t.out}/chain.png` });
  });

  await t.step('every entry of the menus of a figure and of the picture', async () => {
    const all = seen();
    const row = async () => { await page.click(`${chain} [data-figure="supply"]`, { button: 'right' }); await page.waitForSelector('.menu-pop'); };
    await clickEvery(t, page, 'a figure', row, checks, all, (x) => !x.parent);
    const picture = async () => { await page.click(`${chain} svg.dt-chain`, { button: 'right', position: { x: 60, y: 40 } }); await page.waitForSelector('.menu-pop'); };
    await clickEvery(t, page, 'the picture', picture, checks, all, ['details.copy', 'details.goTo', 'details.plot']);
    t.equal(all.failures, [], 'failures');
    t.ok(all.clicked.some((x) => x.includes('details.plot')), all.clicked.join(', '));
  });

  await t.step('on the chart, with the value of the day before', async () => {
    await row(page, 'tvl');
    await page.click('.menu-item[data-item="details.plot"]');
    await until(page, () => window.__chartwick.chart().plugin('indicators').list().some((i) => i.id === 'lib:coin_figures'));
    await until(page, () => [...document.querySelectorAll('.legend-row, [data-legend]')].some((e) => /Value locked/.test(e.textContent) && /B/.test(e.textContent)));
    await drawn(page);
    await t.shot(page, 'plotted');
    async function row(p, id) {
      await p.click(`${chain} [data-figure="${id}"]`, { button: 'right' });
      await p.waitForSelector('.menu-pop');
    }
  });

  await t.step('one step from the bars, and large', async () => {
    const all = seen();
    const bars = async () => rightClick(page, await spot(page, 'chart.series'));
    await clickEvery(t, page, 'the bars', bars, checks, all, (x) => x.parent === 'Coin data');
    t.equal([all.failures, all.clicked.length], [[], 6], 'the menu of a coin');
    await page.click(`${chain} .dt-large-btn`);
    await page.waitForSelector('.dt-dialog .dt-pick');
    await page.click('.dt-dialog [data-figure="tvl"]');
    await page.waitForSelector('.dt-dialog .dt-pick.on[data-figure="tvl"]');
    await drawn(page);
    await t.shot(page, 'large');
    await page.keyboard.press('Escape');
  });

  await t.step('a coin of which one source tells, one nobody has, and a refusal', async () => {
    await show(page, 'SOLUSDT');
    await page.waitForSelector(`${chain} .dt-pick`);
    t.equal((await rows(page)).map((x) => x[0]), ['fees', 'revenue', 'tvl'], 'SOL');
    await show(page, 'DOTUSDT');
    await until(page, (s) => document.querySelector(s)?.hidden === true, chain);
    const p = await start();
    await p.route(/api\/company\/chain/, (r) => r.fulfill({ json: { symbol: 'BITSTAMP:BTCUSD', status: 'unavailable', asOf: 0 } }));
    // It may have opened with that very coin, whose figures it then has.
    await p.reload();
    await ready(p);
    await p.evaluate(() => window.__chartwick.panels.open('details'));
    await show(p, 'BITSTAMP:BTCUSD');
    await until(p, (s) => document.querySelector(s)?.textContent.includes('does not answer'), chain);
    await p.close();
  });

  await t.step('light and Chinese', async () => {
    const p = await start({ lang: 'zh-CN', theme: 'light' });
    await show(p, 'US:SPY');
    await line(p, 'S&P 500 期货收盘后涨跌');
    await t.shot(p, 'zh-future');
    await show(p, 'BITSTAMP:BTCUSD');
    await p.waitForSelector(`${chain} .dt-pick`);
    t.ok((await p.locator(chain).textContent()).includes('有余额的地址'), 'Chinese');
    await p.locator(chain).scrollIntoViewIfNeeded();
    await t.shot(p, 'zh-chain');
    await p.close();
  });

  await t.step('a phone: nothing sideways, long presses', async () => {
    await page.close(); // on a clock that stands still the two would take each other's symbol for the newer one
    const p = await start({ viewport: PHONE, touch: true });
    const sideways = () => p.evaluate(() => { const e = document.querySelector('[data-panel="details"] .dt'); return e.scrollWidth - e.clientWidth; });
    const middle = async (sel) => { const b = await p.locator(sel).boundingBox(); return { x: b.x + b.width / 3, y: b.y + b.height / 2 }; };
    await show(p, 'US:SPY');
    await p.evaluate(() => window.__chartwick.panels.open('details'));
    await line(p, 'S&P 500');
    t.equal(await sideways(), 0, 'it scrolls sideways');
    await drawn(p);
    await longPress(p, await middle(future));
    t.equal(await p.locator('.menu-sheet [data-item="watchlist.open"]').count(), 1, 'the menu of the future');
    await t.shot(p, 'phone-future');
    await closeMenus(p);
    await show(p, 'BITSTAMP:BTCUSD');
    await p.evaluate(() => window.__chartwick.panels.open('details'));
    await p.waitForSelector(`${chain} .dt-pick`);
    await p.locator(`${chain} .dt-source`).scrollIntoViewIfNeeded();
    await drawn(p);
    t.equal(await sideways(), 0, 'it scrolls sideways');
    await t.shot(p, 'phone-chain');
    await p.tap(`${chain} [data-figure="active"]`);
    await p.waitForSelector(`${chain} .dt-pick.on[data-figure="active"]`);
    await longPress(p, await middle(`${chain} [data-figure="supply"]`));
    t.equal(await p.locator('.menu-sheet [data-item="details.plot"]').count(), 1, 'the menu of a figure');
    await closeMenus(p);
    await p.close();
  });
}
