import { run, start } from '../chart.mjs';
import { PHONE, until } from '../lib.mjs';
import { longPress } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

/** The marks on the curves, in the page's pixels, by indicator. */
const marks = () =>
  window.__chartwick.chart().plugin('indicators').entries.map((e) => {
    const c = window.__chartwick.chart();
    const root = c.root.getBoundingClientRect();
    return (e.view?.plots ?? []).flatMap((d) => {
      const r = c.panes.rects().find((x) => x.id === d.pane);
      return (d.marks?.places() ?? []).map((p) => [root.left + r.left + p.x, root.top + r.top + p.y]);
    });
  });

/** A point on an indicator's first curve, away from the bars' own hits: the left third of the chart. */
const curve = (page, nth, share = 0.3) =>
  page.evaluate(
    ([n, part]) => {
      const c = window.__chartwick.chart();
      const d = c.plugin('indicators').entries[n].view.plots[0];
      const r = c.panes.rects().find((x) => x.id === d.pane);
      const root = c.root.getBoundingClientRect();
      const { from, to } = c.visibleBars();
      const i = Math.round(from + (to - from) * part);
      const [scale, view] = [c.time.scale(), c.plugin('indicators').entries[n].view];
      return [root.left + r.left + scale.x0 + i * scale.spacing, root.top + r.top + d.series.priceToCoordinate(view.heightAt(d, i))];
    },
    [nth, share],
  );

const selected = (page) => page.locator('.legend-row.selected').count();

export default async function (t) {
  const page = await t.open();
  await start(page, 'US:AAPL', '1D');
  await run(page, 'indicator.add', { id: 'lib:bollinger', name: 'Bollinger Bands' });
  await run(page, 'indicator.add', { id: 'lib:rsi', name: 'Relative Strength Index' });
  await until(page, () => window.__chartwick.chart().plugin('indicators').entries.every((e) => e.view) && window.__chartwick.chart().plugin('indicators').entries.length === 2);
  await page.waitForTimeout(300);

  await t.step('a click on a curve selects its indicator and marks all its curves', async () => {
    t.equal((await page.evaluate(marks)).flat().length, 0, 'marks before anything is selected');
    await page.mouse.click(...(await curve(page, 0)));
    await until(page, () => document.querySelectorAll('.legend-row.selected').length === 1);
    const [bands, rsi] = await page.evaluate(marks);
    t.ok(bands.length >= 15 && rsi.length === 0, `${bands.length} marks on the bands, ${rsi.length} on the RSI`);
    const [x, y] = bands[4];
    const at = await page.evaluate(([px, py]) => {
      const cs = [...document.querySelectorAll('canvas')].filter((e) => { const r = e.getBoundingClientRect(); return px > r.left && px < r.right && py > r.top && py < r.bottom; });
      // Accent on the ring, the chart's ground inside it.
      const read = (dx) => cs.map((e) => { const r = e.getBoundingClientRect(); return [...e.getContext('2d').getImageData(Math.round(px - r.left + dx), Math.round(py - r.top), 1, 1).data]; });
      return { ring: read(4), inside: read(0) };
    }, [x, y]);
    t.ok(at.ring.some((p) => p[2] > 200 && p[0] < 90 && p[3] > 100), `no ring at ${x},${y}: ${JSON.stringify(at)}`);
    await page.mouse.move(700, 200);
    await t.shot(page, 'selected');
  });

  await t.step('another curve takes the selection, an empty place ends it, and so does Escape', async () => {
    await page.mouse.click(...(await curve(page, 1)));
    await until(page, () => document.querySelector('.legend-row.selected')?.textContent.includes('RSI'));
    const [bands, rsi] = await page.evaluate(marks);
    t.ok(bands.length === 0 && rsi.length >= 5, `${bands.length} on the bands, ${rsi.length} on the RSI`);
    await page.keyboard.press('Escape');
    t.equal(await selected(page), 0, 'selected after Escape');
    t.equal((await page.evaluate(marks)).flat().length, 0, 'marks after Escape');
    await page.mouse.click(...(await curve(page, 1)));
    t.equal(await selected(page), 1, 'selected again');
    const free = await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const [root, r] = [c.root.getBoundingClientRect(), c.panes.rects()[0]];
      for (let y = 90; y < r.height; y += 7) for (let x = 300; x < r.width; x += 11) {
        const p = [root.left + r.left + x, root.top + r.top + y];
        if (!c.hitTest(c.pointer.locate(...p))) return p;
      }
      return null;
    });
    await page.mouse.click(...free);
    t.equal(await selected(page), 0, 'selected after a click beside everything');
  });

  await t.step('the marks stay on the same bars while the chart moves, and follow a change of its settings', async () => {
    await page.mouse.click(...(await curve(page, 0)));
    const before = (await page.evaluate(marks))[0].length;
    await page.mouse.move(700, 300);
    await page.mouse.down();
    await page.mouse.move(900, 300, { steps: 8 });
    await page.mouse.up();
    const after = (await page.evaluate(marks))[0].length;
    t.ok(Math.abs(after - before) <= 6 && after > 0, `${before} marks, then ${after}`);
    await run(page, 'indicator.visible');
    await until(page, () => window.__chartwick.chart().plugin('indicators').list()[0].visible === false);
    t.equal((await page.evaluate(marks)).flat().length, 0, 'marks on a hidden indicator');
    await run(page, 'indicator.visible');
  });

  await t.step('a double click opens the settings, Delete removes, undo brings it back', async () => {
    await page.mouse.dblclick(...(await curve(page, 0)));
    await page.waitForSelector('.dialog');
    t.ok((await page.locator('.dialog').textContent()).includes('Bollinger'), 'another dialog');
    await page.keyboard.press('Escape');
    await until(page, () => !document.querySelector('.dialog'));
    await page.mouse.click(...(await curve(page, 0, 0.35)));
    await page.keyboard.press('Delete');
    await until(page, () => window.__chartwick.chart().plugin('indicators').list().length === 1);
    await run(page, 'edit.undo');
    await until(page, () => window.__chartwick.chart().plugin('indicators').list().length === 2);
  });

  await t.step('an indicator whose first value comes after 725 bars has them at once', async () => {
    await run(page, 'indicator.removeAll');
    await run(page, 'indicator.add', { id: 'lib:special_k', name: "Pring's Special K" });
    const got = await until(page, () => {
      const c = window.__chartwick.chart();
      const e = c.plugin('indicators').entries[0];
      if (!e?.view) return null;
      const { from, to } = c.visibleBars();
      const at = (i) => e.view.heightAt(e.view.plots[0], i);
      return { loaded: c.data.length, first: at(from), last: at(to) };
    });
    t.ok(got.loaded < 725 && Number.isFinite(got.first) && Number.isFinite(got.last), JSON.stringify(got));
    await t.shot(page, 'special-k');
  });

  await t.step('on a phone: a tap selects, a long press opens the menu of the curve', async () => {
    const p = await t.open({ viewport: PHONE, touch: true });
    await start(p, 'US:AAPL', '1D');
    await run(p, 'indicator.removeAll');
    await run(p, 'indicator.add', { id: 'lib:bollinger', name: 'Bollinger Bands' });
    await until(p, () => window.__chartwick.chart().plugin('indicators').entries[0]?.view);
    await p.waitForTimeout(300);
    const at = await curve(p, 0, 0.5);
    await p.touchscreen.tap(...at);
    await until(p, () => window.__chartwick.chart().plugin('indicators').selection !== null);
    t.ok((await p.evaluate(marks))[0].length >= 6, 'marks on the phone');
    await t.shot(p, 'phone');
    await longPress(p, { x: at[0], y: at[1] });
    await p.waitForSelector('.menu, .sheet');
    const menu = await p.locator('.menu, .sheet').first().textContent();
    t.ok(/^BB 20 2/.test(menu), `the menu of something else: ${menu}`);
    await t.shot(p, 'phone-menu');
    await p.context().close();
  });
}
