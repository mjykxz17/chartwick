import { run, setField, start } from '../chart.mjs';
import { PHONE, ready } from '../lib.mjs';
import { clickItem, closeMenus, drawn, longPress, readMenu, rightClick, spot } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

/** The older prices of a stock with the dividends taken out of them, or left in. */
export default async function (t) {
  const page = await t.open();
  const open = (p = page) => p.evaluate(() => { const c = window.__chartwick.chart(); return { adj: c.adj ?? '', first: c.data.bars[0].open, last: c.data.last.close, n: c.data.length }; });
  const loaded = async (adj, p = page) => {
    await p.waitForFunction((a) => (window.__chartwick.chart().adj ?? '') === a, adj);
    await ready(p);
    await drawn(p);
  };
  const button = page.locator('.statusbar [data-command="chart.adj"]');
  const asked = [];
  // Before and after the hours of the exchange the label of that price asks for a minute's bar of its own.
  page.on('request', (r) => { const u = new URL(r.url()); if (u.pathname === '/api/bars' && u.searchParams.get('tf') === '1D') asked.push(u.searchParams.get('adj')); });

  await start(page, 'US:AAPL', '1D');
  const usual = await open();

  await t.step('ADJ is lit beside the scale switches of a stock, and there is none for an index', async () => {
    t.ok(await button.isVisible(), 'no mark');
    t.ok((await button.getAttribute('class')).includes('active'), 'not lit');
    await start(page, 'TVC:SPX', '1D');
    t.ok(await button.isHidden(), 'an index has no dividends');
    await start(page, 'US:AAPL', '1D');
  });

  await t.step('without it the older prices are higher by what was paid since, the newest are the same', async () => {
    asked.length = 0;
    await button.click();
    await loaded('splits');
    const raw = await open();
    t.equal(raw.last, usual.last, 'the newest price');
    t.ok(raw.first - usual.first > 0.9 && raw.first - usual.first < 3.1, `the first bar moved by ${raw.first - usual.first}`);
    t.ok(asked.length > 0 && asked.every((a) => a === 'splits'), `asked ${asked}`);
    t.ok(!(await button.getAttribute('class')).includes('active'), 'still lit');
    await t.shot(page, 'without');
  });

  await t.step('undo and the menus of both axes', async () => {
    await page.keyboard.press('Control+z');
    await loaded('');
    t.equal((await open()).first, usual.first, 'undone');
    for (const target of ['chart.priceAxis', 'chart.timeAxis']) {
      const menu = async () => rightClick(page, await spot(page, target));
      const item = (await readMenu(page, menu)).find((i) => i.id === 'chart.adj');
      t.equal(item?.checked, 'true', `${target}: the entry and its tick`);
      if (target === 'chart.priceAxis') {
        await menu();
        await t.shot(page, 'menu');
        await page.keyboard.press('Escape');
      }
      await clickItem(page, menu, item);
      await loaded('splits');
      await page.keyboard.press('Control+z');
      await loaded('');
    }
  });

  await t.step('an indicator is worked out on the bars that are shown', async () => {
    await run(page, 'indicator.add', { id: 'lib:sma', name: 'SMA' });
    const first = async () => {
      await page.waitForFunction(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().length === 1 && m.result(m.list()[0].key); });
      return page.evaluate(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.result(m.list()[0].key).plots[0].values.find((v) => v !== null); });
    };
    const before = await first();
    await run(page, 'chart.adj');
    await loaded('splits');
    await page.waitForFunction((b) => { const m = window.__chartwick.chart().plugin('indicators'); const r = m.result(m.list()[0].key); return r && r.plots[0].values.find((v) => v !== null) > b + 0.5; }, before);
  });

  await t.step('the settings have it too, and it is kept over a reload', async () => {
    await run(page, 'chart.settings', { tab: 'symbol' });
    await setField(page, 'series.dividends', true);
    await loaded('');
    await setField(page, 'series.dividends', false);
    await loaded('splits');
    await t.shot(page, 'settings');
    await page.locator('.dialog .btn.primary').click();
    await page.waitForTimeout(1500);
    await page.reload();
    await ready(page);
    t.equal((await open()).adj, 'splits', 'after a reload');
  });

  await t.step('on a phone by a long press, in Chinese', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await start(phone, 'US:AAPL', '1D');
    const was = (await open(phone)).adj;
    const menu = async () => longPress(phone, await spot(phone, 'chart.priceAxis', undefined, true));
    const item = (await readMenu(phone, menu)).find((i) => i.id === 'chart.adj');
    t.equal(item?.label, '按股息调整', 'the entry');
    await menu();
    await t.shot(phone, 'phone');
    await closeMenus(phone);
    await clickItem(phone, menu, item);
    await loaded(was ? '' : 'splits', phone);
  });
}
