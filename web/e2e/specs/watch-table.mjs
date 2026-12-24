import { readFileSync } from 'node:fs';
import { checks, plain, run, serverHelpers } from '../checks-panels.mjs';
import { PHONE, ready, until } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, copies, dialog, drawn, longPress } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const TABS = ['price', 'financials', 'performance', 'risk', 'technical', 'earnings', 'dividends'];
const wide = () => window.__chartwick.store.get().prefs['watch.wide'] ?? null;
const setWide = (page, v) => page.evaluate((x) => window.__chartwick.store.update((s) => { if (x) s.prefs['watch.wide'] = x; else delete s.prefs['watch.wide']; }), v);
const pageOpen = () => document.querySelector('.wt') !== null;
const opensChart = (read, more = {}) =>
  plain(read, {
    after: async (page, _item, _before, t) => {
      t.ok(!(await page.evaluate(pageOpen)), 'the page is closed');
      await more.after?.(page);
      await page.evaluate(() => window.__chartwick.workspace.setSymbol('TVC:SPX'));
      await run(page, 'markets.list');
      await page.waitForSelector('.wt-row');
    },
  });

const tableChecks = {
  ...checks,
  'markets.chart': opensChart(() => window.__chartwick.workspace.places().map((c) => c.symbol)),
  'markets.newCell': opensChart(() => window.__chartwick.workspace.count, { after: (page) => run(page, 'layout.single') }),
  'markets.compare': opensChart(() => window.__chartwick.chart().plugin('compare').list().map((c) => c.symbol), { after: (page) => run(page, 'compare.removeAll') }),
  'alert.create': dialog('.alert-dialog'),
  'details.enlarge': dialog('.dt-dialog'),
  'symbol.info': dialog(''),
  'symbol.copy': copies((text) => /^[A-Z]+:[A-Z.-]+$/.test(text)),
  'note.edit': dialog(''),
  'details.copy': copies((text) => text.length > 0 && text !== '—'),
  'watchTable.tab': {
    after: async (page, item, _before, t) => {
      await drawn(page);
      t.equal(await page.locator('.wt [data-tab][aria-selected="true"]').textContent(), item.label, 'the tab');
      await setWide(page, { tab: 'price' });
      await page.waitForSelector('[data-table="price"] .wt-row');
    },
  },
  'watchTable.dollars': plain(wide, { after: async (page) => { await setWide(page, { tab: 'price' }); await drawn(page); } }),
  'watchTable.sort': plain(wide, { after: async (page) => { await setWide(page, { tab: 'price' }); await drawn(page); } }),
  'watchTable.copy': copies((text) => text.split('\n').length > 30 && text.split('\n').every((l) => l.split('\t').length === text.split('\n')[0].split('\t').length)),
  'watchTable.export': {
    click: async (page, open, item, t) => {
      const [file] = await Promise.all([page.waitForEvent('download'), clickItem(page, open, item)]);
      t.ok(/^Watchlist-price-\d{4}-\d\d-\d\d\.csv$/.test(file.suggestedFilename()), file.suggestedFilename());
      await file.saveAs(`${t.out}/table.csv`);
      const lines = readFileSync(`${t.out}/table.csv`, 'utf8').trim().split('\r\n');
      t.ok(lines.length > 30 && !/undefined|NaN/.test(lines.join()), `${lines.length} lines`);
    },
  },
};

/** The watchlist as a page of tables, with its news and what it is made of. */
export default async function (t) {
  const start = async (options) => {
    const page = await t.open(options);
    await page.context().route('https://example.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<title>x</title>' }));
    return page;
  };
  /** Nothing is on its way any more. */
  const settled = (page) => until(page, () => /^\d+ (symbols|个品种)$/.test(document.querySelector('.mk-count')?.textContent ?? ''), null, { timeout: 60_000 });
  const tab = async (page, id) => {
    await page.click(`.wt [data-tab="${id}"]`);
    // The number is that of the tab before until the page has drawn this one.
    await drawn(page);
    if (TABS.includes(id)) await page.waitForSelector(`[data-table="${id}"] .wt-row`);
    await settled(page);
    await drawn(page);
  };
  const api = (page, path) => page.evaluate(async (p) => (await fetch(p)).json(), path);
  const cells = (page, symbol) => page.locator(`.wt-row[data-symbol="${symbol}"] .wt-cell`).evaluateAll((l) => Object.fromEntries(l.filter((e) => e.dataset.col).map((e) => [e.dataset.col, e.textContent])));
  const column = (page, col) => page.locator(`.wt-row .wt-cell[data-col="${col}"]`).allTextContents();
  const sum = (page, id, col) => page.locator(`.wt-foot [data-sum="${id}"] [data-col="${col}"]`).textContent();

  const page = await start();
  await serverHelpers(page);
  await page.evaluate(() => window.__chartwick.store.update((s) => {
    const { symbols } = s.watchlists.find((w) => w.id === s.activeWatchlist).sections.find((x) => x.symbols.some((y) => y.symbol === 'US:AAPL'));
    symbols.splice(symbols.findIndex((y) => y.symbol === 'US:AAPL') + 1, 0, { symbol: 'US:TSM', display: 'TSM' });
  }));
  await t.step('opened from the menu of the list, all rows with their sections', async () => {
    await page.locator('.wl-cols').click({ button: 'right' });
    await page.click('.menu-item[data-item="markets.list"]');
    await page.waitForSelector('[data-table="price"] .wt-row');
    await settled(page);
    await drawn(page);
    const n = await page.evaluate(() => { const s = window.__chartwick.store.get(); return s.watchlists.find((w) => w.id === s.activeWatchlist).sections.reduce((a, x) => a + x.symbols.length, 0); });
    t.equal(await page.locator('.mk-count').textContent(), `${n} symbols`, 'the number');
    t.ok((await page.locator('.wt-section').count()) >= 2, 'sections');
    await t.shot(page, 'price');
  });

  await t.step('every table: figures as the server has them, and their sums', async () => {
    const stats = await api(page, '/api/stats?symbol=US:AAPL');
    const facts = await api(page, '/api/markets/facts?symbol=US:AAPL');
    const rating = await api(page, '/api/stats/rating?symbol=US:AAPL&tf=1D');
    const reports = (await api(page, '/api/company/financials?symbol=US:AAPL')).data;
    const last = parseFloat((await cells(page, 'US:AAPL')).last.replace(/,/g, ''));
    t.ok(Math.abs(parseFloat((await cells(page, 'US:AAPL')).cap) * 1e12 / facts.cap - 1) < 0.01, 'market value');
    await tab(page, 'performance');
    const week = stats.spans.find((s) => s.id === '1W').base;
    t.equal((await cells(page, 'US:AAPL'))['span.1W'].replace('+', ''), `${(100 * (last / week - 1)).toFixed(2)}%`, 'a week');
    await t.shot(page, 'performance');
    // Of the whole list: what the rows not in the page have is in it too, so not less than of those seen.
    const seen = (await column(page, 'span.1M')).map(parseFloat).filter((v) => !Number.isNaN(v));
    t.ok(parseFloat(await sum(page, 'min', 'span.1M')) <= Math.min(...seen) && parseFloat(await sum(page, 'max', 'span.1M')) >= Math.max(...seen), 'the lowest and the highest');
    await tab(page, 'risk');
    t.equal((await cells(page, 'US:AAPL')).beta1, stats.beta.find((b) => b.years === 1).value.toFixed(2), 'beta');
    t.equal((await cells(page, 'US:AAPL'))['swing.day'], `${(100 * stats.volatility.day).toFixed(2)}%`, 'volatility');
    await t.shot(page, 'risk');
    await tab(page, 'technical');
    t.equal((await cells(page, 'US:AAPL')).rsi, rating.votes.oscillators.find((v) => v.id === 'rsi').value.toFixed(2), 'RSI');
    await t.shot(page, 'technical');
    await tab(page, 'financials');
    const year = reports.quarters.slice(-4).reduce((s, q) => s + q.revenue, 0);
    t.ok(Math.abs(parseFloat((await cells(page, 'US:AAPL')).revenue) * 1e9 / year - 1) < 0.01 || Math.abs(parseFloat((await cells(page, 'US:AAPL')).revenue) * 1e12 / year - 1) < 0.01, `revenue ${(await cells(page, 'US:AAPL')).revenue} of ${year}`);
    t.ok((await cells(page, 'US:TSM')).revenue.endsWith('TWD'), 'the currency of the reports');
    t.ok((await page.locator('.wt-row[data-symbol="US:TSM"] [data-col="revenue"]').getAttribute('class')).includes('muted'), 'old reports look like new ones');
    t.equal(await sum(page, 'mean', 'revenue'), '—', 'a mean over two currencies');
    t.equal((await cells(page, 'US:SPY')).revenue, '—', 'the revenue of a fund');
    await t.shot(page, 'financials');
    await tab(page, 'earnings');
    t.ok(/^\d{4}-\d\d-\d\d$/.test((await cells(page, 'US:AAPL')).reported), 'the last report');
    await t.shot(page, 'earnings');
    await tab(page, 'dividends');
    t.ok(/^\d{4}-\d\d-\d\d$/.test((await cells(page, 'US:AAPL')).exDate) && (await cells(page, 'US:AAPL')).amount === '0.2500', JSON.stringify(await cells(page, 'US:AAPL')));
    await t.shot(page, 'dividends');
  });

  await t.step('in order by a column, one way, the other, and back', async () => {
    await tab(page, 'performance');
    const head = page.locator('.wt-head [data-col="span.1Y"] button');
    const order = () => page.locator('.wt-row').evaluateAll((l) => l.map((e) => e.dataset.symbol));
    const first = await order();
    const numbers = async () => (await column(page, 'span.1Y')).map(parseFloat).filter((v) => !Number.isNaN(v));
    await head.click();
    await drawn(page);
    let v = await numbers();
    t.ok(v.length > 8 && v.every((x, i) => i === 0 || x <= v[i - 1]), `not falling: ${v}`);
    t.equal(await page.locator('.wt-section').count(), 0, 'sections among sorted rows');
    await head.click();
    await drawn(page);
    v = await numbers();
    t.ok(v.every((x, i) => i === 0 || x >= v[i - 1]), `not rising: ${v}`);
    await head.click();
    await drawn(page);
    t.equal(await order(), first, 'the order of the list');
  });

  await t.step('the chosen row leads the panels; keys and a double click', async () => {
    await page.locator('.wt-row[data-symbol="US:TSM"] .wt-first').click();
    await until(page, () => window.__chartwick.chart().symbol === 'US:TSM');
    await page.locator('.wt-scroll').focus();
    await page.keyboard.press('ArrowDown');
    await until(page, () => window.__chartwick.chart().symbol !== 'US:TSM');
    t.ok(await page.evaluate(pageOpen), 'the page stays');
    await page.locator('.wt-row[data-symbol="US:AAPL"] .wt-first').dblclick();
    await page.waitForSelector('.wt', { state: 'detached' });
    await until(page, () => window.__chartwick.chart().symbol === 'US:AAPL');
    await run(page, 'markets.open');
    await page.waitForSelector('[data-table="performance"] .wt-row');
  });

  await t.step('in dollars: what has a rate is changed, and can be summed up', async () => {
    await page.evaluate(() => window.__chartwick.store.update((s) => {
      s.watchlists.push({ id: 'world', name: 'World', sections: [{ name: '', symbols: ['US:AAPL', 'HKEX:00700', 'TSE:7203', 'KRX:005930'].map((symbol) => ({ symbol })) }] });
      s.activeWatchlist = 'world';
    }));
    await tab(page, 'price');
    await until(page, () => { const l = Array.from(document.querySelectorAll('.wt-row [data-col="last"]'), (e) => e.textContent); return l.length === 4 && ['HKD', 'JPY', 'KRW'].every((x, i) => l[i + 1].endsWith(x)); });
    const before = await column(page, 'last');
    t.ok(before[1].endsWith('HKD') && before[2].endsWith('JPY') && before[3].endsWith('KRW'), before.join(' | '));
    t.equal(await sum(page, 'mean', 'last'), '—', 'a mean over four currencies');
    await t.shot(page, 'world');
    await page.click('.wt [data-act="dollars"]');
    await until(page, () => !document.querySelectorAll('.wt-row [data-col="last"]')[1].textContent.includes('HKD'));
    const after = await column(page, 'last');
    const rate = await page.evaluate(async () => { const r = await (await fetch('/api/stats?symbol=FX:USDHKD')).json(); return r.day.close; });
    const [hkd, usd] = [before[1], after[1]].map((x) => parseFloat(x.replace(/,/g, '')));
    t.ok(Math.abs(hkd / rate / usd - 1) < 0.02, `${hkd} HKD at ${rate} are ${usd}`);
    t.ok(after[3].endsWith('KRW'), 'no source has this rate');
    t.ok(/^[\d,.]+$/.test(await sum(page, 'mean', 'last')), 'a mean of dollars');
    t.ok(/^\d+\.\d\d$/.test(after[1]), `the decimals of dollars: ${after[1]}`);
    t.ok((await page.locator('.wt-source').textContent()).includes('No rate for KRW'), 'what is left out is named');
    await t.shot(page, 'dollars');
    await page.click('.wt [data-act="dollars"]');
    await page.evaluate(() => window.__chartwick.store.update((s) => { s.activeWatchlist = s.watchlists[0].id; s.watchlists = s.watchlists.filter((w) => w.id !== 'world'); }));
    await settled(page);
  });

  await t.step('news of all symbols in one list, and what the list is made of', async () => {
    await tab(page, 'news');
    const rows = page.locator('.wt-news-row');
    t.equal(await rows.count(), 12, 'the same headline of many symbols is there once');
    t.ok(/\+\d\d$/.test(await rows.first().locator('.wt-news-of').textContent()), 'how many symbols more');
    t.ok((await rows.first().textContent()).includes('<i>with a tag</i>'), 'plain text');
    t.ok((await page.locator('.wt-table .wt-source').textContent()).includes('news of'), 'of how many');
    await t.shot(page, 'news');
    const seen = { clicked: [], disabled: [], failures: [] };
    await rows.nth(1).click({ button: 'right' });
    t.ok((await page.locator('.menu-item[data-item="details.openLink"]').count()) === 1, 'the menu of a headline');
    await closeMenus(page);
    const [popup] = await Promise.all([page.waitForEvent('popup'), rows.nth(1).locator('a').click()]);
    await popup.close();
    await tab(page, 'share');
    await page.waitForSelector('[data-pie="sector"] .wt-slice');
    const counts = (id) => page.locator(`[data-pie="${id}"] .wt-part > b`).allTextContents().then((l) => l.map(Number).reduce((a, b) => a + b, 0));
    const n = Number((await page.locator('.mk-count').textContent()).split(' ')[0]);
    t.equal(await counts('kind'), n, 'every symbol has a type');
    t.ok((await counts('sector')) > 20 && (await counts('sector')) < n, 'stocks have a sector');
    // The first slice begins at the top; the middle of its box can be in the hole of the ring.
    const onSlice = async () => {
      const b = await page.locator('[data-pie="sector"] .wt-ring').boundingBox();
      return { x: b.x + b.width / 2 + 6, y: b.y + b.height * (18 / 160) };
    };
    const at = await onSlice();
    await page.mouse.move(at.x, at.y);
    t.ok((await page.locator('[data-pie="sector"] .wt-count').textContent()).endsWith('%'), 'its share');
    await t.shot(page, 'share');
    await clickEvery(t, page, 'a slice', async () => { const q = await onSlice(); await page.mouse.click(q.x, q.y, { button: 'right' }); await page.waitForSelector('.menu-pop'); }, { ...tableChecks, 'watchTable.tab': { after: async (p, item, _before, x) => {
      await drawn(p);
      x.equal(await p.locator('.wt [data-tab][aria-selected="true"]').textContent(), item.label, 'the tab');
      await tab(p, 'share');
      await p.waitForSelector('[data-pie="sector"] .wt-slice');
    } } }, seen);
    t.equal(seen.failures, [], 'failures');
    await tab(page, 'price');
  });

  await t.step('an empty list, and one of two hundred: only the rows near the visible ones are in the page', async () => {
    const more = (await api(page, '/api/markets/stocks?sort=cap&dir=desc&offset=0&limit=100')).rows.concat((await api(page, '/api/markets/stocks?sort=cap&dir=desc&offset=100&limit=100')).rows).map((r) => ({ symbol: r.symbol }));
    t.equal(more.length, 200, 'stocks of the server');
    const use = (symbols) => page.evaluate((l) => window.__chartwick.store.update((s) => {
      s.watchlists = [...s.watchlists.filter((w) => w.id !== 'other'), { id: 'other', name: 'Other', sections: [{ name: '', symbols: l }] }];
      s.activeWatchlist = 'other';
    }), symbols);
    await use([]);
    await drawn(page);
    t.ok(await page.locator('.wt .empty').isVisible(), 'an empty list says nothing');
    for (const id of ['performance', 'news', 'share', 'price']) { await page.click(`.wt [data-tab="${id}"]`); await drawn(page); t.ok(await page.locator('.wt .empty').first().isVisible(), `${id}: nothing said`); }
    await t.shot(page, 'empty');
    await use(more);
    await page.waitForSelector('.wt-row');
    await settled(page);
    t.ok((await page.locator('.wt-row').count()) < 60, `${await page.locator('.wt-row').count()} rows in the page`);
    t.ok((await page.locator('.wt-source').textContent()).includes('150'), 'how many are read ahead');
    await page.locator('.wt-scroll').focus();
    await page.keyboard.press('End');
    await page.waitForSelector(`.wt-row[data-symbol="${more[199].symbol}"]`);
    await until(page, (x) => !['…', '—'].includes(document.querySelector(`.wt-row[data-symbol="${x}"] [data-col="last"]`)?.textContent ?? '…'), more[199].symbol);
    t.ok(await page.locator('.wt-row.current .wt-first').evaluate((e) => getComputedStyle(e).boxShadow !== 'none'), 'the mark of the row');
    await t.shot(page, 'long');
    await page.evaluate(() => window.__chartwick.store.update((s) => { s.activeWatchlist = s.watchlists[0].id; s.watchlists = s.watchlists.filter((w) => w.id !== 'other'); }));
    await settled(page);
    // A list that is read already is shown as far down as the one before.
    await page.locator('.wt-scroll').evaluate((e) => (e.scrollTop = 0));
    await page.waitForSelector('.wt-row[data-symbol="US:MSFT"]');
  });

  await t.step('every entry of the menus', async () => {
    const seen = { clicked: [], disabled: [], failures: [] };
    const on = (sel) => async () => {
      await page.locator(sel).first().click({ button: 'right' });
      await page.waitForSelector('.menu-pop');
    };
    await on('.wt-row[data-symbol="US:MSFT"] [data-col="last"]')();
    await t.shot(page, 'row-menu');
    await closeMenus(page);
    await clickEvery(t, page, 'a row', on('.wt-row[data-symbol="US:MSFT"] [data-col="last"]'), tableChecks, seen);
    await clickEvery(t, page, 'a column', on('.wt-head [data-col="pct"]'), tableChecks, seen);
    t.equal(seen.failures, [], 'failures');
    t.equal(seen.disabled, [], 'greyed out');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.wt', { state: 'detached' });
    await page.close();
  });

  await t.step('light and Chinese', async () => {
    const p = await start({ lang: 'zh-CN', theme: 'light' });
    await run(p, 'markets.list');
    await p.waitForSelector('.wt-row');
    for (const id of ['price', 'financials', 'technical', 'share', 'news']) {
      await tab(p, id);
      t.ok(!/wt\.|det\.|mkt\./.test(await p.locator('.wt').textContent()), `${id}: a text is missing`);
      await t.shot(p, `zh-${id}`);
    }
    await p.close();
  });

  await t.step('a phone: the rows go sideways, the page does not; a long press; a tap opens the chart', async () => {
    const p = await start({ viewport: PHONE, touch: true });
    await setWide(p, { tab: 'price' });
    await run(p, 'markets.list');
    await p.waitForSelector('.wt-row');
    await settled(p);
    t.ok((await p.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.wt .dt-chip')).paddingLeft))) > 4, 'the tabs have their style without the panel');
    t.equal(await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 0, 'the page goes sideways');
    await t.shot(p, 'phone');
    await p.evaluate(() => { document.querySelector('.wt-scroll').scrollLeft = 200; });
    await drawn(p);
    const [head, cell] = await p.evaluate(() => ['.wt-head [data-col="pct"]', '.wt-row [data-col="pct"]'].map((s) => document.querySelector(s).getBoundingClientRect().left));
    t.ok(Math.abs(head - cell) < 1.5, `the heads are ${head - cell} px away from their columns`);
    await t.shot(p, 'phone-sideways');
    const b = await p.locator('.wt-row').nth(3).boundingBox();
    await longPress(p, { x: 60, y: b.y + 20 }); // the row itself begins outside of the screen
    t.ok((await p.locator('.menu-sheet [data-item="markets.chart"]').count()) === 1, 'the menu of a row');
    const [w, height] = await p.locator('.menu-sheet .menu-swatch').first().evaluate((e) => [e.offsetWidth, e.offsetHeight]);
    t.equal(w, height, 'the colours are round');
    await t.shot(p, 'phone-menu');
    await closeMenus(p);
    for (const id of ['news', 'share']) { await p.locator(`.wt [data-tab="${id}"]`).scrollIntoViewIfNeeded(); await tab(p, id); await t.shot(p, `phone-${id}`); }
    await p.locator('.wt [data-tab="price"]').scrollIntoViewIfNeeded();
    await tab(p, 'price');
    await p.locator('.wt-row').nth(3).tap();
    await p.waitForSelector('.wt', { state: 'detached' });
    await ready(p);
    await p.close();
  });
}
