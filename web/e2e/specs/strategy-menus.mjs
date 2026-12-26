import { chartChecks } from '../checks.mjs';
import { home, plain } from '../checks-strategy.mjs';
import { PHONE, ready } from '../lib.mjs';
import { clickEvery, closeMenus, drawn, longPress, rightClick, spot } from '../menus.mjs';
import { MACD, openTab, plainChart, report, steps } from './strategy.mjs';

export const serverArgs = ['-tick', '0'];

const run = (page, id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
const tab = () => document.querySelector('[data-panel="tester"] .st-tabs .tab.active')?.dataset.tab ?? null;
const add = [MACD, { id: 'lib:strat_supertrend', name: 'Supertrend Strategy' }];
const indicators = () => window.__chartwick.chart().snapshot().indicators;

const checks = {
  ...chartChecks,
  // From a fill or a trade: the bars after it go, and come back at the end.
  'replay.fromHere': plain(() => window.__chartwick.chart().replay?.time ?? null, {
    want: (_i, _b, now) => now !== null,
    after: async (page) => {
      await run(page, 'replay.exit');
      await page.waitForFunction(() => window.__chartwick.chart().replay === null);
      await ready(page);
      await home(page);
    },
  }),
  'indicator.remove': plain(indicators, { after: async (page) => { await run(page, 'edit.undo'); await page.waitForFunction(() => document.querySelector('.st-tabs')); await home(page); } }),
  'indicator.source': plain(() => document.querySelector('.panel[data-panel="pine"]:not([hidden])') !== null, { after: home }),
  'panel.toggle': plain(() => document.querySelector('.dock-bottom').hidden, { after: home }),
  'panel.resetSize': plain(() => document.querySelector('.dock-bottom').offsetHeight, { before: (page) => page.evaluate(() => window.__chartwick.panels.setSize('bottom', 420)) }),
};

async function prepare(page) {
  await plainChart(page);
  for (const x of add) await run(page, 'indicator.add', x);
  await page.waitForFunction(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().length === 2 && m.list().every((i) => m.result(i.key)?.strategy); });
  await page.evaluate(() => { window.first = window.__chartwick.chart().plugin('indicators').list()[0].key; });
  await home(page);
}
async function optimise(page) {
  await openTab(page, 'optimize');
  await page.locator('[data-vary]').first().check();
  await page.click('.st-optimize .btn.primary');
  await page.waitForSelector('.st-optimize .st-row', { timeout: 60_000 });
  // Until the last run is in, the rows are made anew again and again.
  await page.waitForFunction(() => !document.querySelector('.st-optimize progress')?.checkVisibility(), undefined, { timeout: 60_000 });
}

/** Clicks every entry of every menu of the strategy tester, then opens them by a long press on a phone. */
export default async function (t) {
  const page = await t.open();
  await prepare(page);
  const seen = { clicked: [], disabled: [], failures: [] };
  const all = steps(t);
  const on = (selector, id) => async () => {
    if (id && (await page.evaluate(tab)) !== id) { await openTab(page, id); await report(page); }
    // What a run or a tab has just brought is drawn in the next frame, with rows of its own.
    await drawn(page);
    // Scrolling closes a menu, also when its event comes just after the click: first there, then the click.
    await page.locator(selector).first().scrollIntoViewIfNeeded();
    await drawn(page);
    await page.locator(selector).first().click({ button: 'right' });
    await page.waitForSelector('.menu-pop');
  };
  const every = async (name, open) => {
    await all.step(name, async () => {
      await open();
      await t.shot(page, `menu-${name.replace(/\W+/g, '-')}`);
      await page.keyboard.press('Escape');
      await clickEvery(t, page, name, open, checks, seen);
    });
  };
  await all.step('a click after the submenu has opened under the resting pointer leaves it open', async () => {
    await on('.st-name')();
    const row = page.locator('.menu-pop .menu-item[aria-haspopup="menu"]').first();
    await row.hover();
    await page.waitForFunction(() => document.querySelectorAll('.menu-pop').length === 2);
    await row.click();
    await page.waitForTimeout(300);
    t.equal(await page.locator('.menu-pop').count(), 2, 'open menu levels');
    await closeMenus(page);
    await page.waitForFunction(() => !document.querySelector('.menu-pop'));
  });
  await all.step('closed while a report is on its way, the tester has it when it is opened again', async () => {
    const path = '**/api/strategy/report';
    let asked;
    const first = new Promise((ok) => (asked = ok));
    await page.route(path, async (r) => { asked(); await new Promise((ok) => setTimeout(ok, 700)); await r.continue().catch(() => undefined); });
    await page.evaluate(() => { const c = window.__chartwick.chart(); window.__chartwick.commands.run('strategy.open', { chart: c, ids: [c.plugin('indicators').list()[1].key] }); });
    await first;
    for (let i = 0; i < 2; i++) await page.evaluate(() => window.__chartwick.panels.toggle('tester'));
    await report(page);
    t.ok(/^Supertrend/.test(await page.locator('.st-name span').first().textContent()), 'the other strategy');
    // The same with a higher commission: not the numbers of before.
    const profit = () => page.locator('[data-tile="netProfit"] dd').innerText();
    await openTab(page, 'overview');
    const before = await profit();
    const next = page.waitForRequest((r) => r.url().endsWith('/api/strategy/report') && r.postDataJSON().strategy?.commissionValue === 0.5);
    await page.evaluate(() => { const m = window.__chartwick.chart().plugin('indicators'); m.apply(m.list().map((i, n) => (n === 1 ? { ...i, strategy: { commissionValue: 0.5 } } : i))); });
    await next;
    for (let i = 0; i < 2; i++) await page.evaluate(() => window.__chartwick.panels.toggle('tester'));
    await report(page);
    await page.waitForTimeout(1500);
    t.ok((await profit()) !== before, `still ${before} with a higher commission`);
    await page.evaluate(() => { const m = window.__chartwick.chart().plugin('indicators'); m.apply(m.list().map(({ strategy: _, ...i }) => i)); });
    await page.unroute(path);
    await home(page);
  });
  await every('strategy', on('.st-name'));
  await every('panel.tab', on('.panel-btn[data-panel-button="tester"]:visible'));
  await every('strategy.chart (equity)', on('.st-body canvas', 'overview'));
  await every('strategy.chart (analysis)', on('.st-body canvas', 'analysis'));
  await every('strategy.trade', on('.st-row', 'trades'));
  await every('strategy.header', on('.st-grid-head [data-column="pnl"]', 'trades'));
  await page.evaluate(() => { const p = window.__chartwick.panels; p.setSize('bottom', 260); });
  await every('strategy.mark', async () => rightClick(page, await spot(page, 'strategy.mark')));
  await every('legend.indicator', async () => { await page.locator('.legend-row[data-row] .legend-title').first().click({ button: 'right' }); await page.waitForSelector('.menu-pop'); });
  await all.step('a run of the optimiser', () => optimise(page));
  await every('strategy.trial', on('.st-optimize .st-row', 'optimize'));

  t.save('clicked.txt', [...seen.clicked, '', 'Greyed out:', ...seen.disabled].join('\n'));
  console.log(`  ${seen.clicked.length} entries clicked, ${seen.disabled.length} greyed out`);

  await all.step('long press at 390 px', async () => {
    for (const c of t.pages.splice(0)) await c.close();
    const phone = await t.open({ viewport: PHONE, touch: true });
    await prepare(phone);
    const press = async (name, point) => {
      await longPress(phone, point);
      await t.shot(phone, `press-${name}`);
      t.ok((await phone.locator('.menu-sheet .menu-item').count()) > 1, `no sheet for ${name}`);
      await phone.keyboard.press('Escape');
      await phone.waitForFunction(() => !document.querySelector('.menu-sheet'));
    };
    const middle = async (selector) => {
      await drawn(phone);
      const b = await phone.locator(selector).first().boundingBox();
      return { x: b.x + Math.min(b.width / 2, 120), y: b.y + b.height / 2 };
    };
    await press('name', await middle('.st-name'));
    await press('equity', await middle('.st-body canvas'));
    await openTab(phone, 'trades');
    await phone.waitForSelector('.st-row');
    await press('trade', await middle('.st-row'));
    await press('header', await middle('.st-grid-head [data-column="time"]'));
    // The menu of the row works, not only opens.
    await longPress(phone, await middle('.st-row'));
    await phone.locator('.menu-sheet .menu-item[data-item="strategy.trade.locate"]').click();
    await phone.evaluate(() => { if (!document.querySelector('.dock-bottom')?.hidden) window.__chartwick.panels.toggle('tester'); });
    await phone.waitForTimeout(500);
    await t.shot(phone, 'phone-located');
    await press('mark', await spot(phone, 'strategy.mark', undefined, true));
  });
  if (seen.failures.length > 0) throw new Error(`${seen.failures.length} entries failed:\n    ${seen.failures.join('\n    ')}`);
  all.end();
}
