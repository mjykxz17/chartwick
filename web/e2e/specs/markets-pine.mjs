import { readFileSync } from 'node:fs';
import { checks, plain, run, serverHelpers } from '../checks-panels.mjs';
import { PHONE, until } from '../lib.mjs';
import { clickEvery, closeMenus, copies, dialog, longPress, readMenu, spot, rightClick } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const scanNow = () => window.__chartwick.store.get().prefs['markets.scan'] ?? null;
const reset = (page) => page.evaluate(() => window.__chartwick.store.update((s) => { delete s.prefs['markets.scan']; }));
const item = (label) => `.menu-item:has(.menu-label:text-is("${label}"))`;
const said = (page) => page.textContent('.scan-said');
/** In the order one sees: the rows lie in the page as they were drawn. */
const cells = (page, col) => page.locator('.scan-view .mk-row').evaluateAll((rows, c) => rows.sort((a, b) => a.getAttribute('aria-rowindex') - b.getAttribute('aria-rowindex')).map((r) => r.querySelector(`[data-col="${c}"]`).textContent), col);
const heads = (page) => page.locator('.scan-view .mk-head [data-col]').allTextContents();
/** Until the scan has ended and the table is drawn */
const done = async (page) => {
  await page.waitForFunction(() => /^(Scan again|重新扫描)$/.test(document.querySelector('.scan-run')?.textContent ?? ''), undefined, { timeout: 60_000 });
  await page.waitForTimeout(60);
};
const daysThere = (page) => until(page, async () => { const r = await (await fetch('/api/markets/stocks?limit=1&cols=rsi')).json(); return r.state === 'ok' && r.technical.stocks > 1000 && !r.technical.left; }, undefined, { timeout: 180_000 });
const pick = async (page, words, id) => {
  await page.click('.scan-bar [data-pill="indicator"]');
  await page.fill('.ind-dialog input', words);
  await page.click(`.ind-dialog .ind-row[data-id="${id}"]`);
  await page.waitForSelector('.ind-dialog', { state: 'detached' });
};
const stocks = async (page, label) => {
  await page.click('.scan-bar [data-pill="stocks"]');
  await page.click(item(label));
};
const scan = async (page) => {
  await page.click('.scan-run');
  await done(page);
};

/** One indicator over many stocks, filtered by what it draws */
export default async function (t) {
  const page = await t.open();
  const seen = { clicked: [], disabled: [], failures: [] };

  await t.step('an indicator is chosen, with other inputs, and run over the largest stocks', async () => {
    await run(page, 'markets.screener');
    await daysThere(page);
    await page.click('.mk-top .tab:has-text("Pine screener")');
    await page.waitForSelector('.scan-view .mk-none:has-text("Run an indicator over many stocks")');
    await t.shot(page, 'empty');
    await page.click('.mk-none .btn');
    await page.waitForSelector('.ind-dialog .ind-row');
    const ids = await page.locator('.ind-dialog .ind-row').evaluateAll((els) => els.map((e) => e.dataset.id));
    t.ok(ids.includes('lib:rsi') && !ids.some((x) => x.startsWith('native:')), `${ids.length} to choose from`);
    await page.keyboard.press('Escape');
    await pick(page, 'relative strength index', 'lib:rsi');
    await page.waitForSelector('.mk-none:has-text("newest 640 daily bars")');
    await t.shot(page, 'chosen');
    await page.click('[data-command="scan.inputs"]');
    await page.waitForSelector('.dialog');
    await t.shot(page, 'inputs');
    await page.locator('.dialog input').first().fill('9');
    await page.click('.dialog .btn.primary');
    await page.waitForSelector('.dialog', { state: 'detached' });
    t.ok(Object.values((await page.evaluate(scanNow)).setup.inputs).includes(9), 'the input is kept');
    await page.click('.scan-run');
    await done(page);
    await t.shot(page, 'result');
    t.ok(/^493 stocks · bars to Dec 16 · 7 without daily bars are left out$/.test(await said(page)), await said(page));
    t.ok((await cells(page, 'p0')).every((x) => /^(\d+\.\d\d|—)$/.test(x)), 'values');
    t.ok((await page.locator('.scan-view .mk-row').first().getAttribute('data-symbol')) === 'US:AAPL', 'the largest comes first');
    t.equal(await heads(page), ['Symbol', 'Price', 'Chg %', 'RSI'], 'lines that say nothing are left out');
  });

  await t.step('conditions work at once, without another scan', async () => {
    const asked = [];
    page.on('request', (r) => r.url().includes('/api/scans') && asked.push(r.url()));
    await page.click('.scan-bar [data-pill="add"]');
    await page.waitForSelector(item('RSI'));
    await t.shot(page, 'condition-menu');
    await page.click(item('RSI'));
    await page.waitForSelector('.scan-cond');
    await page.click('.scan-cond .btn.primary');
    await page.waitForSelector('.scan-cond .mk-wrong:has-text("Not a number")');
    await t.shot(page, 'condition');
    await page.selectOption('.scan-cond select >> nth=0', 'below');
    await page.fill('.scan-cond .mk-fields .field >> nth=0', '30');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-cond="p0"]:has-text("RSI < 30")');
    await page.waitForFunction(() => / of 493 match/.test(document.querySelector('.scan-said').textContent));
    const low = (await cells(page, 'p0')).map(Number);
    t.ok(low.length > 0 && low.every((x) => x < 30), `${low.length} below 30`);
    await page.click('.scan-view .mk-head [data-col="p0"] .mk-sort');
    await page.waitForTimeout(100);
    await page.click('.scan-view .mk-head [data-col="p0"] .mk-sort');
    await page.waitForSelector('.mk-head [data-col="p0"][aria-sort="ascending"]');
    const up = (await cells(page, 'p0')).map(Number);
    t.equal(up, [...up].sort((a, b) => a - b), 'sorted upwards');
    await page.click('[data-cond="p0"] .mk-pill-main');
    await page.selectOption('.scan-cond select >> nth=0', 'between');
    await page.fill('.scan-cond .mk-fields .field >> nth=0', '60');
    await page.fill('.scan-cond .mk-fields .field >> nth=1', '50');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-cond="p0"]:has-text("RSI 50 – 60")');
    await page.waitForTimeout(100);
    t.ok((await cells(page, 'p0')).every((x) => Number(x) >= 50 && Number(x) <= 60), 'between, whichever is typed first');
    await t.shot(page, 'conditions');
    await page.click('[data-cond="p0"] .mk-pill-x');
    await page.waitForSelector('[data-cond="p0"]', { state: 'detached' });
    t.equal(asked, [], 'questions to the server');
  });

  await t.step('two lines against each other, by the week, over a watchlist', async () => {
    await pick(page, 'macd', 'lib:macd');
    await page.click('.scan-bar [data-pill="add"]');
    await page.click('.menu-item:has(.menu-label:text-is("MACD"))');
    await page.selectOption('.scan-cond select >> nth=0', 'above');
    await page.selectOption('.scan-cond select >> nth=1', { label: 'Signal line' });
    await page.click('.scan-cond .btn.primary');
    await page.click('.scan-bar [data-tf="1W"]');
    await scan(page);
    await page.waitForFunction(() => / of 49\d match · bars to the week of Dec 14 /.test(document.querySelector('.scan-said').textContent));
    const [a, b] = [await cells(page, 'p1'), await cells(page, 'p2')];
    t.ok(a.length > 5 && a.every((x, i) => Number(x) >= Number(b[i])), `${a.length} with the MACD above its signal: ${a.slice(0, 3)} ${b.slice(0, 3)}`);
    await t.shot(page, 'weekly');
    await page.click('.scan-bar [data-pill="stocks"]');
    await page.waitForSelector('.menu-item:has-text("200 largest stocks")');
    await t.shot(page, 'stocks-menu');
    await page.click(item('Watchlist'));
    await page.click('.scan-bar [data-command="scan.reset"]');
    await scan(page);
    t.ok((await page.locator('.mk-row[data-symbol="US:AAPL"]').count()) === 1 && (await page.locator('.mk-row').count()) < 40, 'the stocks of the list');
    await t.shot(page, 'watchlist');
    await page.click('.scan-bar [data-tf="1D"]');
    await stocks(page, '200 largest stocks');
  });

  const make = (name, source) => page.evaluate(async ([n, s]) => {
    const r = await (await fetch('/api/scripts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: n, source: s }) })).json();
    return r.id;
  }, [name, source]);

  await t.step('signals of a script of one\'s own', async () => {
    const id = await make('My cross', '//@version=6\nindicator("My cross", overlay=true)\nn = input.int(5, "Fast")\nf = ta.ema(close, n)\ns = ta.ema(close, 20)\nplot(f, "Fast")\nplot(s, "Slow")\nplotshape(ta.crossover(f, s), "Up", shape.triangleup)\nalertcondition(ta.crossunder(f, s), "Down")\n');
    await page.reload();
    await page.waitForFunction(() => window.__chartwick?.chart?.());
    await run(page, 'markets.pine');
    await pick(page, 'my cross', id);
    await scan(page);
    t.equal(await heads(page), ['Symbol', 'Price', 'Chg %', 'Fast', 'Slow', 'Up', 'Down'], 'columns');
    await page.click('.scan-bar [data-pill="add"]');
    await page.click(item('Up'));
    await page.waitForSelector('.scan-cond .mk-choices');
    await t.shot(page, 'signal');
    await page.click('.scan-cond .btn:text-is("in the last 5 days")');
    await page.waitForSelector('[data-cond="s0"]:has-text("Up in the last 5 days")');
    await page.waitForTimeout(100);
    const ago = await cells(page, 's0');
    t.ok(ago.length > 0 && ago.every((x) => /^(today|[1-4] d ago)$/.test(x)), ago.join());
    await t.shot(page, 'signals');
    // It comes back with its conditions.
    await pick(page, 'relative strength index', 'lib:rsi');
    // The other one has none.
    await page.waitForFunction(() => !document.querySelector('[data-cond]'));
    await pick(page, 'my cross', id);
    await page.waitForSelector('[data-cond="s0"]:has-text("Up in the last 5 days")');
  });

  await t.step('a script that stops says so, and a long scan can be stopped', async () => {
    const bad = await make('Broken', '//@version=6\nindicator("Broken")\na = array.new_float(0)\nplot(array.get(a, 3))\n');
    const slow = await make('Slow', '//@version=6\nindicator("Slow")\nx = 0.0\nfor i = 0 to 900\n    x += math.sin(close * i)\nplot(x)\n');
    await page.reload();
    await page.waitForFunction(() => window.__chartwick?.chart?.());
    await serverHelpers(page);
    await run(page, 'markets.pine');
    await pick(page, 'broken', bad);
    await scan(page);
    await page.waitForSelector('.scan-view .mk-notice:has-text("The script stopped:")');
    await t.shot(page, 'broken');
    await pick(page, 'slow', slow);
    await stocks(page, '1,500 largest stocks');
    await page.click('.scan-run');
    await page.waitForFunction(() => /^\d+ of 1,500 · about \d+ (s|min) left · bars to /.test(document.querySelector('.scan-said').textContent), undefined, { timeout: 30_000 });
    await t.shot(page, 'running');
    // The rest of the page goes on while it runs.
    await run(page, 'markets.close');
    await run(page, 'markets.open');
    await page.waitForFunction(() => document.querySelector('.scan-run')?.textContent === 'Stop' && document.querySelectorAll('.scan-view .mk-row').length > 10);
    await page.click('.scan-run');
    await page.waitForSelector('.scan-view .mk-notice:has-text("Stopped after")');
    t.ok((await page.locator('.scan-view .mk-row').count()) > 10, 'what was done stays');
    await t.shot(page, 'stopped');
  });

  await t.step('a file with the result', async () => {
    await pick(page, 'relative strength index', 'lib:rsi');
    await stocks(page, '200 largest stocks');
    await run(page, 'scan.unsort');
    await scan(page);
    const [file] = await Promise.all([page.waitForEvent('download'), page.click('.scan-bar [data-command="scan.export"]')]);
    t.ok(/^Relative-Strength-Index-.*\.csv$/.test(file.suggestedFilename()), file.suggestedFilename());
    await file.saveAs(`${t.out}/scan.csv`);
    const lines = readFileSync(`${t.out}/scan.csv`, 'utf8').trim().split('\r\n');
    t.ok(lines[0].endsWith('Symbol,Name,Price,Chg %,RSI') && lines.length > 190 && lines[1].startsWith('AAPL,Apple Inc.,'), `${lines.length} lines, ${lines[0]} / ${lines[1]}`);
  });

  const right = (selector) => async () => {
    await page.locator(selector).first().click({ button: 'right', position: { x: 30, y: 10 } });
    await page.waitForSelector('.menu-pop');
  };
  const look = () => { const s = window.__chartwick.store.get().prefs['markets.scan']; return s.looks?.[s.setup.id] ?? null; };
  const afresh = (p) => p.evaluate(() => window.__chartwick.store.update((s) => { delete s.prefs['markets.scan'].looks; })).then(() => p.waitForTimeout(120));
  const back = { after: afresh };
  const again = async (p) => { await p.evaluate(() => window.__chartwick.workspace.setSymbol('TVC:SPX')); await run(p, 'markets.pine'); await p.waitForSelector('.scan-view .mk-row'); };
  const own = {
    ...checks,
    'scan.sort': plain(look, back),
    'scan.unsort': plain(look, { before: (p) => run(p, 'scan.sort', { column: 'p0' }).then(() => p.waitForTimeout(80)), want: (_i, _b, now) => now.sort === '', ...back }),
    'scan.column': plain(look, back),
    'scan.columnsAuto': plain(look, { before: (p) => run(p, 'scan.column', { column: 'volume' }).then(() => p.waitForTimeout(80)), ...back }),
    'scan.columnMove': plain(look, back),
    'scan.condition': { after: async (p) => { await p.waitForSelector('.scan-cond'); await p.keyboard.press('Escape'); await p.waitForSelector('.scan-cond', { state: 'detached' }); } },
    'scan.export': { click: async (p, open, entry) => { await open(); await Promise.all([p.waitForEvent('download'), p.click(item(entry.label))]); } },
    'scan.copyRow': copies((text) => /^[A-Z.-]+\t.+\t[\d.,]+\t[+-]?[\d.]+%\t\d+\.\d\d$/.test(text)),
    'scan.chart': plain(() => [window.__chartwick.chart().symbol, window.__chartwick.chart().plugin('indicators').list().map((x) => [x.id, x.inputs])], {
      want: (_i, _b, now) => now[0] === 'US:GOOG' && now[1].some(([id, inputs]) => id === 'lib:rsi' && Object.values(inputs).includes(9)),
      after: async (p) => { t.equal(await p.evaluate(() => window.__chartwick.chart().tf), '1D', 'the interval of the scan'); await t.shot(p, 'on-the-chart'); await again(p); },
    }),
    'markets.chart': plain(() => window.__chartwick.chart().symbol, { after: again }),
    'markets.newCell': plain(() => window.__chartwick.workspace.count, { after: (p) => run(p, 'layout.single').then(() => again(p)) }),
    'markets.compare': plain(() => window.__chartwick.chart().plugin('compare').list().map((c) => c.symbol), { after: (p) => run(p, 'compare.removeAll').then(() => again(p)) }),
    'markets.compareAll': plain(() => window.__chartwick.chart().plugin('compare').list().map((c) => c.symbol), { after: (p) => run(p, 'compare.removeAll').then(() => again(p)) }),
    'markets.copySymbols': copies((text) => text.split('\n').length === 3),
    'alert.create': dialog('.alert-dialog'),
    'symbol.info': dialog(''),
    'note.edit': dialog(''),
  };
  await t.step('every entry of a row', async () => {
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('TVC:SPX'));
    await run(page, 'scan.inputs');
    await page.locator('.dialog input').first().fill('9');
    await page.click('.dialog .btn.primary');
    await scan(page);
    await clickEvery(t, page, 'markets.stock, Pine screener', right('.scan-view .mk-row[aria-rowindex="4"]'), own, seen);
  });
  await t.step('every entry of a column', async () => {
    await right('.scan-view .mk-head [data-col="pct"]')();
    await t.shot(page, 'column-menu');
    await closeMenus(page);
    await clickEvery(t, page, 'scan.header', right('.scan-view .mk-head [data-col="pct"]'), own, seen);
  });
  await t.step('every entry of several rows', async () => {
    await page.click('.scan-view .mk-row[aria-rowindex="2"]');
    await page.click('.scan-view .mk-row[aria-rowindex="4"]', { modifiers: ['Shift'] });
    await clickEvery(t, page, 'markets.stocks, Pine screener', right('.scan-view .mk-row[aria-rowindex="3"]'), own, seen, ['watchlist.flag', 'markets.copySymbols']);
  });
  await run(page, 'markets.close');

  await t.step('from an indicator on the chart, with its inputs', async () => {
    await page.evaluate(() => window.__chartwick.chart().plugin('indicators').list().map((x) => x.key).forEach((k) => window.__chartwick.commands.run('indicator.remove', { ids: [k] })));
    const length = await page.evaluate(async () => (await (await fetch('/api/indicators')).json()).indicators.find((x) => x.id === 'lib:rsi').inputs[0].id);
    await run(page, 'indicator.add', { id: 'lib:rsi', name: 'RSI', inputs: { [length]: 21 } });
    const key = await page.waitForFunction(() => window.__chartwick.chart().plugin('indicators').list()[0]?.key).then((h) => h.jsonValue());
    const at = await spot(page, 'indicator', key);
    await rightClick(page, at);
    await t.shot(page, 'indicator-menu');
    await page.click(item('Find stocks with this indicator'));
    await done(page);
    t.equal((await page.evaluate(scanNow)).setup.inputs, { [length]: 21 }, 'its inputs');
    t.ok((await page.locator('.scan-view .mk-row').count()) > 10, 'it ran at once');
    await run(page, 'markets.close');
  });

  await t.step('light theme', async () => {
    const light = await t.open({ theme: 'light' });
    await run(light, 'markets.pine');
    await scan(light);
    await t.shot(light, 'light');
    await light.context().close();
  });

  await page.context().close();
  const zh = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN' });
  const finger = (selector) => async () => {
    const b = await zh.locator(selector).first().boundingBox();
    await longPress(zh, { x: b.x + Math.min(40, b.width / 2), y: b.y + b.height / 2 });
  };
  await t.step('on a phone, in Chinese', async () => {
    await run(zh, 'markets.pine');
    await zh.waitForSelector('.scan-run');
    await t.shot(zh, 'phone-before');
    await zh.tap('.mk-none .btn');
    await done(zh);
    await t.shot(zh, 'phone');
    t.ok(await zh.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the page is not wider than the screen');
    const [tab, x] = await zh.evaluate(() => ['.mk-top .tab.active', '.mk-close'].map((s) => document.querySelector(s).getBoundingClientRect().toJSON()));
    t.ok(tab.left >= 0 && tab.right <= x.left && x.right <= 390 && Math.abs(tab.top + tab.height / 2 - x.top - x.height / 2) < 4, `the page's tab beside the button that closes it: ${JSON.stringify([tab, x])}`);
    t.ok(/只股票 · 日线到 /.test(await said(zh)), await said(zh));
    for (const at of ['.scan-view .mk-head [data-col="p0"]', '.scan-view .mk-row[aria-rowindex="3"]']) {
      // Lines have the names the script gives them, lists those of the user.
      const labels = (await readMenu(zh, finger(at))).filter((x) => !['scan.column', 'watchlist.addTo'].includes(x.id)).map((x) => x.label);
      t.equal(labels.filter((x) => !/[\u4e00-\u9fff]/.test(x)), [], 'English in the menus');
    }
    await finger('.scan-view .mk-row[aria-rowindex="3"]')();
    await t.shot(zh, 'phone-menu');
    await closeMenus(zh);
    await run(zh, 'scan.condition', { column: 'p0' });
    await zh.waitForSelector('.scan-cond');
    await t.shot(zh, 'phone-condition');
    await zh.keyboard.press('Escape');
  });
  await t.step('every entry by a long press', () =>
    clickEvery(t, zh, 'scan.header, long press', finger('.scan-view .mk-head [data-col="pct"]'), own, seen, ['scan.sort', 'scan.columnMove', 'scan.condition', 'scan.column']));

  console.log(`  ${seen.clicked.length} entries clicked, ${seen.disabled.length} greyed out`);
  t.equal(seen.disabled, [], 'entries greyed out');
  t.equal(seen.failures, [], 'entries that do not work');
}
