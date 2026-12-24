import { readFileSync } from 'node:fs';
import { outputChecks } from '../checks-output.mjs';
import { checks as panelChecks, plain, run } from '../checks-panels.mjs';
import { chartChecks } from '../checks.mjs';
import { PHONE, ready, until } from '../lib.mjs';
import { clickEvery, closeMenus, longPress, readLevel, rightClick, spot, touch } from '../menus.mjs';

// The price moves, so the tables and the log do.
export const serverArgs = ['-tick', '500ms'];

const REPORT = `//@version=6
indicator("Report", overlay = true)
var t = table.new(position.top_right, 3, 6, bgcolor = #1e222d, frame_color = color.white, frame_width = 2, border_color = color.gray, border_width = 1)
var b = table.new(position.bottom_left, 2, 1, bgcolor = color.new(color.navy, 20))
if bar_index % 50 == 0
    log.info("bar {0} closed", bar_index)
if bar_index % 200 == 7
    log.warning("careful at {0}", bar_index)
if barstate.islast
    table.cell(t, 0, 0, "Trades", text_color = color.white, bgcolor = color.new(color.blue, 40))
    table.merge_cells(t, 0, 0, 2, 0)
    table.cell(t, 0, 1, "Side", text_color = color.gray, text_halign = text.align_left)
    table.cell(t, 1, 1, "P/L", text_color = color.gray)
    table.cell(t, 2, 1, "Note", text_color = color.gray)
    table.cell(t, 0, 2, "Long", text_color = color.white, text_halign = text.align_left)
    table.cell(t, 1, 2, "+3.5%", text_color = color.lime, tooltip = "Best trade\\nof the year")
    table.cell(t, 2, 2, "=1+1", text_color = color.white)
    table.cell(t, 0, 3, "Short", text_color = color.white, text_halign = text.align_left)
    table.cell(t, 1, 3, "-12%", text_color = color.red)
    table.cell(t, 2, 3, str.tostring(close, format.mintick), text_color = color.yellow, text_size = size.small)
    table.cell(t, 0, 4, "Long 2", text_color = color.white, text_halign = text.align_left)
    table.cell(t, 1, 4, "+20%", text_color = color.lime, text_size = size.large)
    table.cell(t, 2, 4, "last", text_color = #1e222d)
    table.cell(b, 0, 0, "Close", text_color = color.white)
    table.cell(b, 1, 0, str.tostring(close, format.mintick), text_color = color.yellow)
    log.info("live {0}", close)
plot(ta.sma(close, 20), "Average")
`;
const BOOM = '//@version=6\nindicator("Boom", overlay = true)\nif bar_index == 50\n    runtime.error("stop here")\nplot(close)\n';
const SIZES = `//@version=6
indicator("Sizes", overlay = true)
wide = input.bool(false, "All of the pane")
var t = table.new(position.middle_center, 2, 2, bgcolor = color.new(color.green, 50))
if barstate.islast
    table.cell(t, 0, 0, "a", width = wide ? 50 : 20, height = wide ? 50 : 10)
    table.cell(t, 1, 0, "b", width = wide ? 50 : 20)
    table.cell(t, 0, 1, "c", height = wide ? 50 : 10)
plot(close)
`;

/** As large as a script may make one, and another with every price */
const WIDE = `//@version=6
indicator("Wide", overlay = true)
var t = table.new(position.top_center, 10000, 1)
if barstate.islast
    for i = 0 to 9999
        table.cell(t, i, 0, str.tostring(close + i, "#.##"), text_color = color.orange)
plot(close)
`;

const inds = (page) => page.evaluate(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().map((i) => ({ key: i.key, title: m.title(i.key), tables: i.tables })); });
const save = (page, name, source) =>
  page.evaluate(async ([n, s]) => (await (await fetch('/api/scripts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: n, source: s }) })).json()).id, [name, source]);
const put = async (page, id, name) => {
  const n = (await inds(page)).length;
  await run(page, 'indicator.add', { id, name });
  await page.waitForFunction((k) => { const m = window.__chartwick.chart().plugin('indicators'); const i = m.list()[k]; return i && (m.result(i.key) || m.problem(i.key)); }, n, { timeout: 25_000 });
  return (await inds(page))[n].key;
};
const tab = (key) => `.out-tabs [data-tab="${key}"]`;
const column = (page, n) => page.$$eval('[data-table="pane.top_right"] tbody tr', (rows, k) => rows.map((r) => r.children[k].textContent), n);
const middle = async (page, selector) => {
  const b = await page.locator(selector).first().boundingBox();
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};
const cell = (text) => `.out-table td:has-text("${text}")`;

/** A point in a cell of the table at the top right of the chart. */
const inCell = async (page, col, row) => {
  // What was just undone is drawn with the next frame.
  return until(page, ([c0, r0]) => {
    const c = window.__chartwick.chart();
    const b = c.root.getBoundingClientRect();
    const found = [];
    for (let y = b.top + 2; y < b.top + 320; y += 3) for (let x = b.right - 60; x > b.left; x -= 5) {
      const h = c.hitTest(c.pointer.locate(x, y));
      if (h?.target === 'script.table' && h.data.table === 'pane.top_right' && h.data.cell?.col === c0 && h.data.cell.row === r0) found.push({ x, y });
    }
    return found[Math.floor(found.length / 2)] ?? null;
  }, [col, row]);
};

/** Tables and logs of scripts: on the chart, below it, by mouse and by finger. */
export default async function (t) {
  const page = await t.open();
  await page.evaluate(() => window.__chartwick.workspace.setInterval('1h'));
  await ready(page);
  await run(page, 'indicator.removeAll');
  const id = await save(page, 'Report', REPORT);
  const boom = await save(page, 'Boom', BOOM);
  const sizes = await save(page, 'Sizes', SIZES);
  const key = await put(page, id, 'Report');
  const seen = { clicked: [], disabled: [], failures: [] };
  const all = { ...chartChecks, ...panelChecks, ...outputChecks };
  const rows = () => document.querySelectorAll('.out .pine-row.log').length;
  all['pine.log.clear'] = plain(rows, { want: (_i, _b, now) => now === 0 });
  const every = (p, name, open, only) => clickEvery(t, p, name, open, all, seen, only);
  const onTable = () => async () => rightClick(page, await inCell(page, 1, 4));

  await t.step('the menu of a table on the chart', async () => {
    await onTable()();
    await t.shot(page, 'table-menu');
    const top = await readLevel(page, 0);
    t.equal(top.map((x) => x.id).filter((x) => x.startsWith('output.') || x === 'indicator.settings'), ['output.place', 'output.place', 'output.copy', 'output.copyCell', 'output.export', 'output.open', 'output.source', 'indicator.settings', 'output.script'], 'entries');
    t.ok(top.at(-1).sub, 'the entries of the indicator are missing');
    await closeMenus(page);
    await every(page, 'script.table', onTable(), (x) => !x.parent);
    await page.evaluate(() => window.__chartwick.panels.close('bottom'));
  });

  await t.step('below the chart: numbers, heads, title, two tables', async () => {
    await run(page, 'output.place', { ids: [key], to: 'below' });
    await page.waitForSelector(cell('Long 2'));
    t.equal(await page.locator('.out-one').count(), 2, 'tables');
    t.equal(await page.locator('[data-table="pane.top_right"] thead td').first().getAttribute('colspan'), '3', 'the title over three columns');
    t.equal(await column(page, 0), ['Long', 'Short', 'Long 2'], 'rows');
    t.ok(!(await page.evaluate(() => { const c = window.__chartwick.chart(); const b = c.root.getBoundingClientRect(); for (let x = b.left + 5; x < b.right; x += 9) for (let y = b.top + 5; y < b.bottom; y += 9) if (c.hitTest(c.pointer.locate(x, y))?.target === 'script.table') return true; return false; })), 'the table is still on the chart');
    await t.shot(page, 'below');
    const ink = await page.locator(cell('last')).first().evaluate((el) => getComputedStyle(el).color);
    t.ok(ink !== 'rgb(30, 34, 45)', 'text of the colour of its background cannot be read');
  });

  await t.step('columns of numbers are sorted, by their heads', async () => {
    const head = page.locator('.out-table th:has-text("P/L") button');
    await head.click();
    t.equal(await column(page, 0), ['Long 2', 'Long', 'Short'], 'largest first');
    await head.click();
    t.equal(await column(page, 0), ['Short', 'Long', 'Long 2'], 'smallest first');
    await head.click();
    t.equal(await column(page, 0), ['Long', 'Short', 'Long 2'], 'as the script has them');
    t.equal(await page.locator('.out-table th:has-text("Side") button').count(), 0, 'words cannot be sorted');
  });

  await t.step('every price changes the text of its cell and nothing else', async () => {
    const price = page.locator('[data-table="pane.top_right"] tbody tr').nth(1).locator('td').nth(2);
    await page.evaluate(() => {
      window.__was = document.querySelector('[data-table="pane.top_right"] tbody tr:nth-child(2) td:nth-child(3)');
      window.__added = 0;
      new MutationObserver((l) => l.forEach((m) => (window.__added += m.target.nodeType === 1 && m.type === 'childList' && m.target.matches('table, thead, tbody, tr') ? 1 : 0))).observe(document.querySelector('.out-body'), { childList: true, subtree: true });
    });
    for (let i = 0; i < 2; i++) {
      const was = await price.textContent();
      await page.waitForFunction((x) => window.__was.textContent !== x, was);
    }
    t.equal(await page.evaluate(() => [window.__was.isConnected, window.__added]), [true, 0], 'cells were made anew');
  });

  await t.step('text can be marked and copied while the price moves', async () => {
    const [a, b] = [await middle(page, cell('Long')), await middle(page, cell('Short'))];
    await page.mouse.move(a.x - 40, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x + 60, b.y, { steps: 6 });
    await page.mouse.up();
    const marked = await page.evaluate(() => window.getSelection().toString());
    t.ok(marked.includes('+3.5%'), `marked: ${JSON.stringify(marked)}`);
    await page.waitForSelector('.out-held:not([hidden])');
    await t.shot(page, 'marked');
    await page.waitForTimeout(1200);
    t.equal(await page.evaluate(() => window.getSelection().toString()), marked, 'what is marked has changed');
    await page.keyboard.press('Control+c');
    t.ok((await page.evaluate(() => navigator.clipboard.readText())).includes('+3.5%'), 'Ctrl+C copies something else');
    await page.evaluate(() => window.getSelection().removeAllRanges());
    await page.waitForSelector('.out-held', { state: 'hidden' });
  });

  await t.step('a file for spreadsheets', async () => {
    const [file] = await Promise.all([page.waitForEvent('download'), page.click('.out-tools [data-command="output.export"]')]);
    const text = readFileSync(await file.path(), 'utf8');
    t.ok(text.startsWith('\ufeffTrades,,\r\nSide,P/L,Note\r\nLong,+3.5%,\'=1+1\r\nShort,-12%,'), JSON.stringify(text));
    await run(page, 'output.copy', { ids: [key] });
    await until(page, async () => (await navigator.clipboard.readText()).startsWith('Trades\t\t\nSide\tP/L\tNote\n'));
  });

  await t.step('hover texts, on the chart and below it', async () => {
    await page.hover(cell('+3.5%'));
    await page.waitForSelector('.tooltip:has-text("Best trade")');
    await t.shot(page, 'tip-below');
    await page.mouse.move(300, 200);
    await run(page, 'output.place', { ids: [key], to: 'chart' });
    const at = await inCell(page, 1, 2);
    await page.mouse.move(at.x, at.y, { steps: 2 });
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.tooltip')).some((x) => x.textContent.includes('Best trade') && x.offsetWidth > 0));
    await t.shot(page, 'tip-chart');
    await page.mouse.move(300, 300);
    await run(page, 'output.place', { ids: [key], to: 'below' });
  });

  await t.step('every entry in the panel', async () => {
    await page.waitForSelector(cell('Long 2'));
    await rightClick(page, await middle(page, cell('+20%')));
    await t.shot(page, 'panel-menu');
    await closeMenus(page);
    await every(page, 'script.output', async () => rightClick(page, await middle(page, cell('+20%'))));
    await page.waitForSelector(cell('Long 2'));
    await page.click('.out-table th:has-text("P/L") button');
    await every(page, 'script.output, sorted', async () => rightClick(page, await middle(page, cell('+20%'))), ['output.sort']);
    await page.locator(cell('Short')).first().evaluate((el) => window.getSelection().selectAllChildren(el));
    await every(page, 'script.output, marked', async () => rightClick(page, await middle(page, cell('Short'))), ['output.copyMarked']);
    await page.evaluate(() => window.getSelection().removeAllRanges());
    await every(page, 'script.tab', async () => rightClick(page, await middle(page, tab(key))));
    // Removed and brought back by the last entry, it has its tables again only after it has run.
    await page.waitForSelector(cell('Long 2'));
    await every(page, 'legend.indicator', async () => rightClick(page, await middle(page, `.legend-row[data-row="${key}"] .legend-title`)), (x) => x.id.startsWith('output.'));
  });

  await t.step('the log: levels, words, lines, the bar, the source', async () => {
    await page.click('.out-views [data-view="log"]');
    await page.waitForSelector('.out .pine-row.log.warning');
    await t.shot(page, 'log');
    const rows = () => page.locator('.out .pine-row.log').count();
    await page.click('.out [data-level="info"]');
    t.equal(await page.locator('.out .pine-row.log.info').count(), 0, 'info is off');
    t.ok((await rows()) > 0, 'warnings went too');
    await page.click('.out [data-level="info"]');
    await page.fill('.out .pine-log-tools input', 'bar 1 closed');
    await page.waitForFunction(() => { const l = document.querySelectorAll('.out .pine-row.log .msg'); return l.length > 0 && Array.from(l).every((x) => /bar .*1.* closed/.test(x.textContent) && x.querySelector('mark')); });
    await t.shot(page, 'log-words');
    await page.fill('.out .pine-log-tools input', '');
    const newest = page.locator('.out .pine-row.log.warning').last();
    await run(page, 'chart.latest');
    const range = await page.evaluate(() => JSON.stringify(window.__chartwick.chart().visibleTimeRange()));
    await page.locator('.out .pine-row.log.warning').first().click();
    await page.waitForFunction((r) => JSON.stringify(window.__chartwick.chart().visibleTimeRange()) !== r, range);
    await newest.scrollIntoViewIfNeeded();
    await newest.locator('.where').click();
    await page.waitForFunction(() => window.__chartwick.panels.isOpen('pine') && /^Line 8\b/.test(document.querySelector('.pine-position')?.textContent ?? ''));
    await t.shot(page, 'source-of-a-message');
  });

  await t.step('from a line of the source to its messages', async () => {
    await run(page, 'pine.run');
    await page.waitForFunction(() => window.__chartwick.pine().logText() !== '');
    await page.evaluate(() => window.__chartwick.pine().goTo(8));
    const line = async () => {
      const p = await page.evaluate(() => { const r = Array.from(document.querySelectorAll('.pine-text .cm-line')).find((l) => l.textContent.includes('careful')).getBoundingClientRect(); return { x: r.left + 60, y: r.top + r.height / 2 }; });
      await rightClick(page, p);
    };
    await line();
    const here = (await readLevel(page, 0)).find((x) => x.id === 'pine.log.here');
    t.ok(here && /\(\d+\)/.test(here.label), 'no entry for the messages of the line');
    await page.click('.menu-item[data-item="pine.log.here"]');
    await page.waitForFunction(() => { const l = document.querySelectorAll('.pine-drawer .pine-row.log'); return l.length > 0 && Array.from(l).every((x) => x.matches('.warning')); });
    await t.shot(page, 'messages-of-a-line');
    await page.click('.pine-drawer .pine-log-line');
    await page.waitForSelector('.pine-drawer .pine-row.log.info');
    await page.evaluate(() => window.__chartwick.pine().drawer(null));
  });

  await t.step('several scripts, an error while running', async () => {
    t.expected.push(/422|400/);
    const bad = await put(page, boom, 'Boom');
    await run(page, 'output.open', { ids: [bad] });
    await page.waitForSelector('.out .pine-row.log.error:has-text("stop here")');
    t.ok((await page.locator('.out .pine-row.log.error .where').textContent()).includes('4'), 'the line of the error');
    await t.shot(page, 'runtime-error');
    const text = async () => rightClick(page, await middle(page, '.out .pine-row.log.error .msg'));
    await every(page, 'pine.console in the panel', text, (x) => x.id !== 'pine.log.line' && x.id !== 'pine.log.copyAll');
    await page.click(tab(key));
    await page.click('.out-views [data-view="table"]');
    await page.waitForSelector(cell('Long 2'));
    await t.shot(page, 'tabs');
    await run(page, 'indicator.remove', { ids: [bad] });
    await page.waitForSelector(tab(bad), { state: 'detached' });
  });

  await t.step('light, and the choice after a reload', async () => {
    await run(page, 'app.theme');
    await page.waitForTimeout(300);
    await t.shot(page, 'below-light');
    await until(page, async () => JSON.stringify(await (await fetch('/api/docs/layout?full=1')).json()).includes('"tables":"below"'));
    await page.reload();
    await ready(page);
    await page.waitForSelector(cell('Long 2'));
    t.equal((await inds(page))[0].tables, 'below', 'the choice is forgotten');
    await run(page, 'output.place', { ids: [key], to: 'hidden' });
    await page.waitForSelector(`[data-offer="${key}"]`);
    await t.shot(page, 'offer');
    await page.click(`[data-offer="${key}"]`);
    await page.waitForSelector(cell('Long 2'));
    await page.click('.out-tools [data-command="output.place"]');
    await onTable()();
    await closeMenus(page);
    await page.evaluate(() => window.__chartwick.panels.close('bottom'));
    await t.shot(page, 'chart-light');
    await run(page, 'app.theme');
  });

  await t.step('places and sizes on the chart', async () => {
    const boxOf = (k) => page.evaluate(async (want) => {
      const c = window.__chartwick.chart();
      const b = c.root.getBoundingClientRect();
      const is = (x, y) => { const h = c.hitTest(c.pointer.locate(x, y)); return h?.target === 'script.table' && h.ids?.includes(want); };
      let box = null;
      for (let x = b.left; x < b.right; x += 4) for (let y = b.top; y < b.bottom; y += 4) if (is(x, y)) box = box ? { l: Math.min(box.l, x), t: Math.min(box.t, y), r: Math.max(box.r, x), b: Math.max(box.b, y) } : { l: x, t: y, r: x, b: y };
      const main = c.panes.rect?.('main') ?? null;
      return box && { ...box, w: box.r - box.l, h: box.b - box.t, main };
    }, k);
    await run(page, 'indicator.remove', { ids: [key] });
    const s = await put(page, sizes, 'Sizes');
    await page.waitForTimeout(300);
    const part = await boxOf(s);
    await t.shot(page, 'percent');
    await page.evaluate((k) => window.__chartwick.chart().plugin('indicators').setInputs(k, { in_0: true, wide: true }), s);
    await page.waitForTimeout(1500);
    const full = await boxOf(s);
    await t.shot(page, 'percent-full');
    console.log(`    percent: ${JSON.stringify(part)} of ${JSON.stringify(full)}`);
    t.ok(part && full && Math.abs(part.w / full.w - 0.4) < 0.03 && Math.abs(part.h / full.h - 0.2) < 0.03, 'percent of the pane');
    await run(page, 'indicator.removeAll');
    for (const [lib, name] of [['lib:performance', 'Performance'], ['lib:seasonality', 'Seasonality']]) {
      const k = await put(page, lib, name);
      await page.waitForTimeout(400);
      await t.shot(page, name.toLowerCase());
      await run(page, 'output.place', { ids: [k], to: 'below' });
      await page.waitForSelector('.out-table td');
      await t.shot(page, `${name.toLowerCase()}-below`);
      await run(page, 'indicator.removeAll');
      await page.evaluate(() => window.__chartwick.panels.close('bottom'));
    }
  });

  await t.step('a table of 10,000 columns', async () => {
    const k = await put(page, await save(page, 'Wide', WIDE), 'Wide');
    await page.waitForTimeout(500);
    await t.shot(page, 'wide-chart');
    await run(page, 'output.place', { ids: [k], to: 'below' });
    await page.waitForSelector('.out-more:not([hidden]):has-text("10000")');
    t.equal(await page.locator('.out-table td').count(), 100, 'columns on the screen');
    const first = await page.locator('.out-table td').first().textContent();
    await page.waitForFunction((x) => document.querySelector('.out-table td').textContent !== x, first);
    const longest = await page.evaluate(async () => {
      let [last, most] = [performance.now(), 0];
      for (const end = last + 4000; last < end; ) {
        const now = await new Promise((done) => requestAnimationFrame(() => done(performance.now())));
        most = Math.max(most, now - last);
        last = now;
      }
      return Math.round(most);
    });
    console.log(`    the longest wait for a frame: ${longest} ms`);
    t.ok(longest < 1000, `the page stands still for ${longest} ms`);
    await t.shot(page, 'wide-below');
    await run(page, 'indicator.removeAll');
    await page.evaluate(() => window.__chartwick.panels.close('bottom'));
  });

  await t.step('phone: long press, sheet, tap for the hover text', async () => {
    const p = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN' });
    await run(p, 'indicator.removeAll');
    await run(p, 'indicator.add', { id, name: 'Report' });
    await p.waitForFunction(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.list()[0] && m.result(m.list()[0].key); });
    const k = (await inds(p))[0].key;
    await p.waitForTimeout(300);
    await t.shot(p, 'phone-chart');
    const press = async () => longPress(p, await spot(p, 'script.table', k, true));
    await press();
    await t.shot(p, 'phone-table-menu');
    t.equal((await readLevel(p, 0))[0].label, '在图表下方显示表格', 'first entry');
    await p.click('.menu-item[data-item="output.place"] >> nth=0');
    await p.waitForSelector('.dock-right:not([hidden]) .out-table td');
    await p.waitForTimeout(300);
    await t.shot(p, 'phone-sheet');
    const wide = await p.evaluate(() => { const o = document.querySelector('.out'); return [o.scrollWidth - o.clientWidth, document.documentElement.scrollWidth - innerWidth]; });
    t.ok(wide.every((x) => x <= 0), `wider than the screen: ${wide}`);
    await touch(p, await middle(p, cell('+3.5%')), 40);
    await p.waitForSelector('.tooltip:has-text("Best trade")');
    await t.shot(p, 'phone-tip');
    await longPress(p, await middle(p, cell('Short')));
    await t.shot(p, 'phone-cell-menu');
    await closeMenus(p);
    await every(p, 'script.output by finger', async () => longPress(p, await middle(p, cell('Short'))), (x) => x.id.startsWith('output.') && x.id !== 'output.source' && x.id !== 'output.open' && x.id !== 'output.place');
    await p.click('.out-views [data-view="log"]');
    await p.waitForSelector('.out .pine-row.log');
    await t.shot(p, 'phone-log');
    await p.evaluate(() => window.__chartwick.panels.close('right'));
    await p.click('[data-command="app.menu"]');
    await p.click('.menu-sheet .menu-item[data-item="panel.output"]');
    await p.waitForSelector('.dock-right:not([hidden]) .out .pine-row.log');
  });

  t.save('clicked.txt', [...seen.clicked, '', 'greyed out:', ...seen.disabled].join('\n'));
  t.equal(seen.failures, [], 'entries that do nothing');
}
