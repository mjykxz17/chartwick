import { ready, until } from '../lib.mjs';
import { drawn as frames } from '../menus.mjs';

/** Panes the user has put into another order than their indicators were added in: the page opens again, and with that order. */
export default async function (t) {
  const page = await t.open();
  const panes = () => page.evaluate(() => window.__chartwick.chart().panes.ids());
  const drawn = () => page.evaluate(() => window.__chartwick.chart().panes.ids().map((id) => window.__chartwick.chart().panes.rect(id)?.top ?? -1));
  const run = (id, arg) => page.evaluate(([c, a]) => window.__chartwick.commands.run(c, a), [id, arg]);
  const again = async (what) => {
    const want = await panes();
    // The layout is saved a moment after the change.
    await page.waitForTimeout(2500);
    for (let i = 0; i < 3; i++) {
      await page.reload();
      await ready(page);
      await until(page, (n) => window.__chartwick.chart().panes.ids().length === n, want.length);
      t.equal(await panes(), want, `${what}: the order after opening again`);
      const tops = await drawn();
      t.ok(tops.every((y, k) => y >= 0 && (k === 0 || y > tops[k - 1])), `${what}: from top to bottom: ${tops}`);
    }
  };

  await t.step('two panes, the lower one moved up', async () => {
    for (const [id, name] of [['lib:rsi', 'RSI'], ['lib:macd', 'MACD']]) await run('indicator.add', { id, name });
    await until(page, () => window.__chartwick.chart().panes.ids().length === 3);
    const [, , last] = await panes();
    await run('pane.up', { pane: last });
    t.equal((await panes())[1], last, 'moved');
    await again('two');
    await t.shot(page, 'two');
  });

  await t.step('four panes, turned round', async () => {
    for (const [id, name] of [['lib:cci', 'CCI'], ['lib:atr', 'ATR']]) await run('indicator.add', { id, name });
    await until(page, () => window.__chartwick.chart().panes.ids().length === 5);
    const own = (await panes()).slice(1);
    for (let i = 1; i < own.length; i++) for (let k = 0; k < i; k++) await run('pane.up', { pane: own[i] });
    t.equal((await panes()).slice(1), own.reverse(), 'turned round');
    await again('four');
    await t.shot(page, 'four');
  });

  await t.step('the prices below a pane', async () => {
    const [, first] = await panes();
    await run('pane.up', { pane: first });
    await again('prices');
  });

  await t.step('steps back: a pane made by a click elsewhere is one, a line dragged by hand is another', async () => {
    const label = () => page.evaluate(() => window.__chartwick.workspace.undo.undoLabel);
    const heights = () => page.evaluate(() => window.__chartwick.chart().panes.ids().map((id) => window.__chartwick.chart().panes.rect(id).height));
    // As a click in a menu does it: the pointer goes up, the command runs, and only then what waited for the pointer.
    const labels = await page.evaluate(async () => {
      const out = [];
      for (let i = 0; i < 12; i++) {
        for (const e of ['pointerdown', 'pointerup']) document.body.dispatchEvent(new PointerEvent(e, { bubbles: true }));
        window.__chartwick.commands.run('indicator.add', { id: i % 2 ? 'lib:rsi' : 'lib:macd', name: 'New' });
        await new Promise((r) => setTimeout(r, i * 7));
        for (const e of ['pointerdown', 'pointerup']) document.body.dispatchEvent(new PointerEvent(e, { bubbles: true }));
        await new Promise((r) => setTimeout(r, 200));
        out.push(window.__chartwick.workspace.undo.undoLabel);
        window.__chartwick.commands.run('edit.undo');
      }
      return out;
    });
    t.equal(labels, labels.map(() => 'Add New'), 'the last step after each');

    // The panes are laid out again in the frame after the last step back.
    await frames(page);
    const box = await page.locator('.shell .chart-root canvas >> visible=true').first().boundingBox();
    const [top, below] = await page.evaluate(() => window.__chartwick.chart().panes.ids().slice(0, 2).map((id) => window.__chartwick.chart().panes.rect(id)));
    const before = await heights();
    const y = box.y + (top.top + top.height + below.top) / 2;
    await page.mouse.move(box.x + 300, y);
    await page.mouse.down();
    await page.mouse.move(box.x + 300, y - 40, { steps: 6 });
    await page.mouse.up();
    await until(page, () => window.__chartwick.workspace.undo.undoLabel === 'Change pane height');
    const after = await heights();
    t.ok(Math.abs(before[0] - after[0] - 40) < 4, `dragged by 40: ${before} → ${after}`);
    await run('edit.undo');
    await until(page, (h) => Math.abs(window.__chartwick.chart().panes.rect(window.__chartwick.chart().panes.ids()[0]).height - h) < 3, before[0]);
    t.ok((await label()) !== 'Change pane height', 'one step');
  });
}
