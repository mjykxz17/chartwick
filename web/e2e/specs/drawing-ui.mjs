import { PHONE } from '../lib.mjs';
import { at, click, draw, drawings, plot, run, selected } from './drawing.mjs';

const label = (page, text) => page.locator('.menu-item').filter({ has: page.locator(`.menu-label:text-is("${text}")`) }).last();
const style = async (page, i = 0) => (await drawings(page))[i].style;
const row = (page, id) => page.locator(`[data-object="${id}"]`);

export default async function (t) {
  const page = await t.open();
  const r = await plot(page);

  await t.step('left toolbar: flyout, last tool, favourites', async () => {
    await page.hover('[data-draw="shapes"]');
    await page.locator('.draw-slot:has([data-draw="shapes"]) .draw-more').click();
    await page.waitForSelector('.draw-flyout .menu-item');
    await t.shot(page, 'flyout');
    await label(page, 'Ellipse').click();
    await click(page, r, 0.3, 0.4);
    await click(page, r, 0.45, 0.4);
    await click(page, r, 0.4, 0.5);
    t.equal((await drawings(page)).map((d) => d.tool), ['ellipse'], 'drawn from the flyout');
    t.equal(await page.getAttribute('[data-draw="shapes"]', 'aria-label'), 'Ellipse', 'the button keeps the last tool');
    await page.click('[data-draw="shapes"]', { button: 'right' });
    await page.locator('.menu-row:has(.menu-label:text-is("Rectangle")) .icon-btn').click();
    await page.waitForSelector('.favbar [data-bar="rectangle"]');
    await page.click('.favbar [data-bar="rectangle"]');
    await click(page, r, 0.6, 0.3);
    await click(page, r, 0.7, 0.45);
    t.equal((await drawings(page)).length, 2, 'drawn from the favourites');
    const grip = await page.locator('.favbar .float-grip').boundingBox();
    await page.mouse.move(grip.x + 5, grip.y + 10);
    await page.mouse.down();
    await page.mouse.move(grip.x - 200, grip.y - 90, { steps: 6 });
    await page.mouse.up();
    const now = await page.locator('.favbar .float-grip').boundingBox();
    t.ok(Math.abs(now.x - grip.x + 205) < 8, 'the bar was dragged');
    await run(page, 'drawing.removeAll');
  });

  await t.step('quick toolbar', async () => {
    await draw(page, r, 'rectangle', [0.3, 0.35, 0.5, 0.6]);
    await page.waitForSelector('.quickbar:not([hidden])');
    await page.click('.quickbar [data-bar="fillColor"]');
    await page.waitForSelector('.popover');
    await t.shot(page, 'colour');
    await page.locator('.popover .color-cell').first().click();
    await page.keyboard.press('Escape');
    t.ok((await style(page)).fillColor, 'the filling changed');
    await page.click('.quickbar [data-bar="width"]');
    await label(page, '4 px').click();
    t.equal((await style(page)).width, 4, 'width');
    await page.click('.quickbar [data-bar="dash"]');
    await label(page, 'Dashed').click();
    t.equal((await style(page)).dash, 'dashed', 'line style');
    await page.click('.quickbar [data-bar="lock"]');
    t.equal((await drawings(page))[0].locked, true, 'locked');
    await page.click('.quickbar [data-bar="lock"]');
    await page.click('.quickbar [data-bar="more"]');
    await page.waitForSelector('.context-menu .menu-item');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.quickbar:not([hidden])'));
    // A new one looks like the last one.
    await draw(page, r, 'rectangle', [0.6, 0.35, 0.7, 0.6]);
    t.equal((await style(page, 1)).width, 4, 'the last style is used again');
    // A page over the charts covers the bars of the drawings as well.
    await page.waitForSelector('.quickbar', { state: 'visible' });
    await page.evaluate(() => window.__chartwick.commands.run('markets.open'));
    await page.waitForSelector('.mk-page');
    t.equal(await page.locator('.quickbar').isVisible(), false, 'the quick bar over a market page');
    await page.evaluate(() => window.__chartwick.commands.run('markets.open'));
    await page.waitForSelector('.quickbar', { state: 'visible' });
  });

  await t.step('settings: live preview, cancel, OK, one undo', async () => {
    const [first] = await drawings(page);
    await run(page, 'drawing.settings', { ids: [first.id], tab: 'style' });
    await page.waitForSelector('.drawing-settings');
    await t.shot(page, 'settings-style');
    await page.locator('.drawing-settings .form-row .segment').first().click();
    const live = (await style(page)).width;
    t.ok(live !== 4, `shown at once (${live})`);
    await page.locator('.drawing-settings .btn', { hasText: 'Cancel' }).click();
    t.equal((await style(page)).width, 4, 'cancel takes it back');
    await run(page, 'drawing.settings', { ids: [first.id], tab: 'points' });
    await page.waitForSelector('.drawing-settings [data-key="points.p0.price"]');
    await t.shot(page, 'settings-points');
    await page.fill('.drawing-settings [data-key="points.p0.price"] input', '6000');
    await page.locator('.drawing-settings .btn', { hasText: 'OK' }).click();
    t.equal((await drawings(page))[0].points[0].p, 6000, 'price from the dialog');
    await run(page, 'edit.undo');
    t.equal((await drawings(page))[0].points[0].p, first.points[0].p, 'one undo');
    await run(page, 'drawing.settings', { ids: [first.id], tab: 'text' });
    await page.fill('.drawing-settings textarea', 'Range');
    await t.shot(page, 'settings-text');
    await page.locator('.drawing-settings .btn', { hasText: 'OK' }).click();
    t.equal((await drawings(page))[0].text, 'Range', 'text');
    await run(page, 'drawing.settings', { ids: [first.id], tab: 'visibility' });
    await page.locator('.drawing-settings [data-key="vis.D.on"] input[type=checkbox]').click();
    await t.shot(page, 'settings-visibility');
    await page.locator('.drawing-settings .btn', { hasText: 'OK' }).click();
    t.equal(await page.evaluate(() => window.__chartwick.chart().plugin('drawings').drawings('main').length), 1, 'not shown on days');
    await run(page, 'edit.undo');
  });

  await t.step('settings of several, shift by a price', async () => {
    const list = await drawings(page);
    await run(page, 'drawing.settings', { ids: list.map((d) => d.id), tab: 'shift' });
    await page.fill('.drawing-settings [data-key="shift.add"] input', '100');
    await t.shot(page, 'settings-shift');
    await page.locator('.drawing-settings .btn', { hasText: 'OK' }).click();
    const after = await drawings(page);
    t.ok(after.every((d, i) => Math.abs(d.points[0].p - list[i].points[0].p - 100) < 0.011), 'all moved by 100');
  });

  await t.step('templates', async () => {
    const [first] = await drawings(page);
    await run(page, 'drawing.template.save', { ids: [first.id] });
    await page.fill('.dialog input', 'Mine');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.toast');
    await run(page, 'drawing.template.reset', { ids: [first.id] });
    t.equal(await style(page), {}, 'reset');
    await page.evaluate((id) => window.__chartwick.chart().plugin('drawings').select([id]), first.id);
    await page.click('.quickbar [data-bar="template"]');
    await label(page, 'Mine').click();
    t.equal((await style(page)).width, 4, 'applied');
    await run(page, 'drawing.removeAll');
  });

  await t.step('object tree', async () => {
    await draw(page, r, 'trendline', [0.2, 0.3, 0.3, 0.6]);
    await draw(page, r, 'rectangle', [0.4, 0.3, 0.5, 0.6]);
    await draw(page, r, 'ellipse', [0.6, 0.4, 0.7, 0.6]);
    const [a, b, c] = (await drawings(page)).map((d) => d.id);
    await run(page, 'panel.objects');
    await page.waitForSelector('.tree-row');
    const order = () => page.locator('.tree-row').evaluateAll((els) => els.map((e) => e.dataset.object));
    t.equal((await order()).filter((x) => [a, b, c].includes(x)), [c, b, a], 'the top one first');
    await row(page, a).click();
    await row(page, b).click({ modifiers: ['Control'] });
    t.equal((await selected(page)).sort(), [a, b].sort(), 'two lines, two drawings');
    await row(page, a).click({ button: 'right' });
    await label(page, 'Group').click();
    await page.waitForSelector('.tree-row.group');
    await t.shot(page, 'tree');
    const g = await page.locator('.tree-row.group').getAttribute('data-object');
    await row(page, g).dblclick();
    await page.fill('.tree-name', 'Levels');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.tree-row.group .tree-title')?.textContent === 'Levels');
    await row(page, g).hover();
    await row(page, g).locator('[data-command="drawing.hide"]').click();
    t.equal((await drawings(page)).filter((d) => d.hidden).length, 2, 'the group is hidden');
    await row(page, g).hover();
    await row(page, g).locator('[data-command="drawing.hide"]').click();
    await row(page, c).dragTo(row(page, g), { targetPosition: { x: 60, y: 15 } });
    t.equal((await drawings(page)).filter((d) => d.group === g).length, 3, 'dropped into the group');
    await row(page, c).dragTo(row(page, a), { targetPosition: { x: 60, y: 26 } });
    t.equal((await drawings(page))[0].id, c, 'dropped below the lowest one');
    await page.fill('.tree-search input', 'ell');
    await page.waitForFunction(() => document.querySelectorAll('.tree-row').length === 2);
    await page.fill('.tree-search input', '');
    await page.waitForFunction((id) => document.querySelector(`[data-object="${id}"]`), a);
    await row(page, a).click();
    await page.waitForTimeout(500);
    await row(page, a).locator('.tree-title').click();
    await page.fill('.tree-name', 'Support');
    await page.keyboard.press('Enter');
    t.equal((await drawings(page)).find((d) => d.id === a).name, 'Support', 'renamed in place');
    await row(page, g).click({ button: 'right' });
    const items = await page.locator('.context-menu .menu-label').allTextContents();
    console.log(`    group: ${items.join(' | ')}`);
    await label(page, 'Ungroup').click();
    t.equal((await drawings(page)).filter((d) => d.group).length, 0, 'the group is gone, the drawings stay');
    t.equal((await drawings(page)).length, 3, 'all three');
    await run(page, 'drawing.removeAll');
    await run(page, 'panel.objects');
  });

  await t.step('icons and emoji', async () => {
    await page.click('[data-draw="icons"]', { button: 'right' });
    await page.waitForSelector('.symbol-picker .symbol');
    await t.shot(page, 'emoji');
    await page.locator('.symbol[data-symbol="🔥"]').first().click();
    await click(page, r, 0.3, 0.4);
    await page.click('[data-draw="icons"]', { button: 'right' });
    await page.locator('.symbol-picker .tab', { hasText: 'Icon' }).click();
    await t.shot(page, 'icons');
    await page.locator('.symbol[data-symbol="anchor"]').first().click();
    await click(page, r, 0.5, 0.4);
    const [a, b] = await drawings(page);
    t.equal([a.style.emoji, b.style.glyph], ['🔥', 'anchor'], 'the chosen symbols');
    // The corner grip makes it larger.
    const [x, y] = at(r, 0.5, 0.4);
    const grip = await page.evaluate((id) => {
      const m = window.__chartwick.chart().plugin('drawings');
      const [c, ctx] = [m.get(id).points[0], m.context('main')];
      return { x: ctx.x(c.t) + 20, y: ctx.y(c.p) + 20 };
    }, b.id);
    await page.mouse.move(r.x + grip.x, r.y + grip.y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y + 60, { steps: 5 });
    await page.mouse.up();
    t.ok((await style(page, 1)).size > 100, 'larger');
    await page.mouse.click(x, y, { button: 'right' });
    await label(page, 'Change symbol…').click();
    await page.locator('.symbol[data-symbol="rocket"]').first().click();
    t.equal((await style(page, 1)).glyph, 'rocket', 'another symbol');
    await t.shot(page, 'symbols');
    await run(page, 'drawing.removeAll');
  });

  await t.step('table', async () => {
    await run(page, 'drawing.tool.table');
    await click(page, r, 0.3, 0.3);
    const [x, y] = at(r, 0.3, 0.3);
    await page.mouse.dblclick(x + 20, y + 14);
    // It gets the focus a moment after it is there; letters typed before go to the chart.
    await page.waitForSelector('.draw-text-editor:focus');
    await page.keyboard.type('Level');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Price');
    await page.keyboard.press('Control+Enter');
    const cells = async () => (await drawings(page))[0].data.cells;
    t.equal((await cells())[0], ['Level', 'Price', ''], 'typed into two cells');
    await page.mouse.click(x + 120, y + 14, { button: 'right' });
    await label(page, 'Insert row above').click();
    t.equal((await cells()).map((c) => c[1]), ['', 'Price', '', ''], 'a row more');
    await page.mouse.click(x + 20, y + 14, { button: 'right' });
    await label(page, 'Remove column').click();
    t.equal((await cells())[1], ['Price', ''], 'a column less');
    await t.shot(page, 'table');
    await run(page, 'drawing.removeAll');
  });

  await t.step('a picture stays after a reload', async () => {
    await draw(page, r, 'image', [0.3, 0.3, 0.5, 0.4]);
    const [d] = await drawings(page);
    t.ok(/^img-/.test(d.data.image), 'the drawing only names the picture');
    await page.evaluate(() => window.__chartwick.docs?.flush?.());
    await page.waitForTimeout(1500);
    await page.reload();
    await page.waitForFunction(() => window.__chartwick?.chart()?.plugin('drawings').list().length === 1);
    await page.waitForTimeout(500);
    await t.shot(page, 'picture');
    await run(page, 'drawing.removeAll');
  });

  await t.step('two tabs at once', async () => {
    const other = await page.context().newPage();
    await other.goto(t.server.url);
    await other.waitForFunction(() => window.__chartwick?.chart()?.data.length > 0);
    const r2 = await plot(other);
    await Promise.all([draw(page, r, 'trendline', [0.2, 0.3, 0.3, 0.6]), draw(other, r2, 'rectangle', [0.4, 0.3, 0.5, 0.6])]);
    const both = (p) => p.waitForFunction(() => window.__chartwick.chart().plugin('drawings').list().map((d) => d.tool).sort().join() === 'rectangle,trendline');
    await both(page);
    await both(other);
    const id = (await drawings(page)).find((d) => d.tool === 'trendline').id;
    await run(page, 'drawing.remove', { ids: [id] });
    await other.waitForFunction(() => window.__chartwick.chart().plugin('drawings').list().length === 1);
    await other.close();
    await run(page, 'drawing.removeAll');
  });

  await t.step('indicator pane, log scale, the future', async () => {
    await run(page, 'indicator.add', { id: 'lib:rsi', name: 'RSI' });
    const pane = await page.waitForFunction(() => window.__chartwick.chart().panes.ids().find((i) => i !== 'main' && window.__chartwick.chart().plugin('indicators').valuesIn(i, window.__chartwick.chart().data.last.srcTo).length > 0) && window.__chartwick.chart().panes.ids().find((i) => i !== 'main')).then((h) => h.jsonValue());
    await page.waitForTimeout(500);
    const p = await plot(page, pane);
    await run(page, 'drawing.tool.trendline');
    await click(page, p, 0.3, 0.3);
    await click(page, p, 0.6, 0.7);
    const [d] = await drawings(page);
    t.equal(d.pane, pane, 'it belongs to that pane');
    t.ok(d.points.every((x) => x.p > -20 && x.p < 120), `in the scale of the pane (${d.points.map((x) => x.p)})`);
    for (const id of ['drawing.magnet.strong', 'drawing.magnet.plots']) await run(page, id);
    await run(page, 'drawing.tool.hray');
    await click(page, p, 0.4, 0.2);
    const [near, value] = await page.evaluate((id) => {
      const c = window.__chartwick.chart();
      const ray = c.plugin('drawings').list().find((x) => x.tool === 'hray');
      const bar = c.data.bars[c.data.indexAt(ray.points[0].t)];
      return [ray.points[0].p, c.plugin('indicators').valuesIn(id, bar.srcTo)];
    }, pane);
    t.ok(value.includes(near), `it holds on to the line of the indicator (${near} of ${value})`);
    for (const id of ['drawing.magnet.strong', 'drawing.magnet.plots']) await run(page, id);
    await run(page, 'drawing.tool.vline');
    await click(page, await plot(page), 0.5, 0.5);
    await run(page, 'chart.scale.log');
    const m = await plot(page);
    await draw(page, m, 'fib', [0.7, 0.3, 0.98, 0.6]);
    const last = await page.evaluate(() => window.__chartwick.chart().data.last.time);
    const fib = (await drawings(page)).find((x) => x.tool === 'fib');
    t.ok(Math.max(...fib.points.map((x) => x.t)) > last, 'a point after the last bar');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    await t.shot(page, 'panes-log');
    await run(page, 'chart.scale.log');
    await run(page, 'drawing.removeAll');
    await run(page, 'indicator.removeAll');
  });

  await t.step('with a finger', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true });
    await phone.tap('[data-open="drawing"]');
    await phone.waitForSelector('.menu-sheet .menu-item');
    await t.shot(phone, 'phone-tools');
    await phone.locator('.menu-item').filter({ hasText: 'Lines' }).tap();
    await phone.locator('.menu-item').filter({ has: phone.locator('.menu-label:text-is("Trend line")') }).tap();
    await phone.waitForSelector('.aimbar:not([hidden])');
    const pr = await plot(phone);
    const before = (await drawings(phone)).length;
    await phone.touchscreen.tap(...at(pr, 0.5, 0.5));
    const cdp = await phone.context().newCDPSession(phone);
    const [x, y] = at(pr, 0.6, 0.7);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - i * 10, y: y - i * 14 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await t.shot(phone, 'phone-aim');
    await phone.touchscreen.tap(...at(pr, 0.5, 0.5));
    const list = await drawings(phone);
    t.equal(list.length, before + 1, 'two taps, one line');
    t.ok(list.at(-1).points[0].t > list.at(-1).points[1].t, 'the second point where the cross was dragged to');
    await phone.waitForTimeout(200);
    await t.shot(phone, 'phone-selected');
  });
}
