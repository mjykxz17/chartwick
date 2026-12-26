import { run, serverHelpers } from '../checks-panels.mjs';
import { leave, PHONE, until } from '../lib.mjs';
import { closeMenus, longPress } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const calm = (page) => page.waitForFunction(() => document.querySelector('.mk-grid:not(.busy) .mk-row'));
const pref = (page, name) => page.evaluate((n) => window.__chartwick.store.get().prefs[`markets.${n}`], name);
const item = (text) => `.menu-item:has(.menu-label:text-is("${text}"))`;
const first = (page) => page.locator('.mk-row[aria-rowindex="2"]').getAttribute('data-symbol');
const symbol = (page) => page.evaluate(() => window.__chartwick.chart().symbol);
/** Names of columns that do not have room for themselves */
const cut = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.mk-head .mk-cell')].flatMap((c) => {
      const b = c.querySelector('.mk-sort');
      const s = getComputedStyle(c);
      const room = c.getBoundingClientRect().width - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
      return b.scrollWidth > b.clientWidth + 1 || b.getBoundingClientRect().width > room + 1 ? [`${b.textContent.trim()} (${b.scrollWidth} px in ${Math.round(room)})`] : [];
    }),
  );
const headMenu = async (page, col) => { await page.locator(`.mk-head [data-col="${col}"]`).click({ button: 'right' }); await page.waitForSelector('.menu-pop'); };

/** Names of columns have room; a distance in percent; order by several columns; sets of columns with a name; the screener beside the chart; an alert on a screen */
export default async function (t) {
  for (const lang of ['en-US', 'zh-CN']) {
    await t.step(`the names of the columns have room in every market, ${lang}`, async () => {
      const page = await t.open({ lang });
      await run(page, 'markets.screener');
      const found = [];
      for (const market of ['stocks', 'funds', 'coins', 'pairs', 'pools']) {
        await run(page, 'markets.view', { tab: 'screener', market });
        await page.waitForSelector(`.mk-market.active[data-market="${market}"]`);
        await page.waitForSelector('.mk-head [data-col="price"]');
        for (const [width, height] of [[1280, 800], [1440, 900], [1920, 1080], [390, 844]]) {
          await page.setViewportSize({ width, height });
          for (const x of await cut(page)) found.push(`${market} ${width}: ${x}`);
        }
        await page.setViewportSize({ width: 1440, height: 900 });
        if (market === 'stocks') await t.shot(page, `stocks-${lang}`);
      }
      t.equal(found, [], 'names that are cut off');
      await page.context().close();
    });
  }

  const page = await t.open();
  await serverHelpers(page);
  await run(page, 'markets.view', { tab: 'screener', market: 'stocks' });
  await until(page, async () => (await (await fetch('/api/markets/stocks?limit=1')).json()).state === 'ok', undefined, { timeout: 60_000 });
  await run(page, 'markets.refresh');
  await calm(page);

  await t.step('Shift and a click: one more column to sort by', async () => {
    await page.click('.mk-head [data-col="sector"] .mk-sort');
    await page.click('.mk-head [data-col="pct"] .mk-sort', { modifiers: ['Shift'] });
    t.equal((await pref(page, 'screen')).then, [{ col: 'pct', up: false }], 'the largest first');
    const want = await page.evaluate(async () => (await (await fetch('/api/markets/stocks?sort=sector&dir=asc&then=pct:desc&limit=8')).json()).rows.map((r) => [r.symbol, r.sector, r.pct]));
    await until(page, (s) => document.querySelector('.mk-row[aria-rowindex="2"]')?.dataset.symbol === s, want[0][0]);
    t.ok(want.every((r, i) => i === 0 || r[1] !== want[i - 1][1] || r[2] <= want[i - 1][2]), JSON.stringify(want));
    t.equal([await page.locator('.mk-head [data-col="sector"] .mk-order').textContent(), await page.locator('.mk-head [data-col="pct"] .mk-order').textContent()], ['1', '2'], 'their places');
    t.equal(await cut(page), [], 'and the names still have room');
    await t.shot(page, 'order');
    await page.click('.mk-head [data-col="pct"] .mk-sort', { modifiers: ['Shift'] });
    t.equal((await pref(page, 'screen')).then, [{ col: 'pct', up: true }], 'turned round');
    await page.click('.mk-head [data-col="pct"] .mk-sort', { modifiers: ['Shift'] });
    t.equal((await pref(page, 'screen')).then, [], 'taken away');
    await headMenu(page, 'pct');
    await page.hover(item('Then by this'));
    await page.click(`${item('Sort descending')} >> nth=1`); // the first one is of the menu itself
    await until(page, () => window.__chartwick.store.get().prefs['markets.screen'].then.length === 1);
    await page.click('.mk-head [data-col="cap"] .mk-sort');
    t.equal((await pref(page, 'screen')).then, [], 'a plain click begins anew');
    await calm(page);
  });

  await t.step('at least so many percent below another column', async () => {
    await headMenu(page, 'price');
    await page.click(item('Add condition'));
    await page.selectOption('.mk-cond [name="op"]', 'lt');
    await page.selectOption('.mk-cond [name="right"]', 'yearHigh');
    await page.fill('.mk-cond [name="by"]', '150');
    await page.click('.mk-cond [type="submit"]');
    await page.waitForSelector('.mk-wrong:has-text("percentage")');
    await page.fill('.mk-cond [name="by"]', '20');
    await t.shot(page, 'by');
    await page.click('.mk-cond [type="submit"]');
    await page.waitForSelector('.mk-pill:has-text("over 20% below")');
    await calm(page);
    const rows = await page.evaluate(async () => (await (await fetch('/api/markets/stocks?f=price:lt:yearHigh:20&limit=50')).json()).rows.map((r) => [r.price, r.yearHigh]));
    t.ok(rows.length > 5 && rows.every(([p, high]) => p < high * 0.8), JSON.stringify(rows.slice(0, 3)));
    await run(page, 'markets.newScreen');
    await calm(page);
  });

  await t.step('a set of columns with a name of its own', async () => {
    await run(page, 'markets.columnSet', { set: 'day' });
    const cols = (await pref(page, 'screen')).cols;
    await headMenu(page, 'price');
    await page.hover(item('My column sets'));
    await page.click(item('Save these columns as a set…'));
    await page.fill('.dialog input', 'Morning');
    await page.keyboard.press('Enter');
    await until(page, () => window.__chartwick.store.get().prefs['markets.colsets']?.[0]?.name === 'Morning');
    await run(page, 'markets.columnSet', { set: 'overview' });
    await page.waitForSelector('.mk-head [data-col="gap"]', { state: 'detached' });
    await page.click('[data-pill="columns"]');
    await page.fill('.find-input', 'morn');
    await t.shot(page, 'set');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.mk-head [data-col="gap"]');
    t.equal((await pref(page, 'screen')).cols, cols, 'the same columns');
    await closeMenus(page);
    await run(page, 'markets.deleteColumns', { name: 'Morning' });
    await page.click('.dialog .btn.danger');
    await until(page, () => window.__chartwick.store.get().prefs['markets.colsets'].length === 0);
    await run(page, 'markets.columnSet', { set: 'overview' });
    await calm(page);
  });

  await t.step('beside the chart: the arrow keys go through the result', async () => {
    await page.click('.mk-bar [data-command="markets.beside"]');
    await page.waitForSelector('.mk-page', { state: 'detached' });
    await page.waitForSelector('.screen-side .mk-row');
    const one = await first(page);
    await page.click('.screen-side .mk-row[aria-rowindex="2"]');
    await until(page, (s) => window.__chartwick.chart().symbol === s, one);
    await page.keyboard.press('ArrowDown');
    const two = await page.locator('.screen-side .mk-row[aria-rowindex="3"]').getAttribute('data-symbol');
    await until(page, (s) => window.__chartwick.chart().symbol === s, two);
    await page.waitForSelector(`.screen-side .mk-row.current[data-symbol="${two}"]`);
    await t.shot(page, 'beside');
    // Its keys are the chart's while it is here.
    const before = await pref(page, 'screen');
    await run(page, 'chart.symbol', undefined);
    await closeMenus(page);
    t.equal(await page.evaluate(() => ['markets.save', 'markets.undo', 'markets.newScreen'].map((id) => window.__chartwick.commands.get(id)?.keys ?? null)), [null, null, null], 'no keys taken');
    t.equal(await pref(page, 'screen'), before);

    await page.click('.screen-side [data-side="bar"]');
    await page.waitForSelector('.screen-side .mk-bar');
    await page.click('.screen-side [data-pill="screens"]');
    await page.click(`${item('Top gainers')} >> nth=-1`);
    await until(page, async () => document.querySelector('.screen-side .mk-row[aria-rowindex="2"]')?.dataset.symbol === (await (await fetch('/api/markets/stocks?sort=pct&dir=desc&f=pct:0:&limit=1')).json()).rows[0].symbol);
    await page.click('.screen-side [data-side="bar"]');
    t.ok(/Top gainers/.test(await page.locator('.scan-side-what').textContent()), 'what is shown is said');

    await page.click('.screen-side .mk-row[aria-rowindex="4"]', { button: 'right' });
    await page.waitForSelector('.menu-pop');
    t.equal(await page.locator('.menu-pop :text("Small charts")').count(), 0, 'nothing that does nothing here');
    await t.shot(page, 'beside-menu');
    await closeMenus(page);
    await page.locator('.screen-side .mk-head [data-col="price"]').click({ button: 'right' });
    await page.click(`.menu-pop ${item('Sort ascending')} >> nth=0`);
    await until(page, () => window.__chartwick.store.get().prefs['markets.screen'].sort === 'price');

    // Another market, and the page over it and gone again.
    await page.click('.screen-side [data-side="market"]');
    await page.click(item('Crypto'));
    await page.waitForSelector('.screen-side .mk-row[data-symbol="BTCUSDT"]');
    await page.click('.screen-side [data-side="large"]');
    await page.waitForSelector('.mk-page .mk-row[data-symbol="BTCUSDT"]');
    t.equal(await page.locator('.screen-side .mk-grid').count(), 0, 'only one asks');
    await run(page, 'markets.view', { tab: 'screener', market: 'stocks' });
    await page.waitForSelector('.mk-page .mk-row[data-symbol^="US:"]'); // Escape before that calls it off
    await page.keyboard.press('Escape');
    await page.waitForSelector('.screen-side .mk-row[data-symbol^="US:"]');
  });

  await t.step('an alert on a screen', async () => {
    await run(page, 'markets.screen', { preset: 'gainers' });
    await page.click('.screen-side [data-side="bar"]');
    await page.click('.screen-side [data-pill="screens"]');
    await page.click(item('Alert on this screen…'));
    // It has no name yet.
    await page.fill('.dialog input', 'Risers');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.dialog [data-f="target"]');
    t.equal(await page.locator('.dialog [data-f="target"]').evaluate((el) => (el.selectedOptions ?? el.querySelector('select').selectedOptions)[0].textContent), 'Risers', 'the screen');
    await t.shot(page, 'alert');
    await page.click('.dialog .btn.primary');
    await until(page, async () => (await (await fetch('/api/alerts')).json()).alerts.some((a) => a.conditions[0].left.event?.kind === 'enters'));
    const { doc, alert } = await page.evaluate(async () => {
      const { alert } = { alert: (await (await fetch('/api/alerts')).json()).alerts.find((a) => a.conditions[0].left.event?.kind === 'enters') };
      return { alert, doc: (await (await fetch('/api/docs/screener?full=1')).json()).docs.find((d) => d.id === alert.conditions[0].left.event.flow) };
    });
    t.ok(/f=pct%3A0%3A|f=pct:0:/.test(doc.data.ask), doc.data.ask);
    t.ok(!alert.error && alert.symbol === '', JSON.stringify(alert));
    await run(page, 'panel.alerts');
    await page.waitForSelector(':text("Risers") >> visible=true');
    await t.shot(page, 'alert-list');
    // Deleted, the alert says why it waits for nothing.
    await page.evaluate((id) => fetch(`/api/docs/screener/${id}`, { method: 'DELETE' }), doc.id);
  });
  await leave(page);

  await t.step('on a phone, in Chinese, by long press', async () => {
    const zh = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await run(zh, 'markets.view', { tab: 'screener', market: 'stocks' });
    await calm(zh);
    const b = await zh.locator('.mk-head [data-col="price"]').boundingBox();
    await longPress(zh, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
    await zh.tap(item('相同时再按它排'));
    await zh.tap(`${item('降序')} >> nth=-1`); // a sheet has one page at a time
    await until(zh, () => window.__chartwick.store.get().prefs['markets.screen'].then.some((x) => x.col === 'price'));
    await run(zh, 'markets.beside');
    await zh.waitForSelector('.screen-side .mk-row');
    t.ok(await zh.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'not wider than the screen');
    await t.shot(zh, 'phone');
    const want = await zh.locator('.screen-side .mk-row[aria-rowindex="3"]').getAttribute('data-symbol');
    await zh.tap('.screen-side .mk-row[aria-rowindex="3"]');
    await until(zh, (s) => window.__chartwick.chart().symbol === s, want);
  });
}
