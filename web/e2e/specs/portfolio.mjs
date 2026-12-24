/** Portfolios: entered by hand, imported and taken over from paper trading; every figure, every menu, two tabs at once, a phone in Chinese. */
import { readFileSync } from 'node:fs';
import { checks, plain, run, serverHelpers } from '../checks-panels.mjs';
import { PHONE, ready, until } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, copies, dialog, drawn, longPress, readMenu, rightClick, spot } from '../menus.mjs';

const NOW = Date.UTC(2026, 11, 16, 15, 30) / 1000;
export const serverArgs = ['-tick', '0', '-now', String(NOW)];

const docs = async () => (await (await fetch('/api/docs/portfolio?full=1')).json()).docs.map((d) => d.data);
const look = () => window.__chartwick.store.get().prefs['portfolio.view'] ?? {};
const field = (name) => `.dialog [data-field="${name}"]`;
const num = (s) => Number(s.replace(/[^\d.−-]/g, '').replace('−', '-'));
const near = (a, b, by = 0.011) => Math.abs(a - b) <= by;

export default async function portfolio(t) {
  const start = async (options) => {
    const page = await t.open(options);
    await page.clock.setFixedTime(new Date(NOW * 1000));
    return page;
  };
  /** The page shows what the server worked out of all that was entered. */
  const settled = async (page) => {
    await page.waitForSelector('.pf[data-state="ready"]', { timeout: 60_000 });
    await drawn(page);
  };
  const show = async (page) => {
    await run(page, 'markets.portfolio');
    await page.waitForSelector('.pf-empty:not([hidden]) h2, .pf-chips [data-portfolio]');
  };
  const tab = async (page, id) => {
    await page.click(`.pf-tabs [data-choice="${id}"]`);
    await page.waitForSelector(`.pf-tabs [data-choice="${id}"][aria-pressed="true"]`);
    await drawn(page);
  };
  const figure = async (page, id) => num(await page.locator(`[data-figure="${id}"] b`).textContent());
  const pick = async (page, name, text, symbol) => {
    await page.click(field(name));
    await page.fill('.search-dialog input', text);
    const row = page.locator(`.search-row[data-symbol="${symbol}"]`);
    // One the search does not list is typed in full, as the dialog says.
    if (text.includes(':')) {
      await row.or(page.locator('.search-dialog', { hasText: 'No match' })).first().waitFor();
      await page.press('.search-dialog input', 'Enter');
    } else await row.click();
    await page.waitForSelector('.search-dialog', { state: 'detached' });
  };
  const count = (page, n) => until(page, async (want) => (await (await fetch('/api/docs/portfolio?full=1')).json()).docs.reduce((k, d) => k + d.data.txs.length, 0) === want, n);
  /** What was paid on that day: its close, before the split of 4:1 at the end of August 2025 four times what the chart shows. */
  const closeOf = (page, symbol, date) => page.evaluate(async ([s, d]) => {
    const r = await (await fetch(`/api/bars?symbol=${s}&tf=1D&limit=700`)).json();
    const i = r.t.findIndex((x) => new Date(x * 1000).toISOString().slice(0, 10) === d);
    if (i < 0) throw new Error(`no bar of ${s} on ${d}`);
    return String(Number((r.c[i] * (s.startsWith('US:') && d < '2025-08-31' ? 4 : 1)).toFixed(4)));
  }, [symbol, date]);
  /** Fills the open form like a person does. */
  const enter = async (page, { type, symbol, date, price, ...more }, { another = false, twice = false } = {}) => {
    await page.click(`.pf-form [data-choice="${type}"]`);
    if (symbol) await pick(page, 'symbol', /^US:|:BTCUSD$/.test(symbol) ? symbol.split(':')[1] : symbol, symbol);
    if (date) {
      await page.fill(field('date'), date);
      await page.press(field('date'), 'Tab');
    }
    for (const [k, v] of Object.entries(more)) await page.fill(field(k), v);
    const trade = symbol && type !== 'dividend' && type !== 'split';
    if (trade || price !== undefined) await page.fill(field('price'), price ?? (await closeOf(page, symbol, date)));
    const save = page.locator(another ? '.pf-dialog .dialog-foot .btn:nth-last-child(2)' : '.pf-dialog .dialog-foot .btn.primary');
    await save.click();
    if (twice) {
      await page.waitForSelector('.pf-dialog .form-error:not([hidden])');
      await save.click();
    }
    if (!another) await page.waitForSelector('.pf-dialog', { state: 'detached' });
    else await page.waitForFunction(() => document.querySelector('.pf-form-sum').textContent.startsWith('Saved'));
  };

  const page = await start();
  await serverHelpers(page);
  /** One step that fails must not take the page from the next. */
  const step = (name, fn) => t.step(name, async () => {
    if ((await page.locator('.pf').count()) === 0) await show(page);
    await fn();
  });

  await t.step('nothing yet: a first portfolio is made and filled by hand', async () => {
    await show(page);
    await t.shot(page, 'empty');
    await page.click('.pf-empty .btn.primary');
    await page.waitForSelector('.pf-settings');
    await page.fill(field('name'), 'Savings');
    await t.shot(page, 'new');
    await page.click('.pf-settings .btn.primary');
    await page.waitForSelector('.pf-chips [data-portfolio].on');
    await page.click('.pf-tabs [data-act="add"]');
    await enter(page, { type: 'deposit', date: '2025-03-03', amount: '30000' }, { another: true });
    await enter(page, { type: 'buy', symbol: 'US:AAPL', date: '2025-03-04', qty: '10.5', fee: '1' }, { another: true });
    await enter(page, { type: 'buy', symbol: 'US:MSFT', date: '2026-02-03', qty: '8', note: 'First one' }, { another: true });
    await enter(page, { type: 'buy', symbol: 'BITSTAMP:BTCUSD', date: '2026-02-03', qty: '0.01' }, { another: true });
    await t.shot(page, 'form');
    await enter(page, { type: 'sell', symbol: 'US:MSFT', date: '2026-05-05', qty: '3' });
    await count(page, 5);
    await settled(page);
    await t.shot(page, 'holdings');
  });

  await step('the figures are those of the server, and add up', async () => {
    const [p] = await page.evaluate(docs);
    t.equal([p.name, p.txs.length, p.txs.every((x) => !x.price || typeof x.price === 'string')], ['Savings', 5, true], 'what is stored');
    const id = await page.locator('.pf-chips .on').getAttribute('data-portfolio');
    const r = await page.evaluate(async (x) => (await fetch(`/api/portfolios/${x}/report`)).json(), id);
    t.equal(r.holdings.length, 3, 'holdings');
    const values = await page.locator('.pf-grid [role="gridcell"][data-column="value"] span').allTextContents();
    const value = await figure(page, 'value');
    t.ok(near(values.reduce((n, x) => n + num(x), 0) + (await figure(page, 'free')), value, 0.03), `${values} and cash make ${value}`);
    t.ok(near(value - 30000, await figure(page, 'gain'), 0.02), 'the whole gain');
    const free = p.txs.reduce((n, x) => n + (x.type === 'deposit' ? Number(x.amount) : (x.type === 'sell' ? 1 : -1) * Number(x.qty) * Number(x.price)) - Number(x.fee ?? 0), 0);
    t.ok(near(free, await figure(page, 'free')), `cash ${free}`);
  });

  await step('more sold than is held is said before it is saved, and marked after', async () => {
    await page.click('.pf-tabs [data-act="add"]');
    await enter(page, { type: 'sell', symbol: 'US:MSFT', date: '2026-06-02', qty: '50' }, { twice: true });
    await count(page, 6);
    await settled(page);
    await page.waitForSelector('[data-notice="lacks"]');
    await tab(page, 'transactions');
    await page.waitForSelector('.pf-grid .pf-mark');
    await t.shot(page, 'problem');
    await page.click('[data-notice="lacks"] .btn');
    t.ok(/More than was held on that day: 5\./.test(await page.locator('.pf-lacks').innerText()), await page.locator('.pf-lacks').innerText());
    await page.keyboard.press('Escape');
    await page.waitForSelector('.dialog', { state: 'detached' });
    const chart = () => page.evaluate(() => JSON.stringify(window.__chartwick.workspace.snapshot().charts));
    const before = await chart();
    for (const [key, n] of [['Control+z', 5], ['Control+y', 6], ['Control+z', 5]]) {
      await page.keyboard.press(key);
      await count(page, n);
    }
    t.equal(await chart(), before, 'the chart behind the page');
    await page.waitForSelector('.pf-grid .pf-mark', { state: 'detached' });
  });

  await step('the split and the dividends are offered, not entered; one step takes them over', async () => {
    await page.click('[data-notice="offers"] .btn');
    await page.waitForSelector('.pf-offers li');
    const n = await page.locator('.pf-offers li').count();
    t.ok(await page.locator('.pf-offers li', { hasText: 'split 4:1' }).count() === 1, 'the split');
    t.ok((await page.evaluate(docs))[0].txs.length === 5, 'something was entered silently');
    await t.shot(page, 'offers');
    await page.click('.dialog [data-act="take-all"]');
    // What comes after the split is worked out with the new number of shares, then it can be taken too.
    await page.waitForFunction((k) => { const l = document.querySelectorAll('.pf-offers li'); return document.querySelector('.pf-offers') === null || (l.length < k && !document.querySelector('[data-act="take-all"]').disabled); }, n);
    if (await page.locator('.pf-offers').count()) await page.click('.dialog [data-act="take-all"]');
    await page.waitForSelector('.pf-offers', { state: 'detached' });
    await settled(page);
    const [p] = await page.evaluate(docs);
    t.equal(p.txs.filter((x) => x.type === 'split').map((x) => [x.symbol, x.ratio, x.date]), [['US:AAPL', '4:1', '2025-08-31']], 'the split');
    const late = p.txs.filter((x) => x.type === 'dividend' && x.symbol === 'US:AAPL' && x.date > '2025-09');
    t.ok(late.length > 0 && late.every((x) => near(Number(x.amount), 42 * 0.25)), `dividends of 42 shares: ${late.map((x) => x.amount)}`);
    await tab(page, 'holdings');
    t.ok((await page.locator('.st-row[data-row="US:AAPL"] [data-column="quantity"]').textContent()) === '42', 'the shares after the split');
  });

  await step('performance: spans, the three pictures, tiles and years', async () => {
    await tab(page, 'performance');
    await settled(page);
    const id = await page.locator('.pf-chips .on').getAttribute('data-portfolio');
    const r = await page.evaluate(async (x) => (await fetch(`/api/portfolios/${x}/report`)).json(), id);
    const all = r.spans.find((x) => x.id === 'All');
    const text = async (x) => num(await page.locator(`[data-tile="${x}"] b`).textContent());
    for (const [tile, v] of [['return', all.return], ['money', all.money], ['benchmark', all.benchmark], ['deviation', all.deviation], ['fall', all.fall.depth]]) t.ok(near(await text(tile), v * 100, 0.006), `${tile}: ${await text(tile)} is not ${v * 100}`);
    t.ok(near(await text('sharpe'), all.sharpe, 0.006), 'Sharpe ratio');
    t.equal(await page.locator('.pf-years tbody tr').evaluateAll((l) => l.map((x) => x.dataset.year)), r.years.map((y) => String(y.year)), 'the years');
    await t.shot(page, 'performance');
    for (const plot of ['value', 'fall', 'growth']) {
      await page.click(`.pf-picks [data-choice="${plot}"]`);
      await page.waitForSelector(`.pf-picks [data-choice="${plot}"][aria-pressed="true"]`);
      const b = await page.locator('.pf-plot .st-plot').boundingBox();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      t.ok(/\d{4}-\d\d-\d\d/.test(await page.locator('.pf-plot .st-plot-tip').innerText()), 'the day under the pointer');
      await t.shot(page, `plot-${plot}`);
    }
    await page.click('.pf-picks [data-choice="3M"]');
    await page.waitForSelector('.pf-picks [data-choice="3M"][aria-pressed="true"]');
    t.ok(near(await text('return'), r.spans.find((x) => x.id === '3M').return * 100, 0.006), 'three months');
    await page.click('.pf-picks [data-choice="All"]');
    await page.locator('.pf-notes').scrollIntoViewIfNeeded();
    await t.shot(page, 'notes');
  });

  await step('breakdown: each way adds up to a hundred', async () => {
    await tab(page, 'breakdown');
    for (const group of ['kind', 'industry', 'currency', 'exchange', 'holding']) {
      await page.click(`.pf-picks [data-choice="${group}"]`);
      await page.waitForSelector(`.pf-picks [data-choice="${group}"][aria-pressed="true"]`);
      await drawn(page);
      const parts = (await page.locator('.pf-part b').allTextContents()).map(num);
      t.ok(near(parts.reduce((a, b) => a + b, 0), 100, 0.05), `${group}: ${parts}`);
    }
    await t.shot(page, 'ring');
    await page.click('.pf-picks [data-choice="bars"]');
    await page.waitForSelector('.pf-part-bar');
    await t.shot(page, 'bars');
    await page.click('.pf-picks [data-choice="ring"]');
  });

  let csv = '';
  const downloads = (name, want = () => true) => ({
    click: async (p, open, item) => {
      const [f] = await Promise.all([p.waitForEvent('download'), clickItem(p, open, item)]);
      t.ok(name.test(f.suggestedFilename()), f.suggestedFilename());
      await f.saveAs(`${t.out}/${f.suggestedFilename()}`);
      const got = readFileSync(`${t.out}/${f.suggestedFilename()}`);
      t.ok(want(got) && !/undefined|NaN/.test(got.subarray(0, 4000).toString()), 'what is in the file');
    },
  });
  const isPng = (b) => b.length > 3000 && b.subarray(1, 4).toString() === 'PNG';
  const names = async () => (await (await fetch('/api/docs/portfolio?full=1')).json()).docs.map((d) => d.data.name).sort();
  const txs = async () => (await (await fetch('/api/docs/portfolio?full=1')).json()).docs.map((d) => [d.data.name, d.data.txs.map((x) => JSON.stringify(x)).sort()]).sort();
  const back = async (p) => { await run(p, 'markets.portfolio'); await p.waitForSelector('.pf[data-state="ready"]'); };
  const chart = plain(() => window.__chartwick.chart().symbol, { radio: true, before: (p) => p.evaluate(() => window.__chartwick.workspace.setSymbol('TVC:SPX')), after: back });
  const own = (tabId) => {
    const home = async (p) => {
      await p.evaluate((id) => window.__chartwick.commands.run('portfolio.tab', id), tabId);
      await p.waitForSelector(`.pf-tabs [data-choice="${tabId}"][aria-pressed="true"]`);
      await settled(p);
    };
    const form = dialog('.pf-dialog', async (p) => p.waitForSelector('.pf-form'));
    return {
      ...checks,
      'markets.chart': chart,
      'symbol.info': dialog(''),
      'alert.create': dialog('.alert-dialog'),
      'markets.refresh': { click: (p, open, item) => Promise.all([p.waitForResponse((r) => r.url().includes('/report')), clickItem(p, open, item)]) },
      'portfolio.open': plain(look, { after: async (p) => { await run(p, 'portfolio.open', { portfolio: (await p.locator('.pf-chips [data-portfolio]', { hasText: 'Savings' }).first().getAttribute('data-portfolio')) }); await home(p); } }),
      'portfolio.tx.add': form,
      'portfolio.tx.edit': form,
      'portfolio.tx.duplicate': form,
      'portfolio.tx.remove': { read: txs, after: home },
      'portfolio.tx.chart': { read: () => window.__chartwick.store.get().prefs['portfolio.marks'] ?? false, undo: false, after: async (p) => { await p.waitForFunction(() => window.__chartwick.chart().plugin('portfolio-marks')?.list().length > 0); await run(p, 'portfolio.marks'); await back(p); } },
      'portfolio.edit': dialog('.pf-settings'),
      'portfolio.new': dialog('.pf-settings'),
      'portfolio.duplicate': { read: names, after: async (p) => drawn(p) },
      'portfolio.remove': { read: names },
      'portfolio.deleted': dialog('.pf-dialog', async (p) => p.waitForSelector('.pf-dialog .pf-offers li')),
      'portfolio.import': dialog('.pf-dialog', async (p) => p.waitForSelector('.pf-import')),
      'portfolio.export': downloads(/^Savings transactions\.csv$/, (b) => ((csv = b.toString()), csv.split('\r\n').length > 6)),
      'portfolio.exportAll': downloads(/\.csv$/),
      'portfolio.xlsx': downloads(/^Savings .*\.xlsx$/, (b) => b.subarray(0, 2).toString() === 'PK'),
      'portfolio.watchlist': plain(() => window.__chartwick.store.get().watchlists.length, { want: (_i, a, b) => b === a + 1, after: (p) => p.evaluate(() => window.restoreLists()) }),
      'portfolio.fromPaper': { after: async (p) => p.waitForSelector('.toast:has-text("has no trades yet")') },
      'portfolio.offers.back': { read: async () => (await (await fetch('/api/docs/portfolio?full=1')).json()).docs.map((d) => d.data.skip?.length ?? 0) },
      'portfolio.closed': plain(look, { after: (p) => run(p, 'portfolio.closed') }),
      'portfolio.plot': plain(look, { radio: true, after: (p) => run(p, 'portfolio.plot', 'growth') }),
      'portfolio.span': plain(look, { radio: true, after: (p) => run(p, 'portfolio.span', 'All') }),
      'portfolio.group': plain(look, { radio: true, after: (p) => run(p, 'portfolio.group', 'holding') }),
      'portfolio.shape': plain(look, { radio: true, after: (p) => run(p, 'portfolio.shape', 'ring') }),
      'portfolio.holding.txs': { after: async (p) => { await p.waitForSelector('.pf-tabs [data-choice="transactions"][aria-pressed="true"]'); t.ok((await p.inputValue('.pf-bar input')) !== '', 'the search'); await p.fill('.pf-bar input', ''); await home(p); } },
      'portfolio.holding.remove': { read: txs, after: home },
      'portfolio.copyText': copies((x) => x.length > 2 && !/undefined|NaN/.test(x)),
      'portfolio.table.copy': copies((x) => x.split('\n').length > 1 && x.split('\n').every((l) => l.split('\t').length === x.split('\n')[0].split('\t').length) && !/undefined|NaN/.test(x)),
      'portfolio.table.csv': downloads(/^Savings .*\.csv$/),
      'portfolio.image': downloads(/\.png$/, isPng),
      'portfolio.offer.take': { read: txs },
      'portfolio.offer.skip': { read: async () => (await (await fetch('/api/docs/portfolio?full=1')).json()).docs.map((d) => d.data.skip?.length ?? 0) },
    };
  };
  const middle = async (p, sel) => {
    // What was just undone is drawn anew: the element that is there once the page rests counts.
    await settled(p);
    return until(p, (q) => {
      const el = document.querySelector(q);
      el?.scrollIntoView({ block: 'nearest' });
      const r = el?.getBoundingClientRect();
      return r && { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, sel);
  };
  const right = (p, sel) => async () => {
    await p.waitForSelector(sel);
    await rightClick(p, await middle(p, sel));
  };

  await step('every entry of every menu', async () => {
    const seen = { clicked: [], disabled: [], failures: [] };
    // A second one, so that there is something to go to.
    await run(page, 'portfolio.duplicate');
    await until(page, async () => (await (await fetch('/api/docs/portfolio')).json()).docs.length === 2);
    const first = await page.locator('.pf-chips [data-portfolio]').first().getAttribute('data-portfolio');
    await run(page, 'portfolio.open', { portfolio: first });
    await tab(page, 'holdings');
    await settled(page);
    await clickEvery(t, page, 'the open portfolio', right(page, `.pf-chips [data-portfolio="${first}"]`), own('holdings'), seen);
    await clickEvery(t, page, 'the other one', right(page, `.pf-chips [data-portfolio]:not([data-portfolio="${first}"])`), { ...own('holdings'), 'portfolio.export': downloads(/^Savings copy/), 'portfolio.xlsx': downloads(/^Savings copy/) }, seen);
    await clickEvery(t, page, 'a holding', right(page, '.st-row[data-row="US:MSFT"]'), own('holdings'), seen);
    await tab(page, 'transactions');
    await clickEvery(t, page, 'a transaction', right(page, '.pf-grid .st-row:has(.pf-type.sell)'), own('transactions'), seen);
    await tab(page, 'performance');
    await clickEvery(t, page, 'the chart', right(page, '.pf-plot .st-plot'), own('performance'), seen);
    await clickEvery(t, page, 'a month', right(page, '.pf-years td[data-cell="total"]'), own('performance'), seen, ['portfolio.copyText']);
    await tab(page, 'breakdown');
    await clickEvery(t, page, 'a part', right(page, '.pf-part[data-slice="1"]'), own('breakdown'), seen);
    t.equal(seen.failures, [], 'entries of the menus');
    t.save('clicked.txt', `${seen.clicked.join('\n')}\n\ngreyed out:\n${seen.disabled.join('\n')}`);
  });

  await step('an offer has a menu: taken, or left out and brought back', async () => {
    const seen = { clicked: [], disabled: [], failures: [] };
    // One of the dividends that were taken over is removed: it is known, and offered again.
    const [p] = await page.evaluate(docs);
    const gone = p.txs.filter((x) => x.type === 'dividend').at(-1);
    const id = await page.locator('.pf-chips .on').getAttribute('data-portfolio');
    await run(page, 'portfolio.tx.remove', { portfolio: id, tx: (await page.evaluate(async (x) => (await (await fetch(`/api/docs/portfolio/${x}`)).json()).data.txs, id)).filter((x) => x.type === 'dividend' && x.date === gone.date && x.symbol === gone.symbol)[0].id });
    await page.waitForSelector('[data-notice="offers"]');
    const open = async () => {
      // After a step and its undo the open list is empty until the new report is there; or it closes.
      await page.waitForFunction(() => !document.querySelector('.pf-offers') || document.querySelector('.pf-offers li button:not([disabled])'));
      if ((await page.locator('.pf-offers li').count()) === 0) {
        await page.click('[data-notice="offers"] .btn');
        await page.waitForSelector('.pf-offers li button:not([disabled])');
      }
      await right(page, '.pf-offers li')();
    };
    const over = { after: async (p) => { await p.waitForFunction(() => document.querySelectorAll('.dialog').length === 2); await p.keyboard.press('Escape'); await p.waitForFunction(() => document.querySelectorAll('.dialog').length === 1); } };
    await clickEvery(t, page, 'an offer', open, { ...own('breakdown'), 'symbol.info': over }, seen);
    t.equal(seen.failures, [], 'entries of the menu');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.pf-offers', { state: 'detached' });
  });

  await step('exported, removed, imported: the same portfolio', async () => {
    t.ok(csv !== '', 'nothing was exported');
    const strip = (p) => ({ ...p, createdAt: 0, name: '', skip: undefined, txs: p.txs.map(({ id, seq, ...x }) => x).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) });
    const want = await page.evaluate(docs);
    await run(page, 'portfolio.import');
    await page.setInputFiles('.pf-import input[type="file"]', { name: 'savings.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await page.waitForSelector('.dialog [data-act="import"]:not([disabled])');
    await t.shot(page, 'import');
    await page.click('.dialog [data-act="import"]');
    await page.waitForSelector('.pf-import', { state: 'detached' });
    await until(page, async () => (await (await fetch('/api/docs/portfolio')).json()).docs.length === 3);
    const now = await page.evaluate(docs);
    const added = now.find((p) => !want.some((x) => x.name === p.name));
    const from = want.find((p) => p.name === 'Savings');
    t.equal(added.txs.length, csv.trim().split('\r\n').length - 1, 'lines of the file');
    const [a, b] = [strip(added), strip(from)];
    t.equal([a.currency, a.benchmark, a.cash, a.riskFree], [b.currency, b.benchmark, b.cash, b.riskFree], 'the settings');
    const texts = new Set(b.txs.map((x) => JSON.stringify(x)));
    t.ok(a.txs.filter((x) => !texts.has(JSON.stringify(x))).length <= 1, 'the transactions');
  });

  await step('a file of a broker: what cannot be read is named, line by line', async () => {
    await run(page, 'portfolio.import');
    const lines = ['Trade date;Action;Ticker;Shares;Price;Commission', '14.03.2025;Bought;AAPL;5;170,50;1,00', '31.02.2025;Bought;AAPL;5;170,50;1,00', '15.03.2025;Bought;NOSUCHONE;5;10;0', '17.03.2025;Sold;AAPL;two;180;0', '18.03.2025;Sold;AAPL;2;180,25;1,00'];
    await page.setInputFiles('.pf-import input[type="file"]', { name: 'broker.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n')) });
    await page.waitForSelector('.dialog [data-act="import"]:not([disabled])');
    t.equal(await page.locator('.pf-import-bad [data-line]').evaluateAll((l) => l.map((x) => x.dataset.line)), ['3', '4', '5'], 'lines that are refused');
    await t.shot(page, 'import-broker');
    t.ok((await page.locator('.dialog [data-act="import"]').textContent()).includes('2'), 'two are left');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.pf-import', { state: 'detached' });
  });

  await step('two tabs enter at once, one of them without a connection: nothing is lost', async () => {
    const other = await start();
    t.expected.push(/Failed to load resource|ERR_INTERNET_DISCONNECTED|WebSocket/);
    await show(other);
    await settled(other);
    const id = await other.locator('.pf-chips .on').getAttribute('data-portfolio');
    await run(page, 'portfolio.open', { portfolio: id });
    await settled(page);
    const before = await page.evaluate(async (x) => (await (await fetch(`/api/docs/portfolio/${x}`)).json()).data.txs.length, id);
    await other.context().setOffline(true);
    await run(other, 'portfolio.tx.add');
    await enter(other, { type: 'deposit', date: '2026-07-01', amount: '111' });
    await run(page, 'portfolio.tx.add');
    await enter(page, { type: 'deposit', date: '2026-07-02', amount: '222' });
    await other.waitForSelector('[data-notice="offline"]');
    await t.shot(other, 'offline');
    // Signing out now would lose it, so it asks; staying leaves everything as it is.
    await run(other, 'account.logout');
    await other.locator('.dialog', { hasText: 'has not reached the server' }).waitFor();
    await t.shot(other, 'sign-out');
    await other.keyboard.press('Escape');
    await other.waitForSelector('.dialog', { state: 'detached' });
    await until(page, async ([x, n]) => (await (await fetch(`/api/docs/portfolio/${x}`)).json()).data.txs.length === n, [id, before + 1]);
    await other.context().setOffline(false);
    await until(page, async ([x, n]) => { const l = (await (await fetch(`/api/docs/portfolio/${x}`)).json()).data.txs; return l.length === n && ['111', '222'].every((a) => l.some((y) => y.amount === a)); }, [id, before + 2], { timeout: 60_000 });
    await tab(page, 'transactions');
    await page.locator('.pf-grid .st-row', { hasText: '111' }).waitFor({ timeout: 30_000 });
    await other.context().close();
  });

  await step('trades on the chart: off at first, a menu on each', async () => {
    const seen = { clicked: [], disabled: [], failures: [] };
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:MSFT'));
    await run(page, 'markets.close');
    await ready(page);
    t.equal(await page.evaluate(() => window.__chartwick.store.get().prefs['portfolio.marks'] ?? false), false, 'marks are off');
    await run(page, 'portfolio.marks');
    await page.evaluate((x) => window.__chartwick.chart().goTo(x), Date.UTC(2026, 2, 16, 15) / 1000);
    await page.waitForFunction(() => window.__chartwick.chart().plugin('portfolio-marks')?.list().length > 0);
    await t.shot(page, 'marks');
    const at = async () => rightClick(page, await spot(page, 'portfolio.mark'));
    await clickEvery(t, page, 'a trade', at, { ...own('transactions'), 'portfolio.open': { after: async (p) => { await p.waitForSelector('.pf'); await run(p, 'markets.close'); await ready(p); } }, 'portfolio.tx.remove': { read: txs }, 'portfolio.marks': { read: () => window.__chartwick.store.get().prefs['portfolio.marks'], undo: false, after: async (p) => { await run(p, 'portfolio.marks'); await p.waitForFunction(() => window.__chartwick.chart().plugin('portfolio-marks')?.list().length > 0); } } }, seen);
    t.equal(seen.failures, [], 'entries of the menu');
    await run(page, 'portfolio.marks');
  });

  await step('an account of paper trading is taken over', async () => {
    await page.evaluate(async () => {
      const { accounts } = await (await fetch('/api/paper/accounts')).json();
      const r = await fetch(`/api/paper/accounts/${accounts[0].id}/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol: 'US:AAPL', side: 'buy', type: 'market', qty: 3 }) });
      if (!r.ok) throw new Error(await r.text());
    });
    const before = (await page.evaluate(docs)).length;
    await run(page, 'portfolio.fromPaper');
    await page.click('.dialog .btn.primary');
    await page.waitForSelector('.pf .pf-chips .on');
    await until(page, async (n) => (await (await fetch('/api/docs/portfolio')).json()).docs.length === n, before + 1);
    const p = (await page.evaluate(docs)).find((x) => x.txs.length === 2 && x.txs.some((y) => y.qty === '3'));
    t.equal(p.txs.map((x) => x.type).sort(), ['buy', 'deposit'], 'its transactions');
    await settled(page);
    await t.shot(page, 'from-paper');
  });

  await step('holdings in three currencies: each at the rate of its day, and one that has no rate', async () => {
    await run(page, 'portfolio.new');
    await page.fill(field('name'), 'Abroad');
    await page.click('.pf-settings .btn.primary');
    await page.locator('.pf-chips .on', { hasText: 'Abroad' }).waitFor();
    const bought = '2026-03-04';
    const kept = [
      { symbol: 'HKEX:00700', qty: '100', pair: 'FX:USDHKD', currency: 'HKD', first: true },
      { symbol: 'TSE:7203', qty: '200', pair: 'FX:USDJPY', currency: 'JPY', first: true },
      { symbol: 'BITSTAMP:BTCEUR', qty: '2', pair: 'FX:EURUSD', currency: 'EUR', first: false },
    ];
    /** The closes of a symbol by the calendar of its exchange, up to a day: worked out here, not taken from the report. */
    const closes = (symbol, on) => page.evaluate(async ([s, day]) => {
      const zone = { HKEX: 'Asia/Hong_Kong', TSE: 'Asia/Tokyo', KRX: 'Asia/Seoul', FX: 'Europe/London' }[s.split(':')[0]] ?? 'UTC';
      const name = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
      const r = await (await fetch(`/api/bars?symbol=${s}&tf=1D&limit=700`)).json();
      const i = r.t.findLastIndex((x) => name.format(x * 1000) <= day);
      return { on: name.format(r.t[i] * 1000), close: r.c[i] };
    }, [symbol, on]);
    await page.click('.pf-tabs [data-act="add"]');
    for (const [i, x] of kept.entries()) {
      x.paid = (await closes(x.symbol, bought)).close;
      x.last = (await closes(x.symbol, '2026-12-16')).close;
      const rate = async (day) => { const r = await closes(x.pair, day); return { on: r.on, rate: x.first ? 1 / r.close : r.close }; };
      [x.then, x.now] = [await rate(bought), await rate('2026-12-16')];
      await enter(page, { type: 'buy', symbol: x.symbol, date: bought, qty: x.qty, price: String(x.paid) }, { another: i < kept.length - 1 });
    }
    await settled(page);
    await tab(page, 'holdings');
    await page.waitForFunction(() => document.querySelectorAll('.pf-grid .st-row[data-row]').length === 3);
    await t.shot(page, 'currencies');
    let [value, cost] = [0, 0];
    const cell = async (symbol, column) => num(await page.locator(`.pf-grid .st-row[data-row="${symbol}"] [data-column="${column}"] span`).first().textContent());
    for (const x of kept) {
      x.value = Number(x.qty) * x.last * x.now.rate;
      x.cost = Number(x.qty) * x.paid * x.then.rate;
      [value, cost] = [value + x.value, cost + x.cost];
      t.ok(near(await cell(x.symbol, 'value'), x.value, 0.02), `${x.symbol}: ${await cell(x.symbol, 'value')} is not ${x.value}`);
      t.ok(near(await cell(x.symbol, 'total'), x.value - x.cost, 0.02), `gain of ${x.symbol}: ${await cell(x.symbol, 'total')} is not ${x.value - x.cost}`);
    }
    t.ok(near(await figure(page, 'value'), value, 0.03), `value ${await figure(page, 'value')} is not ${value}`);
    t.ok(near(await figure(page, 'gain'), value - cost, 0.03), `gain ${await figure(page, 'gain')} is not ${value - cost}`);

    await tab(page, 'breakdown');
    await page.click('.pf-picks [data-choice="currency"]');
    await page.waitForSelector('.pf-picks [data-choice="currency"][aria-pressed="true"]');
    await drawn(page);
    const parts = await page.locator('.pf-part').evaluateAll((l) => Object.fromEntries(l.map((x) => [x.querySelector('.pf-part-name').textContent, x.querySelector('b').textContent])));
    t.equal(Object.keys(parts).sort(), ['EUR', 'HKD', 'JPY'], 'the currencies');
    for (const x of kept) t.ok(near(num(parts[x.currency]), (100 * x.value) / value, 0.006), `${x.currency}: ${parts[x.currency]} is not ${(100 * x.value) / value}`);
    await t.shot(page, 'currencies-breakdown');

    await tab(page, 'performance');
    await settled(page);
    const notes = await page.locator('.pf-notes').innerText();
    for (const x of kept) t.ok(notes.includes(`1 ${x.currency} = ${Number(x.now.rate.toPrecision(6))} USD, from ${x.pair.slice(3)}, close of ${x.now.on}`), `the rate of ${x.currency} and its day: ${notes}`);
    await page.locator('.pf-notes').scrollIntoViewIfNeeded();
    await t.shot(page, 'currencies-rates');

    // Nobody has a pair for the won: it is said, and left out of the sums until a rate is entered.
    await tab(page, 'holdings');
    const won = await closes('KRX:005930', bought);
    const wonNow = await closes('KRX:005930', '2026-12-16');
    await page.click('.pf-tabs [data-act="add"]');
    await enter(page, { type: 'buy', symbol: 'KRX:005930', date: bought, qty: '10', price: String(won.close) });
    await settled(page);
    await page.waitForSelector('[data-notice="lacks"]');
    t.ok(near(await figure(page, 'value'), value, 0.03), 'what has no rate is in the sum');
    await t.shot(page, 'no-rate');
    await page.click('[data-notice="lacks"] .btn');
    const lacks = await page.locator('.pf-lacks').innerText();
    t.ok(lacks.includes(bought) && lacks.includes('No exchange rate is known'), lacks);
    await t.shot(page, 'no-rate-why');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.dialog', { state: 'detached' });
    const p = (await page.evaluate(docs)).find((x) => x.name === 'Abroad');
    const id = await page.locator('.pf-chips .on').getAttribute('data-portfolio');
    await run(page, 'portfolio.tx.edit', { portfolio: id, tx: p.txs.find((x) => x.symbol === 'KRX:005930').id });
    await page.waitForSelector('.pf-form');
    await page.fill(field('rate'), '0.0007');
    await page.click('.pf-dialog .dialog-foot .btn.primary');
    await page.waitForSelector('.pf-dialog', { state: 'detached' });
    await page.waitForSelector('[data-notice="lacks"]', { state: 'detached' });
    await settled(page);
    t.ok(near(await figure(page, 'value'), value + 10 * wonNow.close * 0.0007, 0.03), `with the rate that was entered: ${await figure(page, 'value')}`);
    await tab(page, 'performance');
    t.ok((await page.locator('.pf-notes').innerText()).includes('1 KRW = 0.0007 USD, as entered'), 'the rate that was entered');
    await tab(page, 'holdings');
  });

  await step('light, on the desktop', async () => {
    const light = await start({ theme: 'light' });
    await show(light);
    await light.locator('.pf-chips [data-portfolio]', { hasText: 'Savings' }).first().click();
    for (const id of ['transactions', 'breakdown', 'performance', 'holdings']) {
      await tab(light, id);
      await settled(light);
      await t.shot(light, `light-${id}`);
    }
    await light.context().close();
  });

  await step('phone in Chinese: as wide as the screen, menus by long press, nothing in English', async () => {
    const phone = await start({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await show(phone);
    await phone.locator('.pf-chips [data-portfolio]', { hasText: 'Savings' }).first().click();
    const press = (sel) => async () => longPress(phone, await middle(phone, sel));
    const left = [];
    // The row is drawn anew once the other portfolio is there.
    await settled(phone);
    const box = await phone.evaluate(() => {
      const el = document.querySelector('.pf-chips > :last-child');
      el.scrollIntoView({ block: 'nearest' });
      const { x, y, width } = el.getBoundingClientRect();
      return { x, y, width };
    });
    t.ok(box.x >= 0 && box.x + box.width <= 390, `the row of portfolios can be moved to its end: ${JSON.stringify(box)}`);
    await t.shot(phone, 'phone-chips-end');
    for (const [id, sel] of [['holdings', '.st-row[data-row="US:MSFT"]'], ['transactions', '.pf-grid .st-row'], ['breakdown', '.pf-part'], ['performance', '.pf-plot .st-plot']]) {
      await phone.locator(`.pf-tabs [data-choice="${id}"]`).click();
      await phone.waitForSelector(`.pf-tabs [data-choice="${id}"][aria-pressed="true"]`);
      await settled(phone);
      t.equal(await phone.evaluate(() => document.documentElement.scrollWidth), 390, `the width of ${id}`);
      await t.shot(phone, `phone-${id}`);
      for (const it of await readMenu(phone, press(sel))) if (!/[\u4e00-\u9fff]/.test(it.label) && !/^(Watchlist.*|Second list|[A-Z0-9:._ ()+-]+)$/.test(it.label)) left.push(`${id}: "${it.label}" [${it.id}]`);
      await press(sel)();
      await t.shot(phone, `phone-menu-${id}`);
      await closeMenus(phone);
    }
    t.equal(left, [], 'entries that are not in Chinese');
    await phone.locator('.pf-tabs [data-act="add"]').click();
    await phone.waitForSelector('.pf-form');
    t.equal(await phone.evaluate(() => document.documentElement.scrollWidth), 390, 'the width of the form');
    await t.shot(phone, 'phone-form');
    await phone.keyboard.press('Escape');
    const seen = { clicked: [], disabled: [], failures: [] };
    await phone.locator('.pf-tabs [data-choice="holdings"]').click();
    await clickEvery(t, phone, 'a holding by long press', press('.st-row[data-row="US:MSFT"]'), own('holdings'), seen, ['portfolio.tx.add', 'portfolio.holding.txs', 'portfolio.copyText', 'portfolio.table.copy']);
    t.equal(seen.failures, [], 'entries of the menu');
  });
}
