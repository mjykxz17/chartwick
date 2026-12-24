import { chartChecks } from '../checks.mjs';
import { PHONE, ready, until } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, longPress, readMenu, rightClick, spot } from '../menus.mjs';

// Wednesday, 17:10 in New York: regular trading is over, late trading goes on.
const NOW = Date.UTC(2026, 11, 16, 22, 10);
export const serverArgs = ['-tick', '0', '-now', String(NOW / 1000)];

const run = (page, id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
const set = (page, patch) => page.evaluate((p) => window.__chartwick.chart().settings.update(p), patch);
/** Titles and prices of the lines the labels plugin drew. */
const lines = (page) =>
  page.evaluate(() => window.__chartwick.chart().mainSeries().priceLines().map((l) => l.options()).map((o) => ({ title: o.title, price: o.price, line: o.lineVisible, label: o.axisLabelVisible })));
const line = async (page, title) => (await lines(page)).find((l) => l.title === title);

async function start(page, symbol, tf) {
  await page.clock.setFixedTime(new Date(NOW));
  await page.evaluate(([s, x]) => { window.__chartwick.workspace.setSymbol(s); window.__chartwick.workspace.setInterval(x); }, [symbol, tf]);
  await page.waitForTimeout(400);
  await ready(page);
  await page.waitForFunction(() => window.__chartwick.chart().info);
}

/** Every text the chart writes on its canvases within one drawing of it. */
const written = (page) =>
  page.evaluate(async () => {
    const own = CanvasRenderingContext2D.prototype.fillText;
    const out = [];
    CanvasRenderingContext2D.prototype.fillText = function (text, ...at) {
      out.push(String(text));
      return own.call(this, text, ...at);
    };
    try {
      window.__chartwick.chart().lwc.takeScreenshot(true, false);
    } finally {
      CanvasRenderingContext2D.prototype.fillText = own;
    }
    return out;
  });
const COUNTDOWN = /^(\d+:)?\d\d:\d\d$/;
/** Waits until the axis shows this countdown; null: none. */
async function countdown(page, want, what) {
  const end = Date.now() + 8000;
  for (;;) {
    const got = (await written(page)).filter((x) => COUNTDOWN.test(x));
    // The time axis writes clock times too; those of a chart of hours end in :00.
    const left = got.filter((x) => x === want || !x.endsWith(':00'));
    if (want === null ? left.length === 0 : left.includes(want)) return;
    if (Date.now() > end) throw new Error(`${what}: ${JSON.stringify(got)} instead of ${want}`);
    await page.waitForTimeout(100);
  }
}

export default async function (t) {
  // Three pages save the same layout.
  t.expected.push(/409/);
  const page = await t.open();
  await start(page, 'US:TEST', '1h');

  await t.step('previous close, high, low and average', async () => {
    await set(page, { scales: { prevCloseLabel: true, prevCloseLine: true, highLowLabel: true, highLowLine: true, averageLabel: true } });
    await page.waitForFunction(() => window.__chartwick.chart().mainSeries().priceLines().length >= 4);
    const want = await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const { from, to } = c.visibleBars();
      const seen = c.data.bars.slice(from, to + 1);
      const day = (b) => new Date(b.srcFrom * 1000).toISOString().slice(0, 10);
      const today = day(c.data.last);
      return { high: Math.max(...seen.map((b) => b.high)), low: Math.min(...seen.map((b) => b.low)), prev: c.data.bars.filter((b) => day(b) < today).at(-1).close };
    });
    t.equal((await line(page, 'High')).price, want.high, 'high on screen');
    t.equal((await line(page, 'Low')).price, want.low, 'low on screen');
    t.equal((await line(page, 'Prev')).price, want.prev, 'close of the day before');
    t.equal((await line(page, 'Avg')).line, false, 'the average has a label only');
    await run(page, 'chart.pageLeft');
    await page.waitForFunction((h) => window.__chartwick.chart().mainSeries().priceLines().find((l) => l.options().title === 'High').options().price !== h, want.high);
    await run(page, 'chart.reset');
    await page.waitForFunction((h) => window.__chartwick.chart().mainSeries().priceLines().find((l) => l.options().title === 'High').options().price === h, want.high);
  });

  await t.step('price after hours beside a regular chart', async () => {
    await page.waitForFunction(() => window.__chartwick.chart().mainSeries().priceLines().some((l) => l.options().title === 'Post'));
    await t.shot(page, 'labels');
    // The label and the line are switched one by one, from the menu's own commands.
    const post = await line(page, 'Post');
    const other = await page.evaluate(() => window.__chartwick.chart().data.last.close);
    t.ok(post.label && !post.line && Math.abs(post.price / other - 1) < 0.2, `the label after hours: ${JSON.stringify(post)}`);
    await run(page, 'chart.line.ext');
    await until(page, () => window.__chartwick.chart().mainSeries().priceLines().some((l) => l.options().title === 'Post' && l.options().lineVisible));
    await run(page, 'chart.label.ext');
    // A line alone has no title.
    await until(page, (p) => window.__chartwick.chart().mainSeries().priceLines().some((l) => l.options().price === p && l.options().lineVisible && !l.options().axisLabelVisible), post.price);
    await run(page, 'chart.line.ext');
    await until(page, (p) => !window.__chartwick.chart().mainSeries().priceLines().some((l) => l.options().price === p), post.price);
    await run(page, 'chart.label.ext');
    await until(page, () => window.__chartwick.chart().mainSeries().priceLines().some((l) => l.options().title === 'Post' && !l.options().lineVisible));
    await run(page, 'chart.session', { session: 'eth' });
    await page.waitForFunction(() => !window.__chartwick.chart().mainSeries().priceLines().some((l) => l.options().title === 'Post'));
    await ready(page);
  });

  await t.step('countdown and shading of extended hours', async () => {
    const left = () => page.evaluate(() => {
      const c = window.__chartwick.chart();
      return [c.data.last.srcTo, c.session];
    });
    t.equal(await left(), [NOW / 1000 - 600, 'eth'], 'the newest bar opened at 17:00');
    // It is 17:10: fifty minutes are left; the clock goes on, and the label with it.
    await countdown(page, '50:00', 'time left');
    await page.clock.setFixedTime(new Date(NOW + 83_000));
    await countdown(page, '48:37', 'time left 83 seconds later');
    await t.shot(page, 'extended-dark');
    await run(page, 'chart.label.countdown');
    await countdown(page, null, 'a countdown that is switched off');
    await run(page, 'chart.label.countdown');
    await countdown(page, '48:37', 'switched on again');
    await page.clock.setFixedTime(new Date(NOW));
    await run(page, 'chart.session', { session: 'rth' });
    await page.waitForTimeout(300);
    await ready(page);
  });

  await t.step('the + button', async () => {
    const p = await spot(page, 'chart.empty');
    await page.mouse.move(p.x, p.y);
    await page.waitForSelector('.plus-btn:not([hidden])');
    const seen = { clicked: [], disabled: [], failures: [] };
    const open = async () => {
      await page.mouse.move(p.x, p.y + 3);
      await page.mouse.move(p.x, p.y);
      await page.locator('.plus-btn').click();
      await page.waitForSelector('.menu-pop');
    };
    await open();
    await t.shot(page, 'plus-menu');
    await closeMenus(page);
    await clickEvery(t, page, 'chart.plus', open, { ...chartChecks, 'alert.create': { after: async (pg) => { await pg.waitForSelector('.dialog'); await pg.keyboard.press('Escape'); await pg.waitForSelector('.dialog', { state: 'detached' }); } } }, seen);
    t.equal(seen.failures, [], 'entries of the + menu');
  });

  await t.step('market state, change of the day, folding', async () => {
    t.equal(await page.locator('.legend-layer .market-dot').getAttribute('data-phase'), 'post', 'phase');
    await set(page, { status: { dayChange: true } });
    await page.waitForFunction(() => document.querySelector('.legend-main').textContent.includes('Day'));
    for (const [id, name] of [['lib:ema', 'EMA'], ['lib:sma', 'SMA']]) await run(page, 'indicator.add', { id, name });
    await page.waitForSelector('.legend-summary:not([hidden])');
    await page.click('.legend-summary');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.legend-row[data-row]')).every((r) => r.hidden));
    await t.shot(page, 'folded');
    await page.click('.legend-summary');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.legend-row[data-row]')).every((r) => !r.hidden));
  });

  await t.step('best bid and ask of a coin, from the menu of the price axis', async () => {
    const coin = 'BITSTAMP:BTCUSD';
    const post = (path, body) => fetch(`${t.server.url}/__fixture/${path}`, { method: 'POST', body: JSON.stringify(body) });
    const open = async () => rightClick(page, await spot(page, 'chart.priceAxis'));
    const both = (all) => all.filter((i) => /\.bidAsk$/.test(i.id));
    await run(page, 'chart.session', { session: 'rth' });
    t.equal(both(await readMenu(page, open)), [], 'a stock has no public order book, so no entry');
    await start(page, coin, '1h');
    const items = both(await readMenu(page, open));
    t.equal(items.map((i) => i.id), ['chart.label.bidAsk', 'chart.line.bidAsk'], 'entries of a coin');
    t.ok(!(await line(page, 'Bid')), 'on before anybody asked for it');
    await clickItem(page, open, items[0]);
    await until(page, () => ['Bid', 'Ask'].every((n) => window.__chartwick.chart().mainSeries().priceLines().some((l) => l.options().title === n)));
    const last = await page.evaluate(() => window.__chartwick.chart().data.last.close);
    const [bid, ask] = [await line(page, 'Bid'), await line(page, 'Ask')];
    t.ok(bid.price < last && last < ask.price && ask.price - bid.price < last / 100, `bid ${bid.price}, ask ${ask.price}, last ${last}`);
    t.ok(bid.label && !bid.line && ask.label && !ask.line, 'labels without lines');
    await clickItem(page, open, items[1]);
    await until(page, () => window.__chartwick.chart().mainSeries().priceLines().filter((l) => ['Bid', 'Ask'].includes(l.options().title) && l.options().lineVisible).length === 2);
    await t.shot(page, 'bid-ask');
    // They go with the book, and away while there is none.
    await post('price', { symbol: coin, price: last * 1.01 });
    await until(page, (p) => window.__chartwick.chart().mainSeries().priceLines().some((l) => l.options().title === 'Bid' && l.options().price > p), ask.price);
    await post('feed', { symbol: coin, source: 'fixture', delay: 0, depth: 'broken' });
    await until(page, () => !window.__chartwick.chart().mainSeries().priceLines().some((l) => ['Bid', 'Ask'].includes(l.options().title)));
    await post('feed', { symbol: coin, source: 'fixture', delay: 0, depth: '' });
    await until(page, () => window.__chartwick.chart().mainSeries().priceLines().some((l) => l.options().title === 'Bid'), undefined, { timeout: 30_000 });
    // Another symbol does not keep them.
    await start(page, 'US:TEST', '1h');
    t.ok(!(await line(page, 'Bid')) && !(await line(page, 'Ask')), 'a stock with the bid of a coin');
    await set(page, { scales: { bidAskLabel: false, bidAskLine: false } });
  });

  await t.step('light', async () => {
    const light = await t.open({ theme: 'light' });
    await start(light, 'US:TEST', '15m');
    await run(light, 'chart.session', { session: 'eth' });
    await light.waitForTimeout(500);
    await ready(light);
    await light.waitForTimeout(1200);
    await t.shot(light, 'extended-light');
  });

  await t.step('phone', async () => {
    // The others would store the same layout with other labels.
    for (const c of t.pages.splice(0)) await c.close();
    const phone = await t.open({ viewport: PHONE, touch: true });
    await start(phone, 'US:TEST', '1h');
    await set(phone, { scales: { prevCloseLabel: true, highLowLabel: true } });
    await phone.waitForTimeout(500);
    await t.shot(phone, 'phone');
    await start(phone, 'BITSTAMP:BTCUSD', '1h');
    // The change of the day is that of this symbol, not of the one before, whose bars are as many.
    await set(phone, { status: { dayChange: true } });
    await phone.waitForTimeout(300);
    const day = await phone.evaluate(() => /Day.*?\(([+−-]?[\d.,]+)%\)/.exec(document.querySelector('.legend-main .legend-values').textContent)?.[1]);
    const real = await phone.evaluate(() => { const c = window.__chartwick.chart(); const before = c.mainSeries().priceLines().map((l) => l.options()).find((o) => o.title === 'Prev').price; return ((c.data.last.close - before) / before) * 100; });
    t.ok(day && Math.abs(Number(day.replace('−', '-').replace(',', '')) - real) < 0.2, `the day in the legend: ${day} %, by the label ${real.toFixed(2)} %`);
    const open = async () => longPress(phone, await spot(phone, 'chart.priceAxis', undefined, true));
    await clickItem(phone, open, (await readMenu(phone, open)).find((i) => i.id === 'chart.label.bidAsk'));
    await until(phone, () => window.__chartwick.chart().mainSeries().priceLines().some((l) => l.options().title === 'Ask'));
    await closeMenus(phone);
    await t.shot(phone, 'phone-bid-ask');
  });
}
