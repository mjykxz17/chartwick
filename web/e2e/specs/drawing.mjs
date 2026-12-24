/** Drawings with a real mouse: every tool, moving, undo, reload, menus. */

/** The price pane on the screen. */
export async function plot(page, pane = 'main') {
  return page.evaluate((id) => {
    const c = window.__chartwick.chart();
    const r = c.panes.rect(id);
    const root = c.root.getBoundingClientRect();
    return { x: root.left + r.left, y: root.top + r.top, w: r.width, h: r.height };
  }, pane);
}
export const at = (r, fx, fy) => [r.x + r.w * fx, r.y + r.h * fy];

export const run = (page, id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
/** Drawings of the active chart, lowest first. */
export const drawings = (page) => page.evaluate(() => structuredClone(window.__chartwick.chart().plugin('drawings').list()));
export const selected = (page) => page.evaluate(() => window.__chartwick.chart().plugin('drawings').selected.slice());

/** The view does not move any more (after a reset, a panel that opened, another interval). */
export const still = (page) =>
  page.evaluate(async () => {
    const c = window.__chartwick.chart();
    const look = () => JSON.stringify([c.lwc.timeScale().getVisibleLogicalRange(), c.panes.priceToY('main', c.data.last.close), c.panes.rect('main').width]);
    let same = 0;
    let last = '';
    for (let i = 0; i < 120 && same < 5; i++) {
      await new Promise((ok) => requestAnimationFrame(ok));
      const now = look();
      same = now === last ? same + 1 : 0;
      last = now;
    }
  });

export async function click(page, r, fx, fy, opts) {
  const [x, y] = at(r, fx, fy);
  await page.mouse.move(x, y, { steps: 3 });
  await page.mouse.click(x, y, opts);
}

export async function drag(page, r, from, to, keys = []) {
  await page.mouse.move(...at(r, ...from), { steps: 3 });
  for (const k of keys) await page.keyboard.down(k);
  await page.mouse.down();
  await page.mouse.move(...at(r, ...to), { steps: 8 });
  await page.mouse.up();
  for (const k of keys) await page.keyboard.up(k);
}

/** Every tool with the number of clicks it takes. */
export const toolList = (page) =>
  page.evaluate(() =>
    window.__chartwick.commands
      .list()
      .filter((c) => c.id.startsWith('drawing.tool.') && c.id !== 'drawing.tool.measure')
      .map((c) => c.id.slice('drawing.tool.'.length)),
  );

const wipe = async (page) => {
  await run(page, 'drawing.removeAll');
  await page.evaluate(() => document.querySelectorAll('.toast .icon-btn').forEach((b) => b.click()));
};

/** A picture file, made in the page. */
export const picture = async (page) => {
  const url = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 300;
    c.height = 200;
    const g = c.getContext('2d');
    g.fillStyle = '#ff9800';
    g.fillRect(0, 0, 300, 200);
    g.fillStyle = '#2962ff';
    g.fillRect(40, 40, 120, 120);
    return c.toDataURL('image/png');
  });
  return { name: 'chart.png', mimeType: 'image/png', buffer: Buffer.from(url.split(',')[1], 'base64') };
};

async function startTool(page, id) {
  if (id !== 'image') return run(page, `drawing.tool.${id}`);
  const file = await picture(page);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), run(page, 'drawing.tool.image')]);
  await chooser.setFiles(file);
  await page.waitForFunction(() => window.__chartwick.commands.get('drawing.tool.image').checked());
}

/** Draws one tool as a person would, inside the box x0…x1 / y0…y1. */
export async function draw(page, r, id, [x0, y0, x1, y1], text = 'Note') {
  const points = await page.evaluate((tool) => window.__chartwick.chart().plugin('drawings').toolInfo(tool), id);
  await startTool(page, id);
  const spots = [
    [x0, y1],
    [x1, y0],
    [x1, y1],
    [x0 + (x1 - x0) * 0.6, y0 + (y1 - y0) * 0.6],
    [x0 + (x1 - x0) * 0.8, y0 + (y1 - y0) * 0.2],
    [x1, y0 + (y1 - y0) * 0.9],
    [x1 + 0.02, y0 + (y1 - y0) * 0.4],
  ];
  if (points.points === 'freehand') {
    await page.mouse.move(...at(r, x0, y1));
    await page.mouse.down();
    for (let i = 1; i <= 24; i++) await page.mouse.move(...at(r, x0 + ((x1 - x0) * i) / 24, y0 + (y1 - y0) * (0.5 + 0.45 * Math.cos(i / 2.6))));
    await page.mouse.up();
  } else if (points.points === 'path') {
    for (const [x, y] of spots.slice(0, 4)) await click(page, r, x, y);
    await page.mouse.dblclick(...at(r, x1 + 0.02, y1 + 0.03));
  } else {
    // Patterns go up and down from left to right; other tools take the corners of the box.
    const n = points.points;
    for (let i = 0; i < n; i++) {
      const [x, y] = n <= 3 ? spots[i] : [x0 + ((x1 - x0) * i) / (n - 1), i % 2 ? y0 : y1 - (i % 4) * 0.02];
      await click(page, r, x, y);
    }
  }
  if (points.text === 'body') {
    // It gets the focus a moment after it is there; letters typed before go to the chart.
    await page.waitForSelector('.draw-text-editor:focus');
    await page.keyboard.type(text);
    await page.keyboard.press('Control+Enter');
  }
}

export default async function (t) {
  const page = await t.open();
  const r = await plot(page);

  await t.step('a trend line with two clicks', async () => {
    await page.keyboard.press('Alt+t');
    await click(page, r, 0.2, 0.6);
    await page.mouse.move(...at(r, 0.4, 0.3), { steps: 5 });
    await t.shot(page, 'preview');
    await click(page, r, 0.4, 0.3);
    const list = await drawings(page);
    t.equal(list.map((d) => d.tool), ['trendline'], 'one trend line');
    t.equal(await selected(page), [list[0].id], 'it is selected');
    await page.waitForTimeout(150);
    await t.shot(page, 'trendline');
    await wipe(page);
  });

  const tools = await toolList(page);
  await t.step(`all ${tools.length} tools`, async () => {
    const cols = 4;
    const rows = 3;
    for (let i = 0; i < tools.length; i += cols * rows) {
      const batch = tools.slice(i, i + cols * rows);
      for (const [k, id] of batch.entries()) {
        const x = 0.04 + (k % cols) * 0.24;
        const y = 0.17 + Math.floor(k / cols) * 0.27;
        const before = (await drawings(page)).length;
        await draw(page, r, id, [x, y, x + 0.15, y + 0.17], id);
        const list = await drawings(page);
        t.equal(list.length, before + 1, `${id} is drawn`);
        t.ok(list.some((d) => d.tool === id), `${id} is there`);
        t.equal(await page.evaluate(() => window.__chartwick.commands.get('drawing.cursor').checked()), true, `${id} gives the cursor back`);
      }
      await page.keyboard.press('Escape');
      await page.mouse.move(...at(r, 0.99, 0.99));
      await page.waitForTimeout(150);
      await t.shot(page, `tools-${batch[0]}`);
      await wipe(page);
    }
  });
}
