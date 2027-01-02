/** The report card of the alerts: groups, details and deletion, with a log of made-up firings on the fixture's own prices. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DESKTOP, leave, PHONE, startServer } from '../lib.mjs';
import { run } from './drawing.mjs';

export const serverArgs = ['-tick', '0'];

const DAY = 86_400;

export default async function alertsReport(t) {
  // What the alerts are, and the days that the firings are put on.
  const first = await t.open({ viewport: DESKTOP });
  const send = (page, method, path, body) =>
    page.evaluate(([m, p, b]) => fetch(p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }).then((r) => r.json()), [method, path, body]);
  await send(first, 'POST', '/api/alerts/bulk', { action: 'delete', filter: {} });
  const level = (value) => ({ trigger: 'every', conditions: [{ left: { type: 'price' }, op: 'crossing', right: { type: 'value', value } }] });
  const [big, plain, few] = [
    await send(first, 'POST', '/api/alerts', { symbol: 'US:AAPL', name: 'Before big weeks', ...level(1) }),
    await send(first, 'POST', '/api/alerts', { symbol: 'US:AAPL', name: 'Every other week', ...level(2) }),
    await send(first, 'POST', '/api/alerts', { symbol: 'US:AAPL', name: 'Four times', ...level(3) }),
  ];
  const got = await send(first, 'GET', '/api/bars?symbol=US:AAPL&tf=1D&adj=splits&limit=800');
  const bars = got.t.map((at, i) => ({ at, close: got.c[i] }));
  t.ok(bars.length > 600, `only ${bars.length} days`);
  const move = (i, n = 5) => Math.abs(bars[i + n].close / bars[i].close - 1);
  /** Of each stretch of 30 days the one before the largest move in a week */
  const chosen = [];
  for (let i = bars.length - 400; i + 36 < bars.length; i += 30) chosen.push(Array.from({ length: 24 }, (_, k) => i + k).reduce((a, b) => (move(b) > move(a) ? b : a)));
  const entries = [];
  const fire = (alert, name, i, since) =>
    entries.push({ id: `ev-${alert}-${i}`, alertId: alert, name, type: 'price', symbol: 'US:AAPL', message: name, price: bars[i].close, level: 1, firedAt: Math.floor(bars[i].at / DAY) * DAY + 20 * 3600, since, kind: 'price', condition: 'crossing' });
  for (const i of chosen) fire(big.id, big.name, i, big.updatedAt);
  for (let i = bars.length - 320; i < bars.length - 30; i += 10) fire(plain.id, plain.name, i, plain.updatedAt);
  for (const k of [200, 150, 100, 1]) fire(few.id, few.name, bars.length - k, few.updatedAt);
  for (const k of [210, 160]) fire(few.id, few.name, bars.length - k);
  for (const k of [190, 170]) fire('al-gone', 'No more there', bars.length - k);
  entries.sort((a, b) => b.firedAt - a.firedAt);
  await leave(first);

  // The server reads its log only when it starts.
  const old = t.server;
  await old.stop(true);
  const file = join(old.data, 'alerts_log.json');
  writeFileSync(file, JSON.stringify({ version: 2, entries }));
  t.server = await startServer(serverArgs, {}, old.data);
  try {
    await look(t, { send, big, plain, few, chosen });
  } finally {
    await t.close();
    t.pages = [];
    await t.server.stop();
    t.server = old;
  }
}

async function look(t, { send, big, plain, few, chosen }) {
  const page = await t.open({ viewport: DESKTOP });
  const openTab = async (p) => {
    await run(p, 'panel.alerts');
    await p.click('.alert-tabs [data-tab="report"]');
    await p.waitForSelector('[data-report]');
  };
  const groups = (p = page) =>
    p.evaluate(() => Object.fromEntries([...document.querySelectorAll('.alert-report-group')].map((g) => [g.dataset.group, [...g.querySelectorAll('.alert-report-name')].map((x) => x.textContent)])));
  /** Nothing is wider than what it is in */
  const fits = (p, sel) => p.evaluate((s) => [...document.querySelectorAll(s)].every((x) => x.scrollWidth <= x.clientWidth + 1), sel);

  await t.step('the alerts by what came after them', async () => {
    await openTab(page);
    t.equal(await groups(), { stands_out: [big.name], no_different: [plain.name], too_early: [few.name], changed: [few.name], deleted: ['No more there'] }, 'a week');
    const text = await page.textContent(`[data-report="${few.id}/${few.updatedAt}"]`);
    t.ok(/Needs 10 separate results, has 3 · 1 not over yet/.test(text), text);
    t.ok(await fits(page, '.alert-scroll'), 'the list is cut off');
    await t.shot(page, 'list');
    await page.click('.alert-report-spans [data-span="month"]');
    t.equal(await page.getAttribute('.alert-report-spans [data-span="month"]', 'aria-pressed'), 'true', 'a month is chosen');
    await page.click('.alert-report-spans [data-span="week"]');
    await page.fill('.alert-search', 'every');
    await page.waitForFunction(() => document.querySelectorAll('[data-report]').length === 1);
    await page.fill('.alert-search', 'nothing like it');
    await page.waitForSelector('.alert-scroll .empty');
    await page.fill('.alert-search', '');
  });

  await t.step('details: each firing as a dot and in the table', async () => {
    const report = await send(page, 'GET', `/api/alerts/report/${big.id}?since=${big.updatedAt}`);
    const card = report.rows[0].spans.week;
    await page.click(`[data-report="${big.id}/${big.updatedAt}"]`);
    await page.waitForSelector('.alert-report-dot');
    t.equal(await page.locator('[data-lane="week"] .alert-report-dot').count(), card.scored, 'dots of a week');
    t.equal(await page.textContent('[data-tile="verdict"] strong'), 'Stands out', 'the verdict');
    t.equal(await page.textContent('[data-tile="up"] strong'), `${card.up} of ${card.scored}`, 'how many were up');
    t.equal(await page.locator('[data-fired]').count(), chosen.length, 'rows of the table');
    const inside = await page.evaluate(() => [...document.querySelectorAll('.alert-report-field')].every((f) => {
      const a = f.getBoundingClientRect();
      return [...f.querySelectorAll('.alert-report-dot, .alert-report-band')].every((d) => {
        const b = d.getBoundingClientRect();
        return b.left >= a.left - 7 && b.right <= a.right + 7 && b.top >= a.top - 1 && b.bottom <= a.bottom + 1;
      });
    }));
    t.ok(inside, 'a dot lies outside of its lane');
    await t.shot(page, 'details');
    await page.click('.alert-report-dialog [data-span="day"]');
    await page.waitForFunction(() => /a day later/.test(document.querySelector('[data-tile="up"]')?.textContent ?? ''));
    await page.click('.alert-report-dialog [data-span="week"]');
    await page.locator('[data-fired]').last().locator('td').last().click();
    await page.waitForSelector('.alert-report-dialog', { state: 'detached' });
    await page.waitForFunction(() => window.__chartwick.chart().symbol === 'US:AAPL');
  });

  await t.step('light', async () => {
    await page.evaluate(() => window.__chartwick.commands.run('app.theme'));
    await page.click(`[data-report="${plain.id}/${plain.updatedAt}"]`);
    await page.waitForSelector('.alert-report-dot');
    t.equal(await page.locator('[data-fired]').count(), 20, 'the newest 20');
    await page.click('.alert-report-body .btn');
    await page.waitForFunction(() => document.querySelectorAll('[data-fired]').length === 29);
    await page.evaluate(() => document.querySelector('.alert-report-body').scrollTo(0, 0));
    await t.shot(page, 'details-light');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.alert-report-dialog', { state: 'detached' });
    await page.evaluate(() => window.__chartwick.commands.run('app.theme'));
  });

  await t.step('on a phone, in Chinese', async () => {
    const p = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN' });
    await run(p, 'app.lang.zh');
    await openTab(p);
    t.ok(await fits(p, '.alert-scroll'), 'the list is cut off');
    await t.shot(p, 'phone-list');
    await p.tap(`[data-report="${big.id}/${big.updatedAt}"]`);
    await p.waitForSelector('.alert-report-dot');
    t.ok(await fits(p, '.alert-report-body'), 'the details are wider than the screen');
    await t.shot(p, 'phone-details');
    await p.evaluate(() => document.querySelector('.alert-report-body').scrollTo(0, 620));
    await t.shot(p, 'phone-table');
    await run(p, 'app.lang.en');
    await leave(p);
    // The language is that of every page, so the other one has put its panels up again.
    await page.waitForFunction(() => document.querySelector('.alert-tabs [data-tab="report"]')?.textContent === 'Report card');
    await page.click('.alert-tabs [data-tab="report"]');
    await page.waitForSelector('[data-group="deleted"]');
  });

  await t.step('what is deleted from the log is gone here too', async () => {
    await page.evaluate((id) => fetch(`/api/alerts/log?alertId=${id}`, { method: 'DELETE' }), 'al-gone');
    await page.waitForFunction(() => !document.querySelector('[data-group="deleted"]') && document.querySelector('[data-group="stands_out"]'));
    await page.evaluate(() => fetch('/api/alerts/log', { method: 'DELETE' }));
    await page.waitForFunction(() => document.querySelectorAll('[data-report]').length === 0 && document.querySelector('.alert-scroll .empty'));
    t.ok(/No alert has fired/.test(await page.textContent('.alert-scroll .empty')), 'says that there is nothing');
    await t.shot(page, 'empty');
  });
}
