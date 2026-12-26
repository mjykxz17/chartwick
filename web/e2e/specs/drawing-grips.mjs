/** Every tool on every kind of scale: each grip goes where the mouse takes it, the body moves as a whole, and one undo brings each back. */
import { drawn } from '../menus.mjs';
import { draw, drawings, plot, run, still, toolList } from './drawing.mjs';

const SCALES = process.env.SCALES?.split(',') ?? ['normal', 'log', 'percent'];
/** Grips that keep a rule of their tool instead of going where the mouse is: on the line of the regression, square to the axis, the shape of a picture, the close of a bar */
const RULES = { regression: /./, rotated: /^p2/, ellipse: /^p2/, gannfixed: /^p1/, option: /./, 'option-put': /./, 'option-short-call': /./, 'option-short-put': /./, expectedmove: /./, image: /./ };

const gripsOf = (page) =>
  page.evaluate(() => {
    const c = window.__chartwick.chart();
    const m = c.plugin('drawings');
    const d = m.list()[0];
    const r = c.panes.rect(d.pane);
    const root = c.root.getBoundingClientRect();
    return m.layer(d.pane).grips(d).map((h) => ({ id: h.id, side: Boolean(h.square) || /^(ew|ns)-resize$/.test(h.cursor ?? ''), x: root.left + r.left + h.x, y: root.top + r.top + h.y }));
  });
const state = async (page) => {
  const [d] = await drawings(page);
  return d && JSON.stringify([d.points, d.style, d.data, d.text]);
};
const drag = async (page, from, to) => {
  await page.mouse.move(from.x, from.y, { steps: 2 });
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
};
/** A place on its line or text, away from the grips. */
const body = (page) =>
  page.evaluate(() => {
    const c = window.__chartwick.chart();
    const m = c.plugin('drawings');
    const d = m.list()[0];
    const layer = m.layer(d.pane);
    const r = c.panes.rect(d.pane);
    const root = c.root.getBoundingClientRect();
    const far = layer.grips(d);
    for (const soft of [false, true])
      for (let y = 60; y < r.height - 60; y += 4)
        for (let x = 60; x < r.width - 90; x += 4) {
          const hit = layer.hit({ x, y }, false);
          if (!hit || hit.d.id !== d.id || hit.handle || (hit.fill && !soft) || far.some((h) => Math.hypot(h.x - x, h.y - y) < 14)) continue;
          const at = { x: root.left + r.left + x, y: root.top + r.top + y };
          if (!document.elementFromPoint(at.x, at.y)?.closest('.legend, .quickbar')) return at;
        }
    return null;
  });

export default async function (t) {
  const page = await t.open();
  await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:AAPL'));
  await page.waitForFunction(() => { const c = window.__chartwick.chart(); return c.symbol === 'US:AAPL' && !c.stale && !c.loading && c.data.length > 0; });
  const all = (await toolList(page)).filter((id) => !process.env.TOOLS || process.env.TOOLS.split(',').includes(id));
  for (const scale of SCALES) {
    // All of them on every scale take ten minutes: SCALES=normal,log,percent does that.
    const some = process.env.SCALES || process.env.TOOLS || scale === 'normal' ? all : all.filter((_, i) => i % 4 === SCALES.indexOf(scale));
    await t.step(`${some.length} tools, scale: ${scale}`, async () => {
      await run(page, `chart.scale.${scale}`);
      await still(page);
      const r = await plot(page);
      const wrong = [];
      for (const id of some) {
        await draw(page, r, id, [0.35, 0.35, 0.55, 0.6], 'Note');
        await page.waitForTimeout(30);
        const was = await state(page);
        if (!was) { wrong.push(`${id}: nothing drawn`); continue; }
        const { spacing } = await page.evaluate(() => ({ spacing: window.__chartwick.chart().plugin('drawings').context('main').spacing }));
        for (const g of await gripsOf(page)) {
          if (g.x < r.x + 4 || g.x > r.x + r.w - 40 || g.y < r.y + 4 || g.y > r.y + r.h - 30) continue;
          const to = { x: g.x + 37, y: g.y - 23 };
          await drag(page, g, to);
          const now = (await gripsOf(page)).find((h) => h.id === g.id);
          const free = RULES[id]?.test(g.id);
          if (free && (await state(page)) === was) wrong.push(`${id} ${g.id}: does not move`);
          else if (!now) wrong.push(`${id} ${g.id}: gone`);
          else if (!free) {
            const near = (a, b) => [Math.abs(a.x - b.x) <= spacing / 2 + 1.5, Math.abs(a.y - b.y) <= 2];
            const [[fx, fy], [sx, sy]] = [near(now, to), near(now, g)];
            // The grip of a side goes along one axis and stays on the other.
            if (!(fx && fy) && !(g.side && ((fx && sy) || (fy && sx)))) wrong.push(`${id} ${g.id}: went ${(now.x - g.x).toFixed(1)}, ${(now.y - g.y).toFixed(1)} for 37, -23`);
          }
          if ((await state(page)) !== was) {
            await page.keyboard.press('Control+z');
            if ((await state(page)) !== was) wrong.push(`${id} ${g.id}: not brought back by one undo`);
          }
        }
        // The bar of the drawing goes back to its place with the next frame, and must not come to lie on the point found.
        await drawn(page);
        const from = await body(page);
        if (!from) wrong.push(`${id}: no body to be hit`);
        else {
          const before = await gripsOf(page);
          await drag(page, from, { x: from.x + 40, y: from.y + 26 });
          const after = await gripsOf(page);
          for (const g of before) {
            const now = after.find((h) => h.id === g.id);
            if (!now) wrong.push(`${id} body: ${g.id} gone`);
            else if (Math.abs(now.x - g.x - 40) > spacing / 2 + 1.5 || (!/^(regression|option|expectedmove)/.test(id) && Math.abs(now.y - g.y - 26) > 2.5)) wrong.push(`${id} body: ${g.id} moved by ${(now.x - g.x).toFixed(1)}, ${(now.y - g.y).toFixed(1)}`);
          }
          await page.keyboard.press('Control+z');
          if ((await state(page)) !== was) wrong.push(`${id} body: not brought back by one undo`);
        }
        await page.keyboard.press('Escape');
        await run(page, 'drawing.removeAll');
        await page.evaluate(() => document.querySelectorAll('.toast .icon-btn').forEach((b) => b.click()));
      }
      console.log(wrong.map((w) => `    ${w}`).join('\n'));
      t.equal(wrong.length, 0, 'grips and bodies that do not follow the mouse');
    });
  }
}
