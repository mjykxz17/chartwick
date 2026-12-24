import { DESKTOP, PHONE, ready } from '../lib.mjs';
import { checks, plain } from '../checks-panels.mjs';
import { clickEvery, clickItem, dialog, longPress, rightClick } from '../menus.mjs';
import { account, run } from '../trade.mjs';

/** The price stands still, except where a step moves it. */
export const serverArgs = ['-tick', '0'];

const COIN = 'BITSTAMP:BTCUSD';
const show = async (page, symbol) => {
  await page.evaluate((s) => window.__chartwick.workspace.setSymbol(s), symbol);
  await page.waitForFunction((s) => window.__chartwick.chart().symbol === s, symbol);
  await ready(page);
};
const book = (page) => page.waitForSelector('.depth[data-state="book"] .depth-price.last');
const state = (page, name) => page.waitForSelector(`.depth[data-state="${name}"]`);
/** The row that is `by` rows above the last price: its number, its price and where to click. */
const rowAt = (page, by, side) =>
  page.evaluate(([n, s]) => {
    const all = [...document.querySelectorAll('.depth-rows .depth-line')];
    const at = all.findIndex((e) => e.querySelector('.depth-price.last'));
    const el = all[at - n];
    const r = (s ? el.querySelector(`.depth-cell.${s}`) : el.querySelector('.depth-price')).getBoundingClientRect();
    return { row: Number(el.dataset.row), price: Number(el.querySelector('.depth-price').textContent.replace(/,/g, '')), x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, [by, side ?? null]);
const until = async (page, test, what) => {
  const end = Date.now() + 10_000;
  for (;;) {
    const a = await account(page);
    if (test(a)) return a;
    if (Date.now() > end) throw new Error(`${what}: ${JSON.stringify({ positions: a.positions, orders: a.orders })}`);
    await page.waitForTimeout(100);
  }
};
const confirm = (page) => page.locator('.dialog .btn.primary, .dialog .btn.danger').last().click();
const clear = (page) =>
  page.evaluate(async () => {
    const { accounts } = await (await fetch('/api/paper/accounts')).json();
    for (const a of accounts) await fetch(`/api/paper/accounts/${a.id}/reset`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  });
const order = (page, body) =>
  page.evaluate(async (b) => {
    const { accounts } = await (await fetch('/api/paper/accounts')).json();
    const r = await fetch(`/api/paper/accounts/${accounts[0].id}/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tif: 'gtc', clientId: `e2e-${Math.random()}`, ...b }) });
    if (!r.ok) throw new Error(await r.text());
  }, body);
const depthFeed = (t, symbol, how) => fetch(`${t.server.url}/__fixture/feed`, { method: 'POST', body: JSON.stringify({ symbol, source: 'fixture', delay: 0, depth: how }) });

const ordersNow = async () => (await (await fetch('/api/paper/accounts')).json()).accounts[0].orders.map((o) => o.id);
const centreNow = () => { const all = document.querySelectorAll('.depth-rows .depth-line'); return all[Math.floor(all.length / 2)]?.dataset.row; };
/** Waits until the row in the middle is the one that is wanted. */
const middle = async (page, test) => {
  const end = Date.now() + 10_000;
  for (;;) {
    const n = Number(await page.evaluate(centreNow));
    if (test(n)) return;
    if (Date.now() > end) throw new Error(`the middle row is ${n}`);
    await page.waitForTimeout(50);
  }
};
const own = {
  'depth.centre': plain(centreNow, { before: async (page) => { await page.evaluate(() => document.querySelector('.depth-rows').dispatchEvent(new WheelEvent('wheel', { deltaY: -900, cancelable: true }))); await page.waitForTimeout(100); } }),
  'depth.auto': plain(() => window.__chartwick.store.get().prefs['depth.auto'] ?? true, { after: (page) => run(page, 'depth.auto') }),
  'depth.step': plain(() => window.__chartwick.store.get().prefs['depth.steps'] ?? {}, { radio: true, after: async (page, item) => { await page.waitForFunction((n) => document.querySelector('.depth-rows').dataset.step === n, item.label); await book(page); } }),
  'depth.market': { after: async (page, item) => { if (!(await page.locator('.dialog .paper-ask-text').innerText()).startsWith(item.label.split(' ')[0])) throw new Error('the question is about something else'); await page.keyboard.press('Escape'); await page.waitForSelector('.dialog', { state: 'detached' }); } },
};

export default async function (t) {
  const page = await t.open({ viewport: DESKTOP });
  const seen = { clicked: [], disabled: [], failures: [] };
  const every = (p, name, open, more = {}, only = undefined) => t.step(name, () => clickEvery(t, p, name, open, { ...checks, ...own, ...more }, seen, only));

  await t.step('Shift+D opens the ladder; the rows are the book around the price', async () => {
    await show(page, COIN);
    await page.keyboard.press('Shift+D');
    await book(page);
    const r = await page.evaluate(() => {
      const all = [...document.querySelectorAll('.depth-rows .depth-line')].map((e) => ({
        price: Number(e.querySelector('.depth-price').textContent.replace(/,/g, '')),
        last: e.querySelector('.depth-price').classList.contains('last'),
        bid: e.querySelector('.depth-cell.buy .depth-size').textContent,
        ask: e.querySelector('.depth-cell.sell .depth-size').textContent,
      }));
      return { all, at: all.findIndex((x) => x.last), step: Number(document.querySelector('.depth-rows').dataset.step), last: window.__chartwick.chart().data.last.close };
    });
    t.ok(r.all.length > 20, `${r.all.length} rows`);
    t.ok(Math.abs(r.at - r.all.length / 2) <= 2, `the price is in row ${r.at} of ${r.all.length}`);
    t.ok(r.all.every((x, i) => i === 0 || Math.abs(r.all[i - 1].price - x.price - r.step) < 1e-6), 'the rows are not one step apart');
    t.ok(r.all.slice(0, r.at - 1).every((x) => !x.bid) && r.all.slice(r.at + 2).every((x) => !x.ask), 'bids and asks are on the wrong side');
    t.ok(r.all.slice(0, r.at).filter((x) => x.ask).length > 5 && r.all.slice(r.at).filter((x) => x.bid).length > 5, 'hardly a size');
    await t.shot(page, 'ladder');
  });

  await t.step('a click is a limit order, with Ctrl a stop; both are in their rows', async () => {
    const buy = await rowAt(page, -4, 'buy');
    await page.mouse.click(buy.x, buy.y);
    const asked = await page.locator('.paper-ask').innerText();
    t.ok(/Buy limit/.test(asked) && /play money/.test(asked) && asked.replace(/,/g, '').includes(String(buy.price)), asked);
    await confirm(page);
    const a = await until(page, (x) => x.orders.length === 1, 'the limit order');
    t.equal([a.orders[0].side, a.orders[0].type, a.orders[0].limit], ['buy', 'limit', buy.price], 'the order');
    await page.waitForSelector(`.depth-line[data-row="${buy.row}"] .depth-own.buy`);
    const sell = await rowAt(page, -7, 'sell');
    await page.keyboard.down('Control');
    await page.mouse.click(sell.x, sell.y);
    await page.keyboard.up('Control');
    await page.check('.paper-ask input');
    await confirm(page);
    const b = await until(page, (x) => x.orders.length === 2, 'the stop');
    t.equal([b.orders[1].side, b.orders[1].type, b.orders[1].stop], ['sell', 'stop', sell.price], 'the stop');
    await page.waitForSelector(`.depth-line[data-row="${sell.row}"] .depth-own.sell`);
    // From here on nothing asks. A stop on the side it would fill at once is refused before it is sent.
    const wrong = await rowAt(page, -5, 'buy');
    await page.keyboard.down('Control');
    await page.mouse.click(wrong.x, wrong.y);
    await page.keyboard.up('Control');
    await page.waitForSelector('.toast');
    t.equal((await account(page)).orders.length, 2, 'orders after a stop on the wrong side');
    await t.shot(page, 'own-orders');
  });

  await t.step('the cross takes an order away; at the market; close all', async () => {
    await page.locator('.depth-own.buy button').click();
    await until(page, (x) => x.orders.length === 1, 'the cross');
    await page.fill('.depth-qty', '0.5');
    await page.keyboard.press('Tab');
    await page.click('.depth-market.buy');
    const a = await until(page, (x) => x.positions['BITSTAMP:BTCUSD'], 'the position');
    t.equal(a.positions['BITSTAMP:BTCUSD'].qty, 0.5, 'its size');
    await page.waitForFunction(() => /Long 0.5/.test(document.querySelector('.depth-position').textContent));
    await page.waitForSelector('.depth-price.held');
    await t.shot(page, 'position');
    await page.click('.depth-flat');
    await until(page, (x) => !x.positions['BITSTAMP:BTCUSD'] && x.orders.length === 0, 'close all');
    await page.waitForFunction(() => document.querySelector('.depth-flat').disabled && !document.querySelector('.depth-own'));
  });

  await t.step('the wheel moves the rows, Shift+Alt+C centres them, and they follow the price', async () => {
    const at = await rowAt(page, 0);
    await page.mouse.move(at.x, at.y);
    const from = await page.evaluate(centreNow);
    await page.mouse.wheel(0, -1000);
    await middle(page, (n) => n >= Number(from) + 25);
    await page.waitForSelector('[data-command="depth.centre"].active');
    await t.shot(page, 'moved');
    await page.keyboard.press('Alt+Shift+C');
    await middle(page, (n) => n === Number(from));
    // The price runs away; the rows follow, but not under the pointer.
    const push = (price) => fetch(`${t.server.url}/__fixture/price`, { method: 'POST', body: JSON.stringify({ symbol: COIN, price }) }).then((r) => t.ok(r.ok, `price: ${r.status}`));
    const last = await page.evaluate(() => window.__chartwick.chart().data.last.close);
    await push(last + 60);
    await page.waitForFunction((p) => Math.abs(Number(document.querySelector('.depth-price.last')?.textContent.replace(/,/g, '') ?? 0) - p) <= 2 || !document.querySelector('.depth-price.last'), last + 60);
    t.equal(await page.evaluate(centreNow), from, 'the middle row while the pointer is on the rows');
    await page.mouse.move(300, 300);
    await push(last + 62);
    await middle(page, (n) => n >= Number(from) + 25);
    await push(last);
    await middle(page, (n) => n < Number(from) + 10);
  });

  // --- Every entry of every menu
  const rowMenu = (by) => async () => rightClick(page, await rowAt(page, by));
  await clear(page);
  await page.evaluate(() => window.__chartwick.store.update((s) => { delete s.prefs['paper.confirm']; }));
  await rowMenu(-5)();
  await t.shot(page, 'menu-row');
  await page.keyboard.press('Escape');
  await every(page, 'depth.row', rowMenu(-5));
  const place = async (p = page) => {
    const { price } = await rowAt(p, -5);
    await order(p, { symbol: COIN, side: 'buy', type: 'limit', qty: 1, limit: price });
    await p.waitForSelector('.depth-own.buy');
  };
  const again = { read: ordersNow, undo: false, after: (p) => place(p) };
  await place();
  const flat = {
    'depth.cancelAt': again,
    'depth.flat': { ...again, click: async (p, open, item) => { await clickItem(p, open, item); await confirm(p); } },
    'paper.cancel': again,
    'paper.cancelSymbol': again,
    'paper.cancelAll': { ...again, click: async (p, open, item) => { await clickItem(p, open, item); await confirm(p); } },
    'paper.modify': checks['paper.order'],
    // The line of an order has its price with cents, the field as it is.
    'alert.create': dialog('.alert-dialog'),
    'paper.locate': { after: (p) => book(p) },
  };
  await every(page, 'depth.row, an order in it', rowMenu(-5), flat, ['depth.cancelAt', 'depth.flat']);
  const chip = async () => {
    // The rows are drawn anew with every answer of the server: found and measured in one go.
    const at = await page.waitForFunction(() => {
      const r = document.querySelector('.depth-own b')?.getBoundingClientRect();
      return r?.width > 0 && { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await rightClick(page, await at.jsonValue());
  };
  await every(page, 'orderLine in the ladder', chip, flat);
  const headMenu = async () => rightClick(page, await page.locator('.depth .panel-title').boundingBox().then((r) => ({ x: r.x + 20, y: r.y + r.height / 2 })));
  await headMenu();
  await t.shot(page, 'menu-head');
  await page.keyboard.press('Escape');
  const reopen = { 'panel.depth': plain(() => window.__chartwick.panels.isOpen('depth'), { after: async (p) => { await p.evaluate(() => window.__chartwick.panels.open('depth')); await book(p); } }) };
  await every(page, 'depth.head', headMenu, { ...flat, ...reopen });
  await clear(page);

  await t.step('the button for the height of the rows', async () => {
    await page.click('[data-open="step"]');
    await page.waitForSelector('.menu-item');
    await t.shot(page, 'steps');
    await page.locator('.menu-item:has(.menu-label:text-is("10"))').click();
    await page.waitForFunction(() => document.querySelector('[data-open="step"]').textContent.trim() === '10' && document.querySelector('.depth-rows').dataset.step === '10');
    const [a, b] = [await rowAt(page, 0), await rowAt(page, 1)];
    t.equal(b.price - a.price, 10, 'from row to row');
    await page.evaluate(() => window.__chartwick.store.update((s) => { delete s.prefs['depth.steps']; }));
  });

  await t.step('no book: it says why, and no rows are made up', async () => {
    for (const [symbol, words] of [['US:TEST', /Stock exchanges sell/], ['TVC:SPX', /index is calculated/], ['CME:NQ', /Futures exchanges sell/]]) {
      await show(page, symbol);
      await state(page, 'none');
      await page.waitForFunction((w) => new RegExp(w).test(document.querySelector('.depth-why').textContent), words.source);
      t.ok(await page.locator('.depth-rows').isHidden(), `rows for ${symbol}`);
    }
    await t.shot(page, 'none');
    await every(page, 'depth.head without a book', async () => rightClick(page, await page.locator('.depth-why').boundingBox().then((r) => ({ x: r.x + 80, y: r.y + 20 }))), { 'panel.depth': plain(() => window.__chartwick.panels.isOpen('depth'), { after: (p) => p.evaluate(() => window.__chartwick.panels.open('depth')) }) });
    await show(page, COIN);
    await book(page);
    await run(page, 'replay.fromHere', { time: await page.evaluate(() => window.__chartwick.chart().data.allSourceBars().at(-30).time) });
    await state(page, 'replay');
    await run(page, 'replay.exit');
    await book(page);
  });

  await t.step('light', async () => {
    await run(page, 'app.theme');
    await page.waitForSelector(':root[data-theme="light"]');
    await place();
    await t.shot(page, 'light');
    await clear(page);
  });

  const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN' });
  await t.step('on a phone: from its menu, a tap is an order, a finger moves the rows', async () => {
    await show(phone, COIN);
    await run(phone, 'panel.depth');
    await book(phone);
    await phone.waitForTimeout(300);
    const wide = await phone.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
    t.ok(wide[0] <= wide[1], `the page is ${wide[0]} wide`);
    await place(phone);
    await t.shot(phone, 'phone');
    const at = await rowAt(phone, -3, 'buy');
    await phone.touchscreen.tap(at.x, at.y);
    await phone.waitForSelector('.paper-ask');
    await t.shot(phone, 'phone-confirm');
    await phone.keyboard.press('Escape');
    await phone.waitForSelector('.dialog', { state: 'detached' });
    const from = Number(await phone.evaluate(centreNow));
    const cdp = await phone.context().newCDPSession(phone);
    const send = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: at.x, y, id: 1 }] });
    await send('touchStart', at.y);
    for (let i = 1; i <= 5; i++) await send('touchMove', at.y - i * 20);
    await send('touchEnd');
    await middle(phone, (n) => n === from - 5);
    t.equal(await phone.locator('.dialog').count(), 0, 'questions after a drag');
    await run(phone, 'depth.centre');
  });
  const hold = (by) => async () => {
    await phone.waitForTimeout(80);
    await longPress(phone, await rowAt(phone, by));
  };
  await phone.waitForSelector('.depth-own.buy');
  await hold(-5)();
  await t.shot(phone, 'phone-menu');
  await phone.keyboard.press('Escape');
  const zh = { 'depth.market': { after: async (p) => { await p.waitForSelector('.paper-ask'); await p.keyboard.press('Escape'); await p.waitForSelector('.dialog', { state: 'detached' }); } } };
  await every(phone, 'phone: depth.row, held', hold(-5), { ...flat, ...zh });
  await every(phone, 'phone: depth.head, held', async () => { await phone.waitForTimeout(80); const b = await phone.locator('.depth .panel-title').boundingBox(); await longPress(phone, { x: b.x + 20, y: b.y + b.height / 2 }); }, { ...flat, ...reopen, ...zh });

  await t.step('the exchange breaks off, or refuses: the old book is not left standing', async () => {
    await depthFeed(t, COIN, 'broken');
    await state(page, 'wait');
    await depthFeed(t, COIN, '');
    await book(page);
    await depthFeed(t, COIN, 'refused');
    await state(page, 'refused');
    await t.shot(page, 'refused');
  });

  t.equal(seen.failures, [], 'menus');
}
