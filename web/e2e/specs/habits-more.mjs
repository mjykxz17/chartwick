import { hands, habits } from '../hands.mjs';
import { until } from '../lib.mjs';
import { spot } from '../menus.mjs';

/**
 * The second half of an ordinary day on a desktop: alerts, comparing, indicators, four charts, replay, pictures, and
 * undoing all of it. See habits.mjs.
 */
export default async function (t) {
  const page = await t.open();
  const u = hands(page);
  const { habit, save } = habits(t, page, u);
  const shows = ([symbol, tf]) => { const c = window.__chartwick.chart(); return c.symbol === symbol && (!tf || c.tf === tf) && c.data.length > 0 && !document.querySelector('.cell-notice.loading:not([hidden])'); };
  const alerts = () => page.evaluate(async () => (await (await fetch('/api/alerts')).json()).alerts);
  const indicators = () => page.evaluate(() => window.__chartwick.chart().snapshot().indicators.map((i) => i.id));
  const has = (ids) => { const l = window.__chartwick.chart().snapshot().indicators.map((i) => i.id); return ids.length === l.length && ids.every((x) => l.includes(x)); };
  const closed = () => !document.querySelector('.dialog, .menu-pop');
  const item = (id) => `.menu-pop [data-item="${id}"]`;
  const A = { x: 480, y: 540 };
  const B = { x: 780, y: 400 };
  const mid = { x: 630, y: 470 };
  await u.type('nvda');
  await u.key('Enter');
  await page.waitForFunction(shows, ['US:NVDA']);

  // --- Alerts -----------------------------------------------------------------------------
  const had = (await alerts()).length;
  const made = (n) => until(page, async (k) => (await (await fetch('/api/alerts')).json()).alerts.length === k, n);
  await habit('Alt+A and Enter: an alert at the price under the mouse', 2, async () => { await u.move(mid); await u.key('Alt+a'); await page.waitForSelector('.alert-dialog'); await u.key('Enter'); }, closed);
  await made(had + 1);
  await habit('the "+" at the price axis, then "Add alert"', 3, async () => {
    await u.move({ x: 700, y: 300 });
    await u.move({ x: 704, y: 302 });
    await u.click('.plus-btn');
    await u.click(item('alert.create'));
    await page.waitForSelector('.alert-dialog');
    await u.key('Enter');
  }, closed);
  await made(had + 2);
  await page.mouse.move(A.x, A.y);
  const levels = async () => JSON.stringify((await (await fetch('/api/alerts')).json()).alerts.map((a) => a.conditions[0].right.value).sort());
  const set = await page.evaluate(levels);
  const same = async (yes) => { for (let i = 0; (((await page.evaluate(levels)) === set) !== yes); i++) { t.ok(i < 100, `the prices are ${yes ? 'not as before' : 'the same'}`); await page.waitForTimeout(50); } };
  await habit('the line of an alert is dragged', 1, () => u.drag({ x: 640, y: mid.y }, { x: 640, y: mid.y - 60 }), closed);
  await same(false);
  await habit('and Ctrl+Z puts it back', 1, () => u.key('Control+z'), closed);
  await same(true);
  await u.key('Alt+t');
  await u.click(A);
  await u.move(mid);
  await u.click(B);
  await habit('an alert on the line just drawn', 2, async () => { await u.click('[data-bar="alert"]'); await page.waitForSelector('.alert-dialog'); await t.shot(page, 'alert-on-line'); await u.key('Enter'); }, closed);
  await made(had + 3);
  t.ok(/rend line/.test(JSON.stringify((await alerts()).map((a) => a.name ?? a))) || (await alerts()).some((a) => JSON.stringify(a.conditions).includes('drawing')), 'the third watches the line');
  await u.key('Escape');

  // --- Compare ----------------------------------------------------------------------------
  await habit('compare: the button, a symbol, Enter', 3, async () => {
    await u.click('.topbar [data-command="compare.add"]');
    await page.waitForSelector('.search-dialog');
    await u.type('msft');
    await u.key('Enter');
  }, () => (window.__chartwick.chart().snapshot().compares ?? []).some((c) => c.symbol === 'US:MSFT'));
  await page.waitForTimeout(600);
  t.equal(await page.locator('.tooltip').count(), 0, 'a tooltip of the button the mouse still lies on');
  await t.shot(page, 'compare');
  await habit('and away with Ctrl+Z', 1, () => u.key('Control+z'), () => (window.__chartwick.chart().snapshot().compares ?? []).length === 0);

  // --- Indicators -------------------------------------------------------------------------
  await habit('two indicators in one go: "/", name, Enter, name, Enter, Escape', 6, async () => {
    await u.key('/');
    await page.waitForSelector('.ind-dialog .ind-row');
    await u.type('rsi');
    await u.key('Enter');
    await page.waitForFunction(has, ['lib:rsi']);
    await u.type('ema');
    await u.key('Enter');
    await page.waitForFunction(has, ['lib:rsi', 'lib:ema']);
    await t.shot(page, 'indicators');
    await u.key('Escape');
  }, closed);
  const length = () => page.evaluate(() => JSON.stringify(window.__chartwick.chart().snapshot().indicators.map((i) => i.inputs)));
  const was = await length();
  await habit('its length: double click on the name, the number, Enter', 3, async () => {
    await u.double('.legend-row:has-text("RSI") .legend-title');
    await page.waitForSelector('.ind-settings');
    await page.waitForFunction(() => document.activeElement?.matches('.ind-settings input[type=number]'));
    await t.shot(page, 'length');
    await u.type('21');
    await u.key('Enter');
  }, closed);
  t.ok((await length()) !== was && /21/.test(await length()), `the inputs: ${await length()}`);
  const curve = await spot(page, 'indicator', undefined);
  await habit('its curve is chosen and deleted', 2, async () => { await u.click(curve); await u.key('Delete'); }, () => window.__chartwick.chart().snapshot().indicators.length === 1);
  await habit('Ctrl+Z', 1, () => u.key('Control+z'), has, ['lib:rsi', 'lib:ema']);
  await habit('it moves to the pane of the price', 3, async () => {
    await u.move('.legend-row:has-text("RSI") .legend-title');
    await u.click('.legend-row:has-text("RSI") [data-action="more"]');
    await u.move('.menu-pop .menu-item:has-text("Move to")');
    await u.click('.menu-pop .menu-item:has-text("Move to")');
    await u.click('.menu-pop .menu-item:has-text("Pane above")');
  }, () => window.__chartwick.chart().panes.ids().length === 1);
  await t.shot(page, 'moved');
  await u.key('Control+z');
  await page.waitForFunction(() => window.__chartwick.chart().panes.ids().length === 2);
  const ema = '.legend-row:has-text("EMA")';
  await u.move(`${ema} .legend-title`);
  await habit('the eye in the legend hides it', 1, () => u.click(`${ema} [data-action="visible"]`), () => window.__chartwick.chart().snapshot().indicators.some((i) => i.id === 'lib:ema' && i.visible === false));
  await u.click(`${ema} [data-action="visible"]`);
  await habit('the bin takes it away', 1, () => u.click(`${ema} [data-action="remove"]`), has, ['lib:rsi']);
  await u.key('Control+z');
  await page.waitForFunction(has, ['lib:rsi', 'lib:ema']);
  const pane = () => page.evaluate(() => { const c = window.__chartwick.chart(); const b = c.root.getBoundingClientRect(); const r = c.panes.rects().at(-1); return { x: b.left + r.left + 200, y: b.top + r.top + r.height - 8 }; });
  await habit('a double click fills the chart with a pane', 1, async () => u.double(await pane()), () => window.__chartwick.chart().panes.rects().length === 1);
  await page.waitForTimeout(300);
  t.equal(await page.locator('.paper-quick-box:visible').count(), 0, 'buy and sell over the legend of the pane');
  await t.shot(page, 'pane-alone');
  await habit('and another gives all back', 1, async () => u.double(await pane()), () => window.__chartwick.chart().panes.rects().length === 2);
  t.equal(await page.locator('.paper-quick-box:visible').count(), 1, 'buy and sell are back');
  await page.waitForTimeout(300);
  const edge = await page.evaluate(() => { const c = window.__chartwick.chart(); const r = c.panes.rects(); return { y: c.root.getBoundingClientRect().top + r[1].top - 1, h: r[1].height }; });
  await habit('the line between the panes is dragged', 1, () => u.drag({ x: 500, y: edge.y }, { x: 500, y: edge.y - 80 }), (h) => window.__chartwick.chart().panes.rects()[1].height > h + 50, edge.h);

  // --- Undo of everything -------------------------------------------------------------------
  const now = () => page.evaluate(() => { const c = window.__chartwick.chart(); return [c.symbol, c.tf, c.type, c.scales.api().options().mode, c.snapshot().indicators.length, c.plugin('drawings').list().length]; });
  const base = await now();
  await u.type('aapl'); await u.key('Enter'); await page.waitForFunction(shows, ['US:AAPL']);
  await u.type('4h'); await u.key('Enter'); await page.waitForFunction(shows, ['US:AAPL', '4h']);
  await habit('another chart type', 2, async () => { await u.click('.topbar [data-open="types"]'); await u.click('.menu-pop .menu-item:has-text("Area")'); }, () => window.__chartwick.chart().type === 'area');
  await habit('Alt+L: the logarithmic scale', 1, () => u.key('Alt+l'), () => window.__chartwick.chart().scales.api().options().mode === 1);
  await u.move({ x: 600, y: 300 }); await u.key('Alt+h'); await page.waitForFunction(() => window.__chartwick.chart().plugin('drawings').list().length === 1);
  await habit('Ctrl+Z five times takes back line, scale, chart type, interval and symbol', 5, async () => { for (let i = 0; i < 5; i++) await u.key('Control+z'); }, shows, ['US:NVDA', '1D']);
  t.equal(await now(), base, 'as before');
  await habit('and Ctrl+Y five times brings all back', 5, async () => { for (let i = 0; i < 5; i++) await u.key('Control+y'); }, shows, ['US:AAPL', '4h']);
  t.equal((await now()).slice(2), ['area', 1, base[4], 1], 'type, scale, indicators, drawings');
  for (let i = 0; i < 5; i++) await u.key('Control+z');
  await page.waitForFunction(shows, ['US:NVDA', '1D']);

  // --- Replay -------------------------------------------------------------------------------
  const last = () => window.__chartwick.chart().data.last?.time;
  const newest = await page.evaluate(last);
  await habit('replay: the button and a click on the bar', 2, async () => { await u.click('.topbar [data-command="replay.toggle"]'); await page.waitForSelector('.replay-bar'); await u.click({ x: 640, y: 300 }); }, (x) => window.__chartwick.chart().replay !== null && window.__chartwick.chart().data.last?.time < x, newest);
  const cut = await page.evaluate(last);
  await habit('Shift+→ goes one bar on', 1, () => u.key('Shift+ArrowRight'), (x) => window.__chartwick.chart().data.last.time > x, cut);
  await habit('Shift+↓ plays and stops', 2, async () => { const x = await page.evaluate(last); await u.key('Shift+ArrowDown'); await page.waitForFunction((y) => window.__chartwick.chart().data.last.time > y, x); await u.key('Shift+ArrowDown'); }, () => window.__chartwick.chart().replay !== null);
  const symbol = await page.evaluate(() => window.__chartwick.chart().symbol);
  await t.step('the space bar does not end the replay by pressing its button again', async () => {
    await u.click('.wl-row[data-symbol="US:NVDA"]');
    await page.keyboard.press('Space');
    await page.waitForTimeout(500);
    t.ok(await page.evaluate(() => window.__chartwick.chart().replay !== null), `the replay is over (${symbol})`);
  });
  await habit('out of the replay', 1, () => u.click('.replay-bar [data-command="replay.exit"]'), () => window.__chartwick.chart().replay === null);

  // --- Four charts --------------------------------------------------------------------------
  await habit('four charts', 2, async () => { await u.click('.topbar [data-open="arrangements"]'); await u.click('.arrangement[data-grid="4"]'); }, () => { const w = window.__chartwick.workspace; return w.all().length === 4 && w.all().every((c) => c.data.length > 0); });
  if (!(await page.locator('[data-sync]').count())) await u.click('.topbar [data-open="arrangements"]');
  await habit('symbol and crosshair in step', 3, async () => { await u.click('[data-sync="symbol"]'); await u.click('[data-sync="crosshair"]'); await u.key('Escape'); }, () => { const { symbol, crosshair } = window.__chartwick.workspace.sync; return symbol && crosshair; });
  const cell = await page.locator('.grid .cell').nth(3).boundingBox();
  await habit('a click into one, a symbol typed: all follow', 3, async () => { await u.click({ x: cell.x + 200, y: cell.y + 200 }); await u.type('msft'); await u.key('Enter'); }, () => window.__chartwick.workspace.all().every((c) => c.symbol === 'US:MSFT' && c.data.length > 0));
  await habit('the crosshair is on all four', 0, async () => { await u.move({ x: cell.x + 200, y: cell.y + 180 }); await u.move({ x: cell.x + 220, y: cell.y + 190 }); }, () => window.__chartwick.workspace.all().every((c) => c.crosshair));
  await t.shot(page, 'four');
  await habit('Alt+Enter: this one alone, and back', 2, async () => { await u.key('Alt+Enter'); await page.waitForFunction(() => document.querySelectorAll('.grid .cell:not([hidden])').length === 1 || [...document.querySelectorAll('.grid .cell')].filter((e) => e.offsetWidth > 0).length === 1); await u.key('Alt+Enter'); }, () => [...document.querySelectorAll('.grid .cell')].filter((e) => e.offsetWidth > 0).length === 4);

  // --- The layout ---------------------------------------------------------------------------
  await habit('Ctrl+S saves, and says so', 1, () => u.key('Control+s'), () => [...document.querySelectorAll('.toast')].some((e) => /saved/.test(e.textContent)));
  await habit('"." lists the layouts, with the keyboard in the search', 1, () => u.key('.'), () => document.activeElement?.matches('.layout-search') ?? false);
  await u.key('Escape');
  await habit('the whole screen for the chart', 1, () => u.key('Shift+f'), () => document.fullscreenElement !== null);
  await habit('a symbol typed there', 2, async () => { await u.type('aapl'); await u.key('Enter'); }, shows, ['US:AAPL']);
  await u.type('msft'); await u.key('Enter'); await page.waitForFunction(shows, ['US:MSFT']);
  await habit('and back', 1, () => u.key('Shift+f'), () => document.fullscreenElement === null);

  // --- Pictures -----------------------------------------------------------------------------
  await habit('Alt+S: a link to a picture in the clipboard', 1, () => u.key('Alt+s'), () => [...document.querySelectorAll('.toast')].some((e) => /copied/i.test(e.textContent)));
  await t.step('Ctrl+Alt+S: the picture as a file', async () => {
    const [file] = await Promise.all([page.waitForEvent('download'), u.key('Control+Alt+s')]);
    t.ok(/\.png$/.test(file.suggestedFilename()), file.suggestedFilename());
  });
  await t.step('the page as it was after a reload', async () => {
    await page.waitForTimeout(1500);
    await page.reload();
    await page.waitForFunction(() => { const w = window.__chartwick?.workspace; return w && w.all().length === 4 && w.all().every((c) => c.symbol === 'US:MSFT' && c.data.length > 0); });
  });
  t.equal(await indicators(), ['lib:rsi', 'lib:ema'], 'the indicators after it');
  save();
}
