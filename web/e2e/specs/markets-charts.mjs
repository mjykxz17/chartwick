import { checks, plain, run, serverHelpers } from '../checks-panels.mjs';
import { PHONE, until } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, copies, longPress } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const calm = (page) => page.waitForFunction(() => document.querySelector('.mk-grid:not(.busy) .mk-row'));
/** Every tile that can be seen has its chart, or says that there is none. */
const drawn = (page) =>
  page.waitForFunction(() => {
    const box = document.querySelector('.mk-grid.tiles:not(.busy)')?.getBoundingClientRect();
    if (!box) return false;
    const seen = [...document.querySelectorAll('.mk-tile')].filter((x) => {
      const r = x.getBoundingClientRect();
      return r.bottom > box.top && r.top < box.bottom;
    });
    return seen.length > 3 && seen.every((x) => x.querySelector('.mk-bars, .mk-card-none'));
  }, undefined, { timeout: 100_000 }); // what the server has no days of comes slowly, 40 in a minute
const pref = (page, name) => page.evaluate((n) => window.__chartwick.store.get().prefs[`markets.${n}`], name);
const tile = (n) => `.mk-tile[aria-rowindex="${n + 2}"]`;
const symbolOf = (page, n) => page.locator(tile(n)).getAttribute('data-symbol');
const chartSymbol = (page) => page.evaluate(() => window.__chartwick.chart().symbol);
const setUp = async (page) => {
  await serverHelpers(page);
  await run(page, 'markets.screener');
  await until(page, async () => { const x = (await (await fetch('/api/markets/stocks?limit=1&cols=rsi')).json()).technical; return x?.stocks > 1000 && !x.left; }, undefined, { timeout: 300_000 });
  await page.click('.mk-top [data-command="markets.refresh"], .mk-top [data-tip="Load again"], .mk-top [data-tip="重新加载"]');
  await calm(page);
};

/** The result of the screener as small charts, and the words beside the conditions */
export default async function (t) {
  const page = await t.open();
  const asked = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.pathname === '/api/markets/charts' || u.pathname === '/api/bars') asked.push(u);
  });
  await setUp(page);

  await t.step('the table becomes tiles with charts', async () => {
    asked.length = 0;
    await page.click('.mk-bar [data-command="markets.charts"]');
    await drawn(page);
    const per = await page.evaluate(() => {
      const tops = [...document.querySelectorAll('.mk-tile')].map((x) => x.getBoundingClientRect().top);
      return tops.filter((y) => y === Math.min(...tops)).length;
    });
    t.ok(per >= 4 && per <= 6, `${per} beside each other`);
    t.ok((await page.locator('.mk-bars').count()) > 10, 'charts are there');
    const many = asked.filter((u) => u.pathname === '/api/markets/charts');
    t.ok(many.length >= 1 && many.length <= 2, `${many.length} questions for all of them`);
    await t.shot(page, 'tiles');
  });

  await t.step('span and shape', async () => {
    await page.click('.mk-tilebar .mk-pick:text-is("1Y")');
    await drawn(page);
    t.ok(await page.locator('.mk-card-change:has-text("1Y")').count(), 'the change is of the year');
    await page.click('.mk-tilebar .mk-pick:text-is("Candles")');
    await drawn(page);
    t.ok(await page.locator('.mk-bars path.candle').count(), 'candles');
    t.ok(/days=252&tf=1W&candles=1/.test(asked.at(-1).search), asked.at(-1).search);
    await t.shot(page, 'candles-year');
    await page.click('.mk-tilebar .mk-pick:text-is("3M")');
    await drawn(page);
    await t.shot(page, 'candles');
    t.equal(await pref(page, 'charts'), { on: true, span: '3M', shape: 'candles' }, 'kept');
  });

  await t.step('the order, from the head of the tiles', async () => {
    await page.click('.mk-tilebar [data-part="sort"]');
    await page.click('.menu-item:has-text("Volume") >> nth=0');
    await page.waitForSelector('.mk-tilebar [data-part="sort"]:has-text("Sorted by Volume")');
    await drawn(page);
    await page.waitForSelector('.mk-card-more:has-text("Volume")');
    await page.click('.mk-tilebar [data-part="order"]');
    await until(page, () => window.__chartwick.store.get().prefs['markets.screen'].up === true);
    await run(page, 'markets.sort', { column: 'cap', up: false });
    await drawn(page);
  });

  await t.step('1,500 results: few tiles in the page, nothing asked for what is passed', async () => {
    const total = await page.evaluate(() => Number(document.querySelector('.mk-grid').getAttribute('aria-rowcount')) - 1);
    t.ok(total >= 1400, `${total} results`);
    const through = () => page.evaluate(async () => {
      const el = document.querySelector('.mk-grid');
      const frame = () => new Promise((done) => requestAnimationFrame(done));
      let most = 0;
      const times = [];
      let last = performance.now();
      for (let y = 0; y < el.scrollHeight; y += 400) {
        el.scrollTop = y;
        await frame();
        const now = performance.now();
        times.push(now - last);
        last = now;
        most = Math.max(most, document.querySelectorAll('.mk-tile').length);
      }
      times.sort((a, b) => a - b);
      return { most, frames: times.length, half: times[times.length >> 1], late: times[Math.floor(times.length * 0.95)] };
    });
    // A machine busy with something else for a moment is not a slow page: three times in a row is.
    for (let tries = 1; ; tries++) {
      asked.length = 0;
      const seen = await through();
      console.log(`    ${JSON.stringify(seen)}`);
      t.ok(seen.most <= 90, `${seen.most} tiles at once`);
      await drawn(page);
      t.ok(asked.length <= 12, `${asked.length} questions on the way through all`);
      if (seen.half < 40) break;
      t.ok(tries < 3, `a frame takes ${seen.half} ms, three times in a row`);
    }
    await t.shot(page, 'end');
    await page.evaluate(() => { document.querySelector('.mk-grid').scrollTop = 0; });
    await drawn(page);
  });

  await t.step('keys, several tiles, and back to the table at the same place', async () => {
    const first = await symbolOf(page, 0);
    await page.focus('.mk-grid');
    await page.keyboard.press('Home');
    await page.waitForSelector(`${tile(0)}.current`);
    await page.keyboard.press('ArrowRight');
    await page.waitForSelector(`${tile(1)}.current`);
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(() => Number(document.querySelector('.mk-tile.current').getAttribute('aria-rowindex')) > 5);
    t.ok(await page.locator('.mk-page').count(), 'the page stays open');
    await page.click(tile(1), { modifiers: ['Control'] });
    await page.click(tile(3), { modifiers: ['Shift'] });
    t.equal(await page.locator('.mk-tile.picked').count(), 3, 'three are chosen');
    await page.click(tile(2), { button: 'right' });
    await page.waitForSelector('.menu-pop:has-text("Copy symbols")');
    await t.shot(page, 'menu-several');
    await closeMenus(page);
    await page.focus('.mk-grid');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Shift+G');
    await page.waitForSelector('.mk-head [data-col="symbol"]');
    t.equal(await page.locator('.mk-row[aria-rowindex="2"]').getAttribute('data-symbol'), first, 'the same first row');
    await page.focus('.mk-grid');
    await page.keyboard.press('Shift+G');
    await drawn(page);
  });

  await t.step('a click opens the chart', async () => {
    const want = await symbolOf(page, 4);
    await page.click(tile(4));
    await page.waitForSelector('.mk-page', { state: 'detached' });
    t.equal(await chartSymbol(page), want, 'the chart');
    await run(page, 'markets.screener');
    await drawn(page);
  });

  const seen = { clicked: [], disabled: [], failures: [] };
  const again = async (p) => {
    if (!(await p.locator('.mk-page').count())) await run(p, 'markets.screener');
    await drawn(p);
  };
  const screenNow = () => window.__chartwick.store.get().prefs['markets.screen'];
  const own = {
    ...checks,
    'markets.chart': { after: async (p) => { await p.waitForSelector('.mk-page', { state: 'detached' }); await again(p); } },
    'markets.sort': plain(screenNow, { radio: true, after: async (p) => { await run(p, 'markets.sort', { column: 'cap', up: false }); await drawn(p); } }),
    'markets.sector': plain(screenNow, { after: async (p) => { await run(p, 'markets.reset'); await drawn(p); } }),
    'markets.country': plain(screenNow, { after: async (p) => { await run(p, 'markets.reset'); await drawn(p); } }),
    'markets.copyRow': copies((text) => text.includes('\t')),
    'markets.bar': plain(() => document.querySelector('.mk-bar').hidden, { after: (p) => run(p, 'markets.bar') }),
    'markets.export': { click: async (p, open, entry) => { await Promise.all([p.waitForEvent('download'), clickItem(p, open, entry)]); } },
  };
  const mine = (x) => x.id.startsWith('markets.') && x.id !== 'markets.newCell' && x.id !== 'markets.compare';
  const onTile = async () => {
    await again(page);
    await page.click(tile(2), { button: 'right' });
    await page.waitForSelector('.menu-pop');
  };
  const onHead = async () => {
    await again(page);
    await page.click('.mk-tilebar .spacer', { button: 'right' });
    await page.waitForSelector('.menu-pop');
  };
  await t.step('every entry: a tile, and the head of the tiles', async () => {
    await onTile();
    await t.shot(page, 'menu-tile');
    await closeMenus(page);
    await clickEvery(t, page, 'markets.stock, a tile', onTile, own, seen, mine);
    await onHead();
    await t.shot(page, 'menu-head');
    await closeMenus(page);
    await clickEvery(t, page, 'markets.charts', onHead, own, seen);
  });

  await t.step('how many have no value for a condition is told beside it, and is not cut off', async () => {
    await run(page, 'markets.charts');
    for (const [width, height] of [[1440, 900], [1920, 1080], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await run(page, 'markets.newScreen');
      await calm(page);
      t.ok(!(await page.locator('.mk-unknown, .mk-left').filter({ hasText: /./ }).filter({ visible: true }).count()), 'nothing without a condition');
      await run(page, 'markets.screen', { preset: 'oversold' });
      const told = width < 700 ? '.mk-left' : '.mk-unknown';
      await page.waitForSelector(`${told}:has-text("without a value")`);
      await calm(page);
      const cut = await page.evaluate(() => {
        const out = [];
        for (const el of document.querySelectorAll(`${innerWidth < 700 ? '' : '.mk-unknown, '}.mk-status > :not([hidden])`)) {
          if (el.textContent === '') continue;
          const r = el.getBoundingClientRect();
          const p = el.parentElement.getBoundingClientRect();
          if (r.right > window.innerWidth + 1 || r.left < 0 || el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 || r.bottom > p.bottom + 1 || r.right > p.right + 1) out.push(el.textContent);
        }
        return out;
      });
      await t.shot(page, `unknown-${width}`);
      t.equal(cut, [], `cut off at ${width}`);
      const { unknown } = await page.evaluate(async () => (await fetch('/api/markets/stocks?f=rsi::30&limit=1')).json());
      t.equal((await page.textContent(told)).replace('· ', ''), `${unknown} without a value`, 'the number');
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await run(page, 'markets.newScreen');
  });

  await t.step('funds have charts too, pools have none', async () => {
    await run(page, 'markets.charts');
    await until(page, async () => (await (await fetch('/api/markets/funds?limit=1')).json()).state === 'ok', undefined, { timeout: 60_000 });
    const [largest] = await page.evaluate(async () => (await (await fetch('/api/markets/funds?sort=cap&dir=desc&limit=1')).json()).rows.map((r) => r.symbol));
    await run(page, 'markets.funds');
    // The tiles of the stocks have their charts, too.
    await page.waitForSelector(`${tile(0)}[data-symbol="${largest}"]`, { timeout: 20_000 });
    await drawn(page);
    t.ok((await page.locator('.mk-bars').count()) > 3, 'funds');
    await t.shot(page, 'funds');
    // Coins nobody trades for dollars have none: they are not asked for, which would be an error here.
    await until(page, async () => (await (await fetch('/api/markets/coins?limit=1')).json()).count === 1000, undefined, { timeout: 60_000 });
    const [first] = await page.evaluate(async () => (await (await fetch('/api/markets/coins?sort=cap&dir=desc&limit=1')).json()).rows.map((r) => r.symbol));
    await run(page, 'markets.coins');
    await page.waitForSelector(`${tile(0)}[data-symbol="${first}"]`, { timeout: 20_000 });
    await drawn(page);
    await run(page, 'markets.pools');
    await calm(page);
    t.equal(await page.locator('.mk-tile, .mk-bar [data-command="markets.charts"]').count(), 0, 'pools stay a table');
    await run(page, 'markets.screener');
    await drawn(page);
  });

  await t.step('light theme', async () => {
    const light = await t.open({ theme: 'light' });
    await run(light, 'markets.screener');
    await drawn(light);
    await t.shot(light, 'light');
    await light.context().close();
  });
  await page.context().close();

  await t.step('on a phone, by long press', async () => {
    const zh = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN' });
    await run(zh, 'markets.screener');
    await drawn(zh);
    const side = await zh.evaluate(() => [document.documentElement.scrollWidth, document.querySelectorAll('.mk-tile').length]);
    t.ok(side[0] <= 390, `${side[0]} px wide`);
    await t.shot(zh, 'phone');
    const press = async (selector) => {
      // Drawn anew just then, it has no place for a moment.
      let b = null;
      for (const end = Date.now() + 10_000; !(b = await zh.locator(selector).first().boundingBox()); await drawn(zh)) t.ok(Date.now() < end, `${selector} is not to be seen`);
      await longPress(zh, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
    };
    await press(tile(1));
    await t.shot(zh, 'phone-menu');
    await closeMenus(zh);
    const phoneAgain = async () => {
      if (!(await zh.locator('.mk-page').count())) await run(zh, 'markets.screener');
      await drawn(zh);
    };
    const phone = {
      ...own,
      'markets.chart': { after: phoneAgain },
      'markets.sort': plain(screenNow, { radio: true, after: async (p) => { await run(p, 'markets.sort', { column: 'cap', up: false }); await drawn(p); } }),
    };
    await clickEvery(t, zh, 'markets.stock, a tile, phone', async () => { await phoneAgain(); await press(tile(1)); }, phone, seen, (x) => /charts|\.chart$|sector/.test(x.id));
    await clickEvery(t, zh, 'markets.charts, phone', async () => { await phoneAgain(); await press('.mk-tilebar [data-part="sort"]'); }, phone, seen, (x) => x.id !== 'markets.export');
    await zh.tap(tile(0));
    await zh.waitForSelector('.mk-page', { state: 'detached' });
  });
  console.log(`    ${seen.clicked.length} entries clicked, ${seen.disabled.length} greyed out`);
  t.equal(seen.failures, [], 'entries that failed');
}
