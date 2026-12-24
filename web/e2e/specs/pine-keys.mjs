import { openPine, run } from '../checks-panels.mjs';
import { ready, until } from '../lib.mjs';

export const serverArgs = ['-tick', '0'];

const TEXT = 'aa = 1\nbb = aa + 2\nif aa > 1\n    cc = f(aa, bb)  \n    dd = 3\nee = 4';

/** [what, keys, line and column of the cursor, check in the page: (text, selections, dom)] — a selection is [from, to] as text. */
const KEYS = [
  ['comment', ['Control+/'], [1, 1], (s) => s.startsWith('// aa = 1\n')],
  ['comment twice', ['Control+/', 'Control+/'], [1, 1], (s) => s.startsWith('aa = 1\n')],
  ['add a comment', ['Control+k', 'Control+c'], [2, 1], (s) => s.includes('\n// bb = aa')],
  ['remove a comment', ['Control+k', 'Control+c', 'Control+k', 'Control+u'], [2, 1], (s) => s.includes('\nbb = aa')],
  ['line up', ['Alt+ArrowUp'], [2, 1], (s) => s.startsWith('bb = aa + 2\naa = 1')],
  ['line down', ['Alt+ArrowDown'], [1, 1], (s) => s.startsWith('bb = aa + 2\naa = 1')],
  ['copy of the line', ['Shift+Alt+ArrowDown'], [1, 1], (s) => s.startsWith('aa = 1\naa = 1\n')],
  ['copy above', ['Shift+Alt+ArrowUp'], [1, 1], (s) => s.startsWith('aa = 1\naa = 1\n')],
  ['delete the line', ['Control+Shift+K'], [1, 1], (s) => s.startsWith('bb = ')],
  ['indent', ['Control+]'], [1, 1], (s) => s.startsWith('    aa = 1')],
  ['outdent', ['Control+['], [5, 6], (s) => s.includes('\ndd = 3')],
  ['new line above', ['Control+Shift+Enter', 'x'], [5, 6], (s) => s.includes('\n    x\n    dd = 3')],
  ['delete to the end', ['Alt+Delete'], [2, 5], (s) => s.includes('\nbb =\nif')],
  ['fold', ['Control+Alt+['], [3, 1], (_, __, folds) => folds === 1],
  ['unfold', ['Control+Alt+[', 'Control+Alt+]'], [3, 1], (_, __, folds) => folds === 0],
  ['fold all', ['Control+k', 'Control+['], [1, 1], (_, __, folds) => folds === 1],
  ['unfold all', ['Control+k', 'Control+[', 'Control+k', 'Control+j'], [1, 1], (_, __, folds) => folds === 0],
  ['end of the text', ['Control+ArrowDown', 'x'], [1, 1], (s) => s.endsWith('ee = 4x')],
  ['start of the text', ['Control+ArrowUp', 'x'], [4, 1], (s) => s.startsWith('xaa')],
  ['other bracket', ['Control+Shift+\\', 'x'], [4, 11], (s) => s.includes('f(aa, bb)x')],
  ['cursor below', ['Control+Alt+ArrowDown', 'x'], [1, 1], (s) => s.startsWith('xaa = 1\nxbb')],
  ['cursor above', ['Control+Alt+ArrowUp', 'x'], [2, 1], (s) => s.startsWith('xaa = 1\nxbb')],
  ['columns', ['Control+Alt+Shift+ArrowDown', 'Control+Alt+Shift+ArrowRight', 'Control+Alt+Shift+ArrowRight'], [1, 1], (_, sel) => sel.join() === 'aa,bb'],
  ['columns back', ['Control+Alt+Shift+ArrowDown', 'Control+Alt+Shift+ArrowRight', 'Control+Alt+Shift+ArrowUp', 'Control+Alt+Shift+ArrowLeft'], [1, 3], (_, sel) => sel.join() === ''],
  ['columns written over', ['Control+Alt+Shift+ArrowUp', 'Control+Alt+Shift+ArrowRight', 'Control+Alt+Shift+ArrowRight', 'z'], [2, 1], (s) => s.startsWith('z = 1\nz = aa')],
  ['columns by the page', ['Control+Alt+Shift+PageDown', 'Control+Alt+Shift+ArrowRight'], [1, 1], (_, sel) => sel.join('') === 'abi  e'],
  ['next same', ['Control+d', 'Control+d'], [1, 1], (_, sel) => sel.join() === 'aa,aa'],
  ['skip one', ['Control+d', 'Control+d', 'Control+k', 'Control+d'], [1, 1], (_, sel) => sel.length === 2 && sel.every((x) => x === 'aa')],
  ['all the same', ['Control+Shift+L'], [1, 1], (_, sel) => sel.length === 4],
  ['all the same, F2', ['Control+F2'], [1, 1], (_, sel) => sel.length === 4],
  ['all the same, Enter', ['Alt+Enter'], [1, 1], (_, sel) => sel.length === 4],
  ['select the line', ['Control+l'], [1, 3], (_, sel) => sel[0] === 'aa = 1\n'],
  ['selection back', ['Control+l', 'Control+u'], [1, 3], (_, sel) => sel[0] === ''],
  ['larger selection', ['Shift+Alt+ArrowRight', 'Shift+Alt+ArrowRight'], [4, 12], (_, sel) => sel[0] === 'aa, bb'],
  ['smaller selection', ['Shift+Alt+ArrowRight', 'Shift+Alt+ArrowRight', 'Shift+Alt+ArrowLeft'], [4, 12], (_, sel) => sel[0] === 'aa'],
  ['trim', ['Control+k', 'Control+x'], [1, 1], (s) => s.includes('bb)\n')],
  ['undo', ['x', 'Control+z'], [1, 1], (s) => s.startsWith('aa = 1')],
  ['redo', ['x', 'Control+z', 'Control+Shift+Z'], [1, 1], (s) => s.startsWith('xaa = 1')],
];

/** Every shortcut of the editor, pressed on a short text. */
export default async function (t) {
  const page = await t.open();
  await ready(page);
  await openPine(page);
  await page.waitForSelector('.pine-text .cm-content');
  await page.evaluate(() => window.__chartwick.panels.setSize('bottom', 420));
  const start = async (at) => {
    await page.evaluate(([s, l, c]) => { const e = window.__chartwick.pine(); e.reset(s, 'Keys'); e.goTo(l, c); }, [TEXT, ...at]);
    await page.locator('.pine-text .cm-content').focus();
  };

  await t.step('keys of the text', async () => {
    const wrong = [];
    for (const [name, keys, at, check] of KEYS) {
      await start(at);
      for (const k of keys) await page.keyboard.press(k);
      const now = await page.evaluate(() => {
        const { state } = document.querySelector('.pine-text .cm-content').cmTile.view;
        return { text: state.doc.toString(), sel: state.selection.ranges.map((r) => state.sliceDoc(r.from, r.to)), folds: document.querySelectorAll('.pine-text .cm-foldPlaceholder').length };
      });
      if (!check(now.text, now.sel, now.folds)) wrong.push(`${name}: ${JSON.stringify(now)}`);
    }
    t.equal(wrong.join('\n'), '', 'keys');
  });

  await t.step('keys that open something', async () => {
    const opens = async (keys, selector, close = 'Escape') => {
      await start([1, 1]);
      for (const k of keys) await page.keyboard.press(k);
      await page.waitForSelector(selector, { timeout: 5000 }).catch(() => t.ok(false, `${keys} does not open ${selector}`));
      if (close) await page.keyboard.press(close);
    };
    await opens(['Control+f'], '.cm-search');
    await opens(['Control+Alt+f'], '.cm-search [name=replace]:focus');
    await opens(['Control+g'], '.cm-gotoLine, .cm-panel [name=line]');
    await opens(['F1'], '.search-dialog, .dialog');
    await opens(['Control+o'], '.pine-open');
    await opens(['Alt+Space'], '.cm-tooltip-autocomplete');
    await opens(['Control+Space'], '.cm-tooltip-autocomplete');
    await opens(['Control+`'], '.pine-drawer:not([hidden])', 'Control+`');
    await page.evaluate(() => { const e = window.__chartwick.pine(); e.reset('x = ta.sma(close, 5)', 'Keys'); e.goTo(1, 13); });
    await page.locator('.pine-text .cm-content').focus();
    await page.keyboard.press('Control+Shift+Space');
    await page.waitForSelector('.pine-hints');
    await t.shot(page, 'hints');
    await page.keyboard.press('Escape');
    await page.locator('.pine-text .cm-line span', { hasText: /sma/ }).first().click({ modifiers: ['Control'] });
    await page.waitForSelector('.pine-ref-item[open]:has-text("ta.sma")');
    await page.click('.pine-ref-head .icon-btn');
    for (const [keys, word] of [[['Control+k', 'Control+i'], 'indicator('], [['Control+k', 'Control+s'], 'strategy(']]) {
      await page.evaluate(() => window.__chartwick.pine().reset('', 'x'));
      await page.locator('.pine-text .cm-content').focus();
      for (const k of keys) await page.keyboard.press(k);
      await page.waitForFunction((w) => window.__chartwick.pine().script.source.includes(w), word);
    }
  });

  await t.step('find and replace, line at 80 characters, wrapping', async () => {
    await start([1, 1]);
    await page.keyboard.press('Control+Alt+f');
    // The field gets the focus a frame later, and would take what is typed before.
    await page.waitForSelector('.cm-search [name=replace]:focus');
    await page.fill('.cm-search [name=search]', 'aa');
    await page.fill('.cm-search [name=replace]', 'zz');
    await t.shot(page, 'replace');
    await page.click('.cm-search [name=replaceAll]');
    t.equal(await page.evaluate(() => window.__chartwick.pine().script.source.includes('aa')), false, 'something is left');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__chartwick.pine().reset(`// ${'long line '.repeat(30)}\nplot(close)`, 'Keys'));
    for (const id of ['pine.ruler', 'pine.wrap', 'pine.bigger']) await run(page, id);
    await t.shot(page, 'ruler');
    t.equal(await page.locator('.ruled .cm-lineWrapping').count(), 1, 'ruler and wrapping');
    for (const id of ['pine.ruler', 'pine.wrap', 'pine.smaller']) await run(page, id);
  });

  await t.step('the minimap: a click goes there, dragging scrolls, typing and errors show', async () => {
    const long = ['//@version=6', "indicator('Map')", ...Array.from({ length: 900 }, (_, i) => (i % 9 === 0 ? `// part ${i}` : `x${i} = ta.sma(close, ${i + 2}) + ${i}`)), 'plot(close)'].join('\n');
    await page.evaluate((s) => window.__chartwick.pine().reset(s, 'Map'), long);
    t.equal(await page.locator('.pine-map').count(), 0, 'off at first');
    await run(page, 'pine.map');
    const top = () => page.evaluate(() => document.querySelector('.pine-text .cm-scroller').scrollTop);
    const most = await page.evaluate(() => { const s = document.querySelector('.pine-text .cm-scroller'); return s.scrollHeight - s.clientHeight; });
    const drawn = () => page.evaluate(() => { const c = document.querySelector('.pine-map canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) n += d[i] > 0; return n; });
    // An empty canvas is 300 pixels wide, too: only what is painted says that it is there.
    for (const end = Date.now() + 10_000; (await drawn()) <= 1000; await page.waitForTimeout(50)) t.ok(Date.now() < end, 'the map is empty');
    // It gets its place and height with the first picture.
    const box = await page.locator('.pine-map').boundingBox();
    await t.shot(page, 'map');
    await page.mouse.click(box.x + 30, box.y + box.height - 6);
    const there = await top();
    t.ok(there > 0 && there < most, `a click went to ${there} of ${most}`);
    const w = await page.locator('.pine-map-window').boundingBox();
    await page.mouse.move(w.x + 30, w.y + w.height / 2);
    await page.mouse.down();
    await page.mouse.move(w.x + 30, box.y + box.height + 40, { steps: 8 });
    await page.mouse.up();
    t.ok((await top()) > most - 2, `dragged down: ${await top()} of ${most}`);
    const end = await page.locator('.pine-map-window').boundingBox();
    t.ok(Math.abs(end.y + end.height - box.y - box.height) < 3, `the window ends at ${end.y + end.height}, the map at ${box.y + box.height}`);
    await page.evaluate(() => { const e = window.__chartwick.pine(); e.reset("//@version=6\nindicator('Map')\nplot(nothing)", 'Map'); });
    const red = () => page.evaluate(() => { const c = document.querySelector('.pine-map canvas'); const r = c.width / c.clientWidth; const d = c.getContext('2d').getImageData(c.width - Math.round(3 * r), 0, 1, Math.round(12 * r)).data; let n = 0; for (let i = 0; i < d.length; i += 4) n += d[i] > 200 && d[i + 1] < 120; return n; });
    await until(page, () => document.querySelector('.cm-lint-marker-error'));
    t.ok((await red()) > 0, 'no mark at the line with the error');
    await t.shot(page, 'map-error');
    await run(page, 'pine.map');
    t.equal(await page.locator('.pine-map').count(), 0, 'off again');
  });
}
