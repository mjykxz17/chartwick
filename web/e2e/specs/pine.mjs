import { openPine, run } from '../checks-panels.mjs';
import { PHONE, ready } from '../lib.mjs';
import { closeMenus, longPress, readLevel } from '../menus.mjs';

const EVERYTHING = `//@version=6
indicator("Everything", overlay = true, max_labels_count = 100, max_boxes_count = 100)
len = input.int(20, "Length", minval = 1)
avg = ta.sma(close, len)
up = close > avg
hi = plot(avg + 2 * ta.stdev(close, len), "Upper", color = color.teal, linestyle = plot.linestyle_dashed)
lo = plot(avg - 2 * ta.stdev(close, len), "Lower", color = color.teal, linestyle = plot.linestyle_dotted)
fill(hi, lo, color = color.new(color.teal, 88), title = "Band")
plot(avg, "Average", color = up ? color.green : color.red, linewidth = 2)
plot(low - 2, "Dots", style = plot.style_circles, color = color.orange, linewidth = 3)
bgcolor(bar_index % 40 < 6 ? color.new(color.purple, 80) : na)
barcolor(bar_index % 25 == 0 ? color.yellow : na)
plotshape(ta.crossover(close, avg), "Up", shape.triangleup, location.belowbar, color.lime, size = size.small, text = "UP")
plotchar(ta.crossunder(close, avg), "Down", "★", location.abovebar, color.fuchsia, size = size.small)
if bar_index % 30 == 0
    label.new(bar_index, high, "H " + str.tostring(high, "#.##"), style = label.style_label_down, color = color.blue, textcolor = color.white, tooltip = "A tip for bar " + str.tostring(bar_index))
    box.new(bar_index, high, bar_index + 8, low, border_color = color.orange, bgcolor = color.new(color.orange, 80), text = "zone", text_color = color.white)
    line.new(bar_index, close, bar_index + 20, close * 1.01, color = color.red, style = line.style_arrow_right, width = 2)
if barstate.islast
    var t = table.new(position.top_right, 2, 3, bgcolor = color.new(color.navy, 20), frame_color = color.white, frame_width = 1, border_color = color.gray, border_width = 1)
    table.cell(t, 0, 0, "Summary", text_color = color.white)
    table.merge_cells(t, 0, 0, 1, 0)
    table.cell(t, 0, 1, "Close", text_color = color.white)
    table.cell(t, 1, 1, str.tostring(close, format.mintick), text_color = color.yellow, tooltip = "The last price")
    table.cell(t, 0, 2, "Bars", text_color = color.white)
    table.cell(t, 1, 2, str.tostring(bar_index), text_color = color.aqua)
    pts = array.from(chart.point.from_index(bar_index - 40, high[40]), chart.point.from_index(bar_index - 25, low[25]), chart.point.from_index(bar_index - 10, high[10]))
    polyline.new(pts, curved = true, line_color = color.fuchsia, line_width = 2)
`;

const MINE = '//@version=6\nindicator("Mine", overlay = true)\nlen = input.int(5, "Length")\nplot(ta.sma(close, len), "Avg", color = color.orange)\n';

const STRATEGY = `//@version=6
strategy("Crossing", overlay = true)
if ta.crossover(ta.sma(close, 5), ta.sma(close, 20))
    strategy.entry("Long", strategy.long)
if ta.crossunder(ta.sma(close, 5), ta.sma(close, 20))
    strategy.close("Long")
`;

const LOGS = `//@version=6
indicator("Logs")
if bar_index % 100 == 5
    log.info("bar {0}", bar_index)
if bar_index == 40
    log.warning("careful")
plot(close)
`;

const status = (page, kind) => page.waitForSelector(`.pine-status.${kind}`);
const inds = (page) => page.evaluate(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().map((i) => ({ ...i, title: m.title(i.key), error: m.problem(i.key) })); });
const reset = (page, text, name) => page.evaluate(([s, n]) => window.__chartwick.pine().reset(s, n), [text, name]);

export const serverArgs = ['-tick', '0'];

/** The Pine workbench: writing, running, everything a script draws, versions, dialogs, phone. */
export default async function (t) {
  const page = await t.open();
  await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:TEST'));
  await ready(page);
  await run(page, 'indicator.removeAll');
  await openPine(page);
  await page.waitForSelector('.pine-text .cm-content');
  await page.evaluate(() => window.__chartwick.panels.setSize('bottom', 420));

  await t.step('typing: colours, suggestions, hints, squiggle, fix', async () => {
    await reset(page, '//@version=6\nindicator("Mine", overlay = true)\n', 'Mine');
    await page.click('.pine-text .cm-content');
    await page.keyboard.press('Control+ArrowDown');
    await page.keyboard.type('x = ta.cross');
    await page.waitForSelector('.cm-tooltip-autocomplete li:has-text("ta.crossover")');
    await t.shot(page, 'suggestions');
    await page.keyboard.press('Escape');
    await page.keyboard.type('over(');
    await page.waitForSelector('.pine-hints .now');
    await page.keyboard.type('close, ');
    await page.waitForFunction(() => /source2|y|b/.test(document.querySelector('.pine-hints .now')?.textContent ?? ''));
    await t.shot(page, 'hints');
    await page.keyboard.type('ta.sma(closee, 5');
    await page.keyboard.press('Control+ArrowDown');
    await page.click('.pine-problems');
    await page.waitForSelector('.pine-row.error:has-text("closee")');
    await page.waitForSelector('.pine-text .cm-lintRange-error');
    await t.shot(page, 'squiggle');
    await page.click('.pine-row.error');
    t.ok(/^Line 3/.test(await page.locator('.pine-position').textContent()), 'the problem does not lead to its line');
    await reset(page, MINE, 'Mine');
    await page.waitForFunction(() => !document.querySelector('.cm-lintRange-error') && !document.querySelector('.pine-problems.bad'));
    await page.evaluate(() => window.__chartwick.pine().drawer(null));
  });

  await t.step('starters compile, a script of version 4 runs after converting, tidying', async () => {
    const compile = () => page.evaluate(async () => (await fetch('/api/pine/compile', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: window.__chartwick.pine().script.source }) })).json());
    for (const kind of ['indicator', 'strategy', 'library']) {
      await page.evaluate(() => window.__chartwick.pine().reset('', 'x'));
      await run(page, 'pine.new', { kind });
      await page.waitForFunction((k) => window.__chartwick.pine().script.source.includes(`${k}(`), kind);
      const r = await compile();
      t.ok(r.ok && r.kind === kind && r.warnings.length === 0, `${kind}: ${JSON.stringify(r)}`);
    }
    await reset(page, '//@version=4\nstudy("Old",overlay=true)\nlen=input(14,"Len",type=input.integer)\ns=sma(close,len)\nplot(s,color=red,transp=60)\nplot(iff(close>s,max(high,s),na),"Top")\n', 'Old');
    await run(page, 'pine.convert');
    await page.waitForFunction(() => window.__chartwick.pine().script.source.startsWith('//@version=6'));
    await run(page, 'pine.format');
    const r = await compile();
    t.ok(r.ok, JSON.stringify(r.errors));
    t.ok((await page.evaluate(() => window.__chartwick.pine().script.source)).includes('s = ta.sma(close, len)'), 'not tidied');
  });

  await t.step('what the conversion says is still there when the text has been checked again', async () => {
    await reset(page, '//@version=4\nstudy("Old")\nplot(timeframe.period == "D" ? close : open)\n', 'Old');
    await run(page, 'pine.convert');
    const notes = page.locator('.pine-drawer .pine-row.warning');
    await notes.first().waitFor();
    await page.waitForTimeout(1500);
    t.equal(await notes.count(), 1, 'notes of the conversion');
    await page.evaluate(() => window.__chartwick.pine().drawer(null));
  });

  await t.step('add to the chart, change an input live, cancel puts it back', async () => {
    await reset(page, MINE, 'Mine');
    t.equal(await page.locator('.pine-bar .primary').textContent(), 'Add to chart', 'button');
    await page.click('.pine-text .cm-content');
    await page.keyboard.press('Control+Enter');
    await status(page, 'ok');
    t.equal(await page.locator('.pine-bar .primary').textContent(), 'Update on chart', 'button afterwards');
    await page.keyboard.press('Control+s');
    await page.fill('.dialog input', 'My average');
    await page.keyboard.press('Enter');
    const shown = page.evaluate(() => new Promise((done) => {
      // The line stays on the chart while the preview becomes a saved script.
      let gaps = 0;
      const look = () => {
        const m = window.__chartwick.chart().plugin('indicators');
        const i = m.list()[0];
        if (!i || !m.result(i.key)) gaps++;
        if (window.__chartwick.pine().script.id !== null) done(gaps);
        else requestAnimationFrame(look);
      };
      look();
    }));
    t.equal(await shown, 0, 'frames without the line while saving');
    const [mine] = await inds(page);
    t.ok(mine?.id && !mine.error, `not on the chart: ${JSON.stringify(mine)}`);
    const values = () => page.evaluate((k) => window.__chartwick.chart().plugin('indicators').result(k).plots[0].values.at(-1), mine.key);
    const old = await values();
    await run(page, 'indicator.settings', { ids: [mine.key] });
    await page.waitForSelector('.dialog');
    const field = page.locator('.dialog input[type="number"], .dialog input[inputmode]').first();
    await field.fill('60');
    await field.press('Tab');
    await page.waitForFunction(([k, v]) => window.__chartwick.chart().plugin('indicators').result(k)?.plots[0].values.at(-1) !== v, [mine.key, old]);
    await t.shot(page, 'input-live');
    await page.locator('.dialog .btn', { hasText: 'Cancel' }).click();
    await page.waitForFunction(([k, v]) => window.__chartwick.chart().plugin('indicators').result(k)?.plots[0].values.at(-1) === v, [mine.key, old]);
  });

  await t.step('versions: difference and restore', async () => {
    await page.evaluate(() => window.__chartwick.pine().goTo(4));
    await page.keyboard.press('Control+/');
    await page.keyboard.press('Control+s');
    await page.waitForFunction(() => !window.__chartwick.pine().script.dirty);
    await run(page, 'pine.history');
    await page.waitForSelector('.pine-diff .line.add');
    t.equal(await page.locator('.pine-version').count(), 2, 'versions');
    await t.shot(page, 'history');
    await page.click('.pine-history .btn.primary');
    await page.waitForFunction(() => window.__chartwick.pine().script.source.includes('\nplot(ta.sma'));
    t.equal(await page.evaluate(() => window.__chartwick.pine().script.dirty), false, 'dirty after restoring');
  });

  await t.step('everything a script draws', async () => {
    await run(page, 'indicator.removeAll');
    await page.evaluate(() => window.__chartwick.panels.setSize('bottom', 150));
    await reset(page, EVERYTHING, 'Everything');
    await run(page, 'pine.run');
    await page.waitForSelector('.pine-status.ok, .pine-status.error');
    t.equal(await page.locator('.pine-status-text').textContent().then((x) => x.startsWith('On the chart')), true, await page.locator('.pine-status-text').textContent());
    await page.evaluate(() => window.__chartwick.panels.close('bottom'));
    await page.waitForTimeout(500);
    await t.shot(page, 'everything');
    await run(page, 'app.theme');
    await page.waitForTimeout(300);
    await t.shot(page, 'everything-light');
    await run(page, 'app.theme');
  });

  await t.step('a strategy offers its report and leaves the editor in its place, an indicator has none', async () => {
    await run(page, 'indicator.removeAll');
    const front = () => page.evaluate(() => window.__chartwick.panels.current('bottom'));
    await openPine(page);
    await page.evaluate(() => window.__chartwick.panels.setSize('bottom', 420));
    await reset(page, MINE, 'Mine');
    await page.click('.pine-bar .primary');
    await status(page, 'ok');
    await page.waitForTimeout(500);
    t.equal(await front(), 'pine', 'panel after running an indicator');
    t.ok(await page.locator('.pine-result').isHidden(), 'an indicator has no report');
    await reset(page, STRATEGY, 'Crossing');
    await page.click('.pine-bar .primary');
    await page.waitForSelector('.pine-result:not([hidden])');
    await page.waitForTimeout(500);
    t.equal(await front(), 'pine', 'panel after running a strategy');
    await page.click('.pine-result');
    await page.waitForFunction(() => window.__chartwick.panels.current('bottom') === 'tester');
    await page.waitForFunction(() => document.querySelector('.st-name span')?.textContent.includes('Crossing'));
    await t.shot(page, 'strategy-in-tester');
    await openPine(page);
    t.equal(await front(), 'pine', 'panel after going back to the editor');
    await run(page, 'indicator.removeAll');
  });

  await t.step('indicator on indicator', async () => {
    await run(page, 'indicator.removeAll');
    await run(page, 'indicator.add', { id: 'lib:rsi', name: 'RSI' });
    await page.waitForFunction(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.list()[0] && m.result(m.list()[0].key); });
    const key = (await inds(page))[0].key;
    await run(page, 'indicator.addOn', { ids: [key] });
    await page.fill('.ind-dialog input', 'EMA');
    await page.waitForSelector('.ind-row[data-id="lib:ema"]');
    await page.click('.ind-row[data-id="lib:ema"]');
    await page.waitForFunction(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().length === 2 && m.list().every((i) => m.result(i.key)); });
    const last = await page.evaluate(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().map((i) => m.result(i.key).plots[0].values.at(-1)); });
    t.ok(last[1] > 0 && last[1] < 100, `an average of the RSI is ${last[1]}`);
    const [a, b] = await page.evaluate(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().map((i) => m.paneOf(i.key)); });
    t.equal(b, a, 'pane of the average');
    await page.waitForTimeout(300);
    await t.shot(page, 'on-indicator');
    // The server judges alerts on prices: only the RSI itself can have one.
    const offers = [];
    for (const i of await inds(page)) {
      await page.locator(`.legend-row[data-row="${i.key}"] .legend-title`).click({ button: 'right' });
      await page.waitForSelector('.menu-pop');
      offers.push((await readLevel(page, 0)).some((x) => x.id === 'alert.create'));
      await closeMenus(page);
    }
    t.equal(offers, [true, false], 'menus with an alert');
  });

  await t.step('a strategy on the RSI and one on the bars, picked in the dialog', async () => {
    const trades = [];
    for (const on of [(await inds(page))[0].key, 'main']) {
      const n = (await inds(page)).length;
      await run(page, 'indicator.add', { on });
      await page.fill('.ind-dialog input', 'strat');
      await page.click('.ind-row[data-id="lib:strat_ma_cross"]');
      await page.waitForFunction((k) => { const m = window.__chartwick.chart().plugin('indicators'); const i = m.list()[k]; return i && (m.problem(i.key) || m.result(i.key)?.strategy); }, n);
      const s = (await inds(page))[n];
      t.ok(!s.error, `on ${on}: ${s.error}`);
      t.equal(Object.values(s.sources ?? {}).map((x) => x.key), on === 'main' ? [] : [on], 'its source');
      trades.push(await page.evaluate((k) => window.__chartwick.chart().plugin('indicators').result(k).strategy.orders.map((o) => o.time).join(), s.key));
      await page.waitForFunction(() => window.__chartwick.panels.current('bottom') === 'tester');
      await t.shot(page, on === 'main' ? 'strategy-on-bars' : 'strategy-on-rsi');
      await run(page, 'indicator.remove', { ids: [s.key] });
      await page.evaluate(() => window.__chartwick.panels.close('bottom'));
    }
    t.ok(trades[0] !== trades[1] && trades.every((x) => x.length > 0), 'both trade alike');
  });

  await t.step('settings: style and visibility tabs', async () => {
    const key = (await inds(page))[0].key;
    await run(page, 'indicator.settings', { ids: [key] });
    await page.waitForSelector('.dialog [role="tab"]');
    const tabs = page.locator('.dialog [role="tab"]');
    for (let i = 0; i < (await tabs.count()); i++) {
      await tabs.nth(i).click();
      await page.waitForTimeout(100);
      await t.shot(page, `settings-${i + 1}`);
    }
    await page.keyboard.press('Escape');
  });

  await t.step('console, runtime error, profiler', async () => {
    await run(page, 'indicator.removeAll');
    await openPine(page);
    await page.evaluate(() => window.__chartwick.panels.setSize('bottom', 420));
    await reset(page, LOGS, 'Logs');
    await page.click('.pine-text .cm-content');
    await page.keyboard.press('Control+`');
    await run(page, 'pine.run');
    await page.waitForSelector('.pine-row.log.warning');
    await t.shot(page, 'console');
    const kept = await page.evaluate(async () => {
      const m = window.__chartwick.chart().plugin('indicators');
      const row = document.querySelector('.pine-row.log');
      m.events.emit('updated', m.list()[0].key);
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      return row.isConnected;
    });
    t.ok(kept, 'a live price replaces rows that have not changed');
    const range = await page.evaluate(() => window.__chartwick.chart().visibleTimeRange());
    await page.click('.pine-row.log.warning');
    await page.waitForFunction((r) => JSON.stringify(window.__chartwick.chart().visibleTimeRange()) !== r, JSON.stringify(range));
    await run(page, 'pine.profiler');
    await page.waitForSelector('.pine-table tbody tr');
    await page.waitForSelector('.pine-cost');
    await t.shot(page, 'profiler');
    await run(page, 'pine.profiler');
    t.expected.push(/422|400/);
    await reset(page, '//@version=6\nindicator("Boom")\nif bar_index == 50\n    runtime.error("stop here")\nplot(close)\n', 'Boom');
    await run(page, 'pine.run');
    await status(page, 'error');
    await page.evaluate(() => window.__chartwick.pine().drawer('console'));
    await page.waitForSelector('.pine-row.log.error:has-text("stop here")');
    await t.shot(page, 'runtime-error');
  });

  await t.step('reference, included script is read only, copy', async () => {
    await page.evaluate(() => window.__chartwick.pine().drawer(null));
    await page.evaluate(() => window.__chartwick.pine().reference('ta.sma'));
    await page.waitForSelector('.pine-ref-item[open]:has-text("ta.sma")');
    await t.shot(page, 'reference');
    await page.click('.pine-ref-head .icon-btn');
    await page.evaluate(() => window.__chartwick.pine().reset('x', 'x'));
    await run(page, 'pine.open', { id: 'lib:rsi', name: 'RSI' });
    await page.waitForSelector('.pine-locked:not([hidden])');
    await t.shot(page, 'read-only');
    await page.click('.pine-locked [data-command="pine.duplicate"]');
    await page.waitForSelector('.pine-locked', { state: 'hidden' });
    t.equal(await page.evaluate(() => window.__chartwick.pine().script.dirty), true, 'an unsaved copy');
  });

  await t.step('places: right, floating, full; a draft survives a reload', async () => {
    for (const area of ['right', 'float', 'bottom']) {
      await run(page, `panel.move.${area}`, { ids: ['pine'] });
      await page.waitForSelector(`.dock-${area}:not([hidden]) .pine-text .cm-content`);
      await page.waitForTimeout(150);
      await t.shot(page, `place-${area}`);
      const over = await page.evaluate(() => { const b = document.querySelector('.pine-bar'); return [b.scrollWidth - b.clientWidth, document.querySelector('.pine-status').offsetHeight]; });
      t.ok(over[0] <= 0 && over[1] < 50, `${area}: the bar does not fit: ${over}`);
    }
    await run(page, 'panel.full', { ids: ['pine'] });
    await page.waitForTimeout(150);
    await t.shot(page, 'place-full');
    await run(page, 'panel.full', { ids: ['pine'] });
    await page.click('.pine-text .cm-content');
    await page.keyboard.press('Control+ArrowUp');
    await page.keyboard.type('// my draft\n');
    await page.reload();
    await ready(page);
    await openPine(page);
    t.ok(await page.evaluate(() => window.__chartwick.pine().script.source.startsWith('// my draft\n')), 'the draft is gone');
  });

  await t.step('speed: 500 labels, boxes and lines on 5,000 bars', async () => {
    await page.evaluate(() => { window.__chartwick.panels.close('bottom'); window.__chartwick.workspace.setInterval('1m'); });
    await page.waitForTimeout(300);
    await ready(page);
    await run(page, 'indicator.removeAll');
    for (let i = 0; i < 40; i++) {
      const n = await page.evaluate(() => window.__chartwick.chart().data.length);
      if (n >= 5000) break;
      await page.evaluate(() => window.__chartwick.chart().lwc.timeScale().setVisibleLogicalRange({ from: -50, to: 200 }));
      await page.waitForFunction((was) => window.__chartwick.chart().data.length > was, n, { timeout: 15_000 });
    }
    await openPine(page);
    await reset(page, `//@version=6
indicator("Many", overlay = true, max_labels_count = 500, max_boxes_count = 500, max_lines_count = 500)
if bar_index % 9 == 0
    label.new(bar_index, high, str.tostring(bar_index), style = label.style_label_down)
    box.new(bar_index, high, bar_index + 5, low, text = "b")
    line.new(bar_index, low, bar_index + 9, high)
plot(ta.sma(close, 20))
`, 'Many');
    await run(page, 'pine.run');
    await page.waitForSelector('.pine-status.ok');
    await page.evaluate(() => window.__chartwick.panels.close('bottom'));
    const counts = await page.evaluate(() => { const m = window.__chartwick.chart().plugin('indicators'); const r = m.result(m.list()[0].key); return [r.labels.length, r.boxes.length, r.lines.length]; });
    t.ok(counts.every((n) => n >= 500), `drawn: ${counts}`);
    await page.waitForFunction(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.paneOf(m.list()[0].key) === 'main'; });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Profiler.enable');
    // Processor time, so that other work of the machine does not count.
    await cdp.send('Performance.enable', { timeDomain: 'threadTicks' });
    const scriptMs = async () => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'ScriptDuration').value * 1000;
    const box = await page.locator('.chart-canvas').first().boundingBox();
    // With 5,000 bars all of the 1,500 things are in view.
    for (const [count, most] of [[300, 12], [5000, 40]]) {
      await page.evaluate((n) => { const c = window.__chartwick.chart(); c.lwc.timeScale().setVisibleLogicalRange({ from: c.data.length - n, to: c.data.length }); }, count);
      await page.waitForTimeout(600);
      await t.shot(page, `many-${count}`);
      await page.mouse.move(box.x + 200, box.y + 250);
      const from = await scriptMs();
      await cdp.send('Profiler.start');
      await page.mouse.down();
      for (let i = 1; i <= 100; i++) await page.mouse.move(box.x + 200 + i * 6, box.y + 250);
      await page.mouse.up();
      const { profile } = await cdp.send('Profiler.stop');
      const script = ((await scriptMs()) - from) / 100;
      // Our own code: painting without a graphics card takes most of the time here, and says nothing about a real one.
      const spent = new Map();
      let all = 0;
      const nodes = new Map(profile.nodes.map((n) => [n.id, n.callFrame]));
      profile.samples.forEach((id, i) => {
        const { url, functionName, lineNumber, columnNumber } = nodes.get(id);
        if (['(idle)', '(program)', '(root)'].includes(functionName)) return;
        all += profile.timeDeltas[i] / 1e5;
        const file = url.split('/').at(-1);
        if (!file || file.startsWith('lightweight')) return;
        const name = `${functionName || '?'} ${file}:${lineNumber + 1}:${columnNumber}`;
        spent.set(name, (spent.get(name) ?? 0) + profile.timeDeltas[i] / 1e5);
      });
      const ms = (script * [...spent.values()].reduce((a, b) => a + b, 0)) / all;
      console.log(`    ${count} bars on screen: ${ms.toFixed(1)} ms of our code a move of ${script.toFixed(1)}, ${all.toFixed(1)} on the clock; ${[...spent].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([n, v]) => `${n} ${v.toFixed(2)}`).join(', ')}`);
      t.ok(ms < most, `dragging takes ${ms.toFixed(1)} ms of our code a move`);
    }
    await run(page, 'indicator.removeAll');
  });

  await t.step('on a phone', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true });
    await phone.tap('.rail [data-panel-button="pine"]');
    await phone.waitForSelector('.pine-text .cm-content');
    await reset(phone, EVERYTHING, 'Everything');
    await phone.waitForTimeout(800);
    await t.shot(phone, 'phone-editor');
    t.equal(await phone.evaluate(() => document.documentElement.scrollWidth), 390, 'width of the page');
    await phone.tap('.pine-bar .primary');
    await status(phone, 'ok');
    await phone.tap('.pine-name');
    await phone.waitForSelector('.menu-item');
    await t.shot(phone, 'phone-menu');
    await phone.keyboard.press('Escape');
    // A long press opens the menus a right click opens; words keep the phone's own selection.
    const press = async (selector, name, wanted) => {
      await phone.locator(selector).first().scrollIntoViewIfNeeded();
      const b = await phone.locator(selector).first().boundingBox();
      await longPress(phone, { x: b.x + Math.min(60, b.width / 2), y: b.y + b.height / 2 });
      const ids = (await readLevel(phone, 0)).map((x) => x.id);
      await t.shot(phone, `phone-press-${name}`);
      t.ok(wanted.every((id) => ids.includes(id)), `${name}: ${ids}`);
      await closeMenus(phone);
    };
    await press('.pine-status', 'bar', ['pine.save', 'pine.openDialog']);
    await reset(phone, LOGS, 'Logs');
    await phone.evaluate(() => { const e = window.__chartwick.pine(); e.drawer('console'); return e.run(); });
    await phone.waitForSelector('.pine-row.log');
    await press('.pine-row.log', 'console', ['pine.log.copy']);
    await phone.evaluate(() => window.__chartwick.pine().drawer(null));
    await run(phone, 'pine.openDialog');
    await phone.waitForSelector('.pine-script');
    await t.shot(phone, 'phone-open');
    await press('.pine-script', 'script', ['pine.open']);
    await phone.keyboard.press('Escape');
    await phone.tap('.rail [data-panel-button="pine"]');
    await phone.waitForTimeout(400);
    await t.shot(phone, 'phone-chart');
  });
}
