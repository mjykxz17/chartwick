import { run, start } from '../chart.mjs';
import { openPine } from '../checks-panels.mjs';
import { leave, PHONE, ready } from '../lib.mjs';

export const serverArgs = ['-tick', '0'];

const LABEL = '.shell .legend-late';
/** Midnight of 28 December 2026 in New York */
const SINCE = Date.UTC(2026, 11, 28, 5);
const SAYS = {
  en: ['highs too low, lows too high', 'before 2026-12-28: highs too low, lows too high'],
  'zh-CN': ['盘中最高偏低、最低偏高', '2026-12-28 前：盘中最高偏低、最低偏高'],
};
const SCRIPT = `//@version=6
indicator("Range", overlay = true)
plot(close)
plot(close - ta.atr(10))
`;

/** Bars within a day that are made of one price a minute have too small a range: the chart and a script say so. */
export default async function (t) {
  const feed = (symbol, more, source = 'Naver') =>
    fetch(`${t.server.url}/__fixture/feed`, { method: 'POST', body: JSON.stringify({ symbol, source, delay: 0, missing: '', ...more }) }).then((r) => t.ok(r.ok, `feed: ${r.status}`));
  /** Waits until `n` charts say `text`, all of it in sight. */
  const says = async (page, text, n = 1) => {
    await page.waitForFunction(([s, want, k]) => [...document.querySelectorAll(s)].filter((e) => e.checkVisibility() && e.textContent === want).length === k, [LABEL, text, n]);
    const cut = await page.evaluate((s) => [...document.querySelectorAll(s)].filter((e) => e.checkVisibility()).filter((e) => {
      const r = e.getBoundingClientRect();
      const cell = e.closest('.shell').getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return r.left < cell.left || r.right > cell.right + 0.5 || e.scrollWidth > e.clientWidth + 1 || !(top === e || e.contains(top));
    }).length, LABEL);
    t.equal(cut, 0, `labels cut off or covered: ${text}`);
    // The label can take a line of its own: the trade buttons make room for it.
    const covered = () => page.evaluate(() => [...document.querySelectorAll('.shell')].flatMap((cell) => {
      const box = cell.querySelector('.paper-quick-box');
      if (!box?.checkVisibility()) return [];
      const b = box.getBoundingClientRect();
      const rows = [...cell.querySelectorAll('.legend-rows')].map((e) => e.getBoundingClientRect()).filter((r) => r.height > 0 && r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top + 0.5);
      return rows.map((r) => ({ legend: [r.top, r.bottom], buttons: [b.top, b.bottom] }));
    }));
    let over = [];
    for (let i = 0; i < 30 && (over = await covered()).length; i++) await page.waitForTimeout(100);
    t.equal(over, [], `trade buttons on the legend: ${text}`);
  };
  const silent = (page) => page.locator(LABEL).first().waitFor({ state: 'hidden' });

  await feed('TVC:SPX', { onePrice: true });
  const page = await t.open();

  await t.step('on every interval within the day, custom ones too, and on none of a day and more', async () => {
    for (const tf of ['1m', '5m', '7m', '1h', '4h']) {
      await start(page, 'TVC:SPX', tf);
      await says(page, SAYS.en[0]);
      await t.shot(page, `spx-${tf}`);
    }
    for (const tf of ['1W', '1D']) {
      await start(page, 'TVC:SPX', tf);
      await silent(page);
    }
    await t.shot(page, 'spx-1D');
  });

  await t.step('from which day on they are right, in a replay too', async () => {
    await feed('TVC:SPX', { onePrice: true, rangesFrom: SINCE });
    await start(page, 'TVC:SPX', '5m');
    await says(page, SAYS.en[1]);
    await page.locator(LABEL).first().hover();
    await page.waitForTimeout(700);
    await t.shot(page, 'since');
    await page.evaluate(() => ((c) => window.__chartwick.commands.run('replay.fromHere', { chart: c, time: c.data.bars.at(-31).time }))(window.__chartwick.chart()));
    await page.waitForFunction(() => !!window.__chartwick.chart().replay);
    await says(page, SAYS.en[1]);
    await t.shot(page, 'replay');
    await run(page, 'replay.exit');
    await page.waitForFunction(() => !window.__chartwick.chart().replay);
  });

  await t.step('four charts side by side', async () => {
    await run(page, 'layout.grid', { id: '4' });
    await page.waitForFunction(() => window.__chartwick.workspace.all().length === 4 && window.__chartwick.workspace.all().every((c) => c.data.length > 0));
    for (const [i, tf] of ['1m', '5m', '1h', '1D'].entries()) {
      await page.evaluate(([k, x]) => { window.__chartwick.workspace.setActive(k); window.__chartwick.workspace.setSymbol('TVC:SPX'); window.__chartwick.workspace.setInterval(x); }, [i, tf]);
    }
    await page.waitForFunction(() => window.__chartwick.workspace.all().every((c) => c.symbol === 'TVC:SPX' && c.data.length > 0));
    await ready(page);
    await says(page, SAYS.en[1], 3);
    await t.shot(page, 'four');
    await run(page, 'layout.grid', { id: '1' });
  });

  await t.step('a script that reads the range is told, with its line', async () => {
    await start(page, 'TVC:SPX', '5m');
    await openPine(page);
    await page.evaluate(async (s) => { const e = window.__chartwick.pine(); e.reset(s, 'Range'); await e.run(); }, SCRIPT);
    await page.click('.pine-problems');
    const row = page.locator('.pine-row.warning');
    await row.first().waitFor();
    t.equal(await row.count(), 1, 'warnings');
    t.ok(/SPX: highs and lows within the day.*4:/s.test(await row.first().textContent()), await row.first().textContent());
    await t.shot(page, 'script');
  });

  await t.step('the warning of a run stays when the check of the same text is answered after it', async () => {
    const check = '**/api/pine/compile';
    await page.route(check, async (r) => { await new Promise((ok) => setTimeout(ok, 1500)); await r.continue(); });
    const answered = page.waitForResponse((r) => r.url().endsWith('/api/pine/compile') && r.request().postData().includes('atr(11)'));
    await page.evaluate(async (s) => { const e = window.__chartwick.pine(); e.reset(s, 'Range'); await e.run(); }, SCRIPT.replace('atr(10)', 'atr(11)'));
    const row = page.locator('.pine-row.warning');
    await row.first().waitFor();
    await answered;
    await page.waitForTimeout(300);
    t.equal(await row.count(), 1, 'warnings after the check');
    await page.unroute(check);
  });

  await t.step('the price of a future is no trade', async () => {
    await feed('CME:NQ', { smoothed: true }, 'Sina');
    await start(page, 'CME:NQ', '5m');
    await says(page, 'smoothed price');
    await start(page, 'CME:NQ', '1D');
    await silent(page);
  });
  await leave(page);

  for (const theme of ['dark', 'light']) { // the light one is kept for the pages after it
    for (const lang of ['en', 'zh-CN']) {
      await t.step(`${lang}, ${theme}, on a phone and on a screen`, async () => {
        for (const [name, view] of [['phone', { viewport: PHONE, touch: true }], ['screen', {}]]) {
          const p = await t.open({ ...view, lang, theme });
          await feed('TVC:SPX', { onePrice: true });
          await start(p, 'TVC:SPX', '5m');
          await says(p, SAYS[lang][0]);
          t.equal(await p.evaluate(() => document.documentElement.dataset.theme ?? 'dark'), theme, 'theme');
          await t.shot(p, `${name}-${lang}-${theme}`);
          await feed('TVC:SPX', { onePrice: true, rangesFrom: SINCE });
          await start(p, 'TVC:SPX', '1m');
          await says(p, SAYS[lang][1]);
          t.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'wider than the page');
          if (name === 'phone') await t.shot(p, `${name}-since-${lang}-${theme}`);
          await leave(p);
        }
      });
    }
  }
}
