/** The phone as a place to work: the panel beside the chart, the keyboard, sideways, the last step of a drawing, pages at 360 px. */
import { hands } from '../hands.mjs';
import { PHONE, ready } from '../lib.mjs';
import { touch } from '../menus.mjs';

const SIDE = { width: 844, height: 390 };
const SMALL = { width: 360, height: 740 };

export default async function (t) {
  const page = await t.open({ viewport: PHONE, touch: true });
  const u = hands(page);
  const run = (id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
  const box = (sel) => page.locator(`${sel} >> visible=true`).first().boundingBox();
  const right = () => page.evaluate(() => window.__chartwick.panels.current('right'));
  const button = (id) => `[data-panel-button="${id}"] >> visible=true`;
  const row = (s) => `.wl-row[data-symbol="${s}"]`;
  const range = () => page.evaluate(() => { const r = window.__chartwick.chart().lwc.timeScale().getVisibleLogicalRange(); return [r.from, r.to]; });
  const points = () => page.evaluate(() => window.__chartwick.chart().plugin('drawings').list()[0].points);
  const settle = () => page.waitForTimeout(350);
  /** The browser of this machine has no keyboard on the screen: the room it leaves is played. */
  const keyboard = (px) => page.evaluate((n) => {
    const v = window.visualViewport;
    if (n) Object.defineProperty(v, 'height', { configurable: true, get: () => document.documentElement.clientHeight - n });
    else delete v.height;
    v.dispatchEvent(new Event('resize'));
  }, px);

  // --- Beside the chart ----------------------------------------------------------------------------
  await t.step('the watchlist stands beside the chart and stays while symbols change', async () => {
    await u.tap(button('watchlist'));
    await page.waitForSelector(row('US:QQQ'));
    await settle();
    await u.tap('.dock-right .beside-btn');
    await settle();
    const chart = await box('.shell .chart-root');
    const list = await box('.dock-right');
    t.ok(chart.height > 250 && list.y >= chart.y + chart.height - 1, `chart ${JSON.stringify(chart)}, list ${JSON.stringify(list)}`);
    for (const s of ['US:QQQ', 'US:SPY']) {
      await u.tap(row(s));
      await page.waitForFunction((x) => window.__chartwick.chart().symbol === x && window.__chartwick.chart().data.length > 0, s);
      t.equal(await right(), 'watchlist', 'the list');
    }
    await t.shot(page, 'beside');
  });
  await t.step('it is there after a reload', async () => {
    await page.reload();
    await ready(page);
    await page.waitForSelector(row('US:SPY'));
    t.equal(await right(), 'watchlist', 'the list');
  });
  await t.step('sideways it stands at the side, and nothing lies under the edge', async () => {
    await page.setViewportSize(SIDE);
    await settle();
    const chart = await box('.shell .chart-root');
    const list = await box('.dock-right');
    t.ok(list.x >= chart.x + chart.width - 1 && chart.width > 250 && chart.height > 280, `chart ${JSON.stringify(chart)}, list ${JSON.stringify(list)}`);
    t.ok((await page.locator('.statusbar >> visible=true').count()) === 0, 'the status bar takes room');
    await t.shot(page, 'sideways');
    await page.setViewportSize(PHONE);
    await settle();
  });
  await t.step('and over the chart again', async () => {
    await u.tap('.dock-right .beside-btn');
    await settle();
    await u.tap(row('US:QQQ'));
    await page.waitForFunction(() => window.__chartwick.panels.current('right') === null);
  });

  // --- Turning ---------------------------------------------------------------------------------------
  await t.step('turned and turned back the chart shows the same bars', async () => {
    await page.waitForFunction(() => { const c = window.__chartwick.chart(); return c.symbol === 'US:QQQ' && !c.stale && !c.loading && c.data.length > 0; }); // until then it shows the bars of the symbol before
    await u.swipe({ x: 100, y: 420 }, { x: 300, y: 425 });
    await page.waitForTimeout(900);
    const [, to] = await range();
    await page.setViewportSize(SIDE);
    await settle();
    await page.setViewportSize(PHONE);
    await settle();
    const [, after] = await range();
    t.ok(Math.abs(after - to) < 2, `the last bar was ${to}, is ${after}`);
    await u.tap('.nav-latest >> visible=true');
  });

  // --- What was typed ----------------------------------------------------------------------------------
  await t.step('Back does not throw away what was typed; the second time it does', async () => {
    await run('alert.create');
    await page.waitForSelector('.alert-dialog');
    await settle();
    await page.locator('.alert-dialog textarea').scrollIntoViewIfNeeded();
    await u.tap('.alert-dialog textarea');
    await u.type('look at this');
    await page.setViewportSize(SIDE);
    await settle();
    await page.setViewportSize(PHONE);
    await settle();
    await u.back();
    await page.waitForSelector('.toast');
    t.equal(await page.locator('.alert-dialog textarea').inputValue(), 'look at this', 'the text');
    await t.shot(page, 'typed');
    await page.waitForTimeout(200);
    await u.back();
    await page.waitForFunction(() => !document.querySelector('.alert-dialog'));
  });

  // --- The keyboard ----------------------------------------------------------------------------------------
  await t.step('the buttons of a dialog and the field stand above the keyboard', async () => {
    await run('alert.create');
    await page.waitForSelector('.alert-dialog');
    await settle();
    await page.locator('.alert-dialog textarea').scrollIntoViewIfNeeded();
    await u.tap('.alert-dialog textarea');
    await keyboard(336);
    await settle();
    const above = PHONE.height - 336 + 1;
    for (const sel of ['.alert-dialog .btn.primary', '.alert-dialog textarea']) {
      const b = await box(sel);
      t.ok(b.y >= 0 && b.y + b.height <= above, `${sel} ends at ${b.y + b.height}, the keyboard begins at ${above}`);
    }
    await t.shot(page, 'keyboard');
    await keyboard(0);
    await settle();
    const b = await box('.alert-dialog');
    t.equal(Math.round(b.y + b.height), PHONE.height, 'the lower end afterwards');
    await u.tap('.alert-dialog .dialog-head .icon-btn:last-child');
    await page.waitForFunction(() => !document.querySelector('.dialog'));
  });
  await t.step('no field makes the phone zoom in', async () => {
    for (const id of ['alert.create', 'paper.order', 'chart.settings']) {
      await run(id);
      await page.waitForSelector('.dialog input >> visible=true');
      const small = await page.evaluate(() => [...document.querySelectorAll('.dialog :is(input:not([type="checkbox"], [type="radio"], [type="range"], [type="color"]), select, textarea)')].filter((e) => e.offsetWidth > 0 && parseFloat(getComputedStyle(e).fontSize) < 16).map((e) => e.outerHTML.slice(0, 80)));
      t.equal(small, [], `letters under 16 px in ${id}`);
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.dialog'));
    }
  });

  // --- The last step of a drawing --------------------------------------------------------------------------
  await t.step('a line, its points moved step by step, undo in the bar', async () => {
    await u.tap('[data-open="drawing"]');
    await page.waitForSelector('.menu-sheet .menu-item');
    await settle();
    await u.tap('.menu-sheet .menu-item:has(.menu-label:text-is("Trend line"))');
    await page.waitForSelector('.aimbar:not([hidden])');
    await u.tap({ x: 110, y: 500 });
    await u.swipe({ x: 200, y: 550 }, { x: 290, y: 450 });
    await u.tap({ x: 270, y: 380 });
    await page.waitForFunction(() => window.__chartwick.chart().plugin('drawings').list().length === 1);
    const [a, b] = await points();
    await u.tap('[data-bar="move"]');
    await u.tap('[data-bar="nudge-what"]');
    await page.waitForSelector('.nudge-ring:not([hidden])');
    await u.tap('[data-bar="nudge-up"]');
    const [a1, b1] = await points();
    t.ok(a1.p > a.p && a1.t === a.t, `up: ${JSON.stringify([a, a1])}`);
    t.equal(b1, b, 'the other point');
    await u.tap('[data-bar="nudge-left"]');
    t.ok((await points())[0].t < a.t, 'one bar to the left');
    // Held, it goes on by itself.
    const at = await box('[data-bar="nudge-down"]');
    await touch(page, { x: at.x + at.width / 2, y: at.y + at.height / 2 }, 900);
    const held = (await points())[0].p;
    t.ok(held < a1.p - 3 * (a1.p - a.p), `held it went from ${a1.p} to ${held}`);
    await t.shot(page, 'nudge');
    await u.tap('[data-bar="nudge-close"]');
    await page.waitForSelector('[data-bar="settings"]');
  });
  await t.step('a grip does not jump to the finger', async () => {
    const at = await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const m = c.plugin('drawings');
      const d = m.list()[0];
      const g = m.context(d.pane);
      const r = c.root.getBoundingClientRect();
      const p = c.panes.rect(d.pane);
      return { x: r.left + p.left + g.x(d.points[1].t), y: r.top + p.top + g.y(d.points[1].p) };
    });
    const [, before] = await points();
    // Beside the middle by nine pixels, and along by whole bars only
    await touch(page, { x: at.x, y: at.y + 9 }, 0, async (send) => {
      for (let i = 1; i <= 10; i++) await send('touchMove', [{ x: at.x - i * 4, y: at.y + 9, id: 1 }]);
    });
    const [, after] = await points();
    t.ok(after.t < before.t, 'it has not moved');
    const px = await page.evaluate(([x, y]) => { const c = window.__chartwick.chart().plugin('drawings'); const g = c.context(c.list()[0].pane); return Math.abs(g.y(x) - g.y(y)); }, [before.p, after.p]);
    t.ok(px < 3, `its price went ${px} px along`);
  });
  await t.step('undo is one tap', async () => {
    const [, before] = await points();
    await u.tap('.topbar [data-command="edit.undo"].only-phone');
    await page.waitForFunction((x) => window.__chartwick.chart().plugin('drawings').list()[0]?.points[1].t !== x, before.t);
  });

  // --- Pages on the smallest phone ------------------------------------------------------------------------
  await t.step('at 360 px nothing of the pages and panels lies beside the screen', async () => {
    await page.setViewportSize(SMALL);
    for (const id of ['paper', 'tester', 'pine', 'watchlist', 'alerts', 'news', 'details']) {
      await page.evaluate((x) => window.__chartwick.panels.open(x), id);
      await settle();
      t.equal(await page.evaluate(() => document.documentElement.scrollWidth), SMALL.width, `the page with ${id}`);
      if (id !== 'paper') continue;
      const cut = await page.evaluate(() => { const e = document.querySelector('.paper-tabs'); return e.scrollWidth - e.clientWidth; });
      t.ok(cut <= 1, `the tabs of paper trading are cut by ${cut} px`);
      await t.shot(page, 'paper-360');
    }
    await page.setViewportSize(PHONE);
    await page.evaluate(() => { for (const a of ['right', 'bottom']) window.__chartwick.panels.close(a); });
  });
  await t.step('the picture of a payoff is on the first screen and stays there', async () => {
    await run('options.payoff', { symbol: 'US:AAPL' });
    await page.click('[data-plan="bullCall"]:not([disabled])');
    await page.waitForSelector('[data-leg="1"]');
    const seen = async (when) => { const b = await box('.opt-box[data-chart="payoff"] .st-plot'); t.ok(b.y > 40 && b.y + b.height < PHONE.height, `${when}: ${JSON.stringify(b)}`); };
    await seen('at first');
    await page.locator('[data-leg="1"] input').first().scrollIntoViewIfNeeded();
    await seen('at the legs');
    await t.shot(page, 'payoff');
  });
}
