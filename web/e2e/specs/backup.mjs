import { readFileSync } from 'node:fs';
import { run } from '../chart.mjs';
import { PHONE, ready, startServer, until } from '../lib.mjs';
import { longPress, menuOpen, readMenu } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const part = (page, id) => page.locator('.backup-plan > div', { has: page.locator(`[data-part="${id}"]`) });
const counts = (page) => page.evaluate(() => Object.fromEntries(Array.from(document.querySelectorAll('.backup-plan [data-part]'), (box) => [box.dataset.part, Array.from(box.closest('.backup-part').querySelectorAll('[data-count]'), (c) => `${c.dataset.count} ${/\d+/.exec(c.textContent)[0]}`).join(', ')])));
const planned = (page) => page.waitForFunction(() => document.querySelector('.backup-plan [data-part]') && !/Comparing|Sending|正在/.test(document.querySelector('.backup-plan').parentElement.querySelector('.backup-status').textContent));
const get = (page, path) => page.evaluate(async (p) => (await fetch(p)).json(), path);
const doc = (page, path, data) => page.evaluate(async ([p, d]) => {
  const now = await fetch(`/api/docs/${p}`).then((r) => (r.ok ? r.json() : { rev: 0 }));
  const r = await fetch(`/api/docs/${p}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rev: now.rev, data: d }) });
  if (!r.ok) throw new Error(`${p}: ${r.status}`);
}, [path, data]);
/** Without what the page stores of its own accord a moment after it opens, and in one order. */
const still = (x) => JSON.parse(JSON.stringify(x, (k, v) => {
  if (['alertsSeen', 'barSpacing', 'layoutRecent'].includes(k)) return undefined;
  return v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v;
}));
/** What there is, without what every save changes. */
const all = (page) => page.evaluate(async () => { const x = await (await fetch('/api/backup?webhooks=1')).json(); delete x.madeAt; return x; });

/** Everything into a file, into another server, and back; one layout as a file. */
export default async function (t) {
  const page = await t.open();
  const save = async (p, click, name) => {
    const [file] = await Promise.all([p.waitForEvent('download'), click()]);
    await file.saveAs(`${t.out}/${name}`);
    return { name: file.suggestedFilename(), text: readFileSync(`${t.out}/${name}`, 'utf8') };
  };
  const choose = async (p, click, name) => {
    const [chooser] = await Promise.all([p.waitForEvent('filechooser'), click()]);
    await chooser.setFiles(`${t.out}/${name}`);
  };
  /** Presses "Restore" and waits for the page that comes after it. */
  const restore = async (p, text) => {
    await p.evaluate(() => (window.old = true));
    await p.click('.dialog-foot .btn:last-child');
    await p.waitForFunction(() => !window.old);
    await ready(p);
    await p.waitForSelector(`.toast:has-text("${text}")`);
  };

  await t.step('something of every kind', async () => {
    t.expected.push(/status of 404/); // the note that is not there yet
    await page.evaluate(() => { window.__chartwick.workspace.setSymbol('US:TEST'); window.__chartwick.workspace.setInterval('1h'); });
    await ready(page);
    await run(page, 'indicator.add', { id: 'lib:ema', name: 'EMA' });
    await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const at = (i) => ({ t: c.data.bars.at(-i).time, p: c.data.bars.at(-i).close });
      const m = c.plugin('drawings');
      m.add([{ ...m.blank('trendline', 'main'), points: [at(60), at(10)] }]);
      window.__chartwick.store.update((s) => { s.watchlists.push({ id: 'own', name: '<b>Own</b> list', sections: [{ name: '', symbols: [{ symbol: 'US:NVDA', display: 'NVDA' }] }] }); s.prefs['watch.flags'] = { red: ['US:AAPL'] }; });
    });
    await doc(page, 'note/n-1', { symbol: 'US:TEST', text: 'hello', at: 1 });
    await page.evaluate(async () => {
      const send = async (path, body) => { const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); if (!r.ok) throw new Error(`${path}: ${await r.text()}`); };
      await send('/api/scripts', { name: 'Mine', source: '//@version=6\nindicator("Mine", overlay=true)\nplot(close)\n' });
      await send('/api/alerts', { name: 'With a hook', symbol: 'US:TEST', tf: '1h', trigger: 'once', conditions: [{ left: { type: 'price' }, op: 'crossing', right: { type: 'value', value: 999 } }], notify: { popup: true, webhook: { url: 'https://93.184.216.34/hook?key=secret' } } });
    });
  });

  let file;
  await t.step('the dialog, opened from the account menu, saves a file', async () => {
    await page.click('[data-open="account"]');
    await page.click('[data-item="backup.open"]');
    await page.waitForSelector('.backup-kept .muted');
    await t.shot(page, 'dialog');
    file = await save(page, () => page.click('.backup-do .btn'), 'all.json');
    t.ok(/^chartwick-backup-\d{4}-\d\d-\d\d\.json$/.test(file.name), file.name);
    await page.waitForSelector(`.backup-status:has-text("${file.name}")`);
    const x = JSON.parse(file.text);
    t.equal([x.scripts.length, x.alerts.some((a) => a.name === 'With a hook' && a.webhookLeftOut), x.docs.some((d) => d.kind === 'drawings'), x.watchlists.flags], [1, true, true, { red: ['US:AAPL'] }], 'in the file');
    t.ok(!file.text.includes('secret'), 'the address of the webhook is in the file');
    await page.check('.check[data-part="webhooks"]');
    t.ok((await save(page, () => page.click('.backup-do .btn'), 'hooks.json')).text.includes('key=secret'), 'it is not there though asked for');
    for (const id of ['settings', 'watchlists', 'layouts', 'alerts', 'scripts', 'templates', 'notes', 'portfolios']) await page.uncheck(`.check[data-part="${id}"]`);
    t.ok(await page.locator('.backup-do .btn').isDisabled(), 'nothing chosen can be saved');
    await page.check('.check[data-part="notes"]');
    t.equal(Object.keys(JSON.parse((await save(page, () => page.click('.backup-do .btn'), 'notes.json')).text)), ['format', 'version', 'madeAt', 'parts', 'webhooks', 'docs'], 'only the notes');
  });

  await t.step('the same server has nothing to do', async () => {
    await choose(page, () => page.locator('.backup section').nth(1).locator('.btn').click(), 'all.json');
    await planned(page);
    t.ok(Object.values(await counts(page)).every((c) => /^(same \d+)?$/.test(c)), `counts: ${JSON.stringify(await counts(page))}`);
    t.ok(await page.locator('.dialog-foot .btn:last-child').isDisabled(), 'nothing to restore');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.dialog', { state: 'detached' });
  });

  await t.step('files that are none', async () => {
    t.expected.push(/status of 400/);
    t.save('other.json', '{"a":1}');
    t.save('newer.json', '{"format":"chartwick-backup","version":9}');
    for (const [name, text] of [['other.json', 'not a backup file'], ['newer.json', 'newer version']]) {
      await choose(page, () => run(page, 'layout.import'), name);
      await page.waitForSelector(`.backup-status.error:has-text("${text}")`);
      t.ok(await page.locator('.dialog-foot .btn:last-child').isDisabled(), name);
      await page.keyboard.press('Escape');
    }
  });

  const other = await startServer(['-tick', '0']);
  try {
    const far = await (await import('../lib.mjs')).openPage({ ...t, server: other, pages: t.pages });
    const before = await all(far);
    await t.step('another server: what it would do, then done', async () => {
      await run(far, 'backup.open');
      await choose(far, () => far.locator('.backup section').nth(1).locator('.btn').click(), 'all.json');
      await planned(far);
      const c = await counts(far);
      t.ok(c.scripts === 'add 1' && c.notes === 'add 1' && /add 2/.test(c.watchlists) && /replace 1/.test(c.layouts), `counts: ${JSON.stringify(c)}`);
      await part(far, 'watchlists').locator('summary').click();
      t.ok((await part(far, 'watchlists').innerText()).includes('<b>Own</b> list'), 'the list is named as it is');
      t.ok((await far.locator('.backup-plan').innerText()).includes('its address was left out of the file: 1'), 'the webhook is spoken of');
      await t.shot(far, 'plan');
      t.equal(still(await all(far)), still(before), 'looking changed nothing');
      // Without the notes: only what is ticked comes.
      await far.uncheck('.backup-plan [data-part="notes"]');
      await planned(far);
      await restore(far, 'restored');
      t.equal(await far.evaluate(() => [window.__chartwick.chart().symbol, window.__chartwick.chart().tf, window.__chartwick.chart().plugin('indicators').list().map((i) => i.id)]), ['US:TEST', '1h', ['lib:ema']], 'the chart');
      await far.waitForFunction(() => window.__chartwick.chart().plugin('drawings').list().length === 1);
      t.equal([(await get(far, '/api/docs/note')).docs.length, (await get(far, '/api/scripts')).scripts?.length ?? 1], [0, 1], 'notes and scripts');
      await t.shot(far, 'restored');
    });

    await t.step('another tab follows by itself', async () => {
      const tab = await far.context().newPage();
      await tab.goto(other.url);
      await ready(tab);
      await choose(far, () => run(far, 'layout.import'), 'notes.json');
      await planned(far);
      await restore(far, 'restored');
      await until(tab, async () => (await (await fetch('/api/docs/note')).json()).docs.length === 1);
      t.equal(await tab.evaluate(() => window.__chartwick.chart().symbol), 'US:TEST', 'the other tab goes on');
      await tab.close();
    });

    await t.step('back to what was before, from the file kept on the server', async () => {
      await run(far, 'backup.open');
      await far.waitForSelector('.backup-row');
      t.equal(await far.locator('.backup-row').count(), 2, 'files kept');
      const open = async () => { await far.locator('.backup-row').last().click({ button: 'right', position: { x: 40, y: 12 } }); await far.waitForSelector('.menu-pop'); };
      t.equal((await readMenu(far, open)).map((x) => x.id), ['backup.restore', 'backup.download', 'backup.delete'], 'menu of a file');
      await open();
      const got = await save(far, () => far.click('.menu-pop [data-item="backup.download"]'), 'kept.json');
      t.ok(JSON.parse(got.text).webhooks === true, 'the kept file has everything');
      await open();
      await far.click('.menu-pop [data-item="backup.restore"]');
      await planned(far);
      t.ok(await far.isChecked('[data-exact]'), 'what came after it goes');
      t.ok(/remove 1/.test((await counts(far)).scripts), JSON.stringify(await counts(far)));
      await t.shot(far, 'back');
      await restore(far, 'restored');
      // The page stores what it shows: only its own marks of time may differ.
      const now = await all(far);
      const plain = (x) => [x.watchlists, x.scripts, x.alerts, x.docs.filter((d) => d.kind !== 'layout').map((d) => d.id), x.docs.filter((d) => d.kind === 'layout').map((d) => [d.id, d.data.charts.map((c) => [c.symbol, c.tf, c.indicators.length])])];
      t.equal(still(plain(now)), still(plain(before)), 'as before');
      await run(far, 'backup.open');
      await far.locator('.backup-row').first().locator('[data-act="backup.delete"]').click();
      await far.click('.dialog .btn.danger');
      await far.waitForFunction(() => document.querySelectorAll('.backup-row').length === 2);
      await far.keyboard.press('Escape');
    });
    await far.context().close();
  } finally {
    await other.stop();
  }

  await t.step('one layout: beside the one it was, or over it', async () => {
    const name = await page.evaluate(() => window.__chartwick.workspace.name);
    const got = await save(page, () => run(page, 'layout.export'), 'layout.json');
    t.ok(got.name.includes(name), got.name);
    t.equal(JSON.parse(got.text).docs.map((d) => d.kind), ['layout', 'drawings'], 'in the file');
    await page.click('.layout-btn');
    await choose(page, () => page.click('.layout-list [data-item="layout.import"]'), 'layout.json');
    await page.waitForSelector('.backup-where:not([hidden])');
    await planned(page);
    t.equal(await counts(page), { layouts: 'add 2' }, 'beside');
    await t.shot(page, 'layout');
    await page.check('[value="over"]');
    await planned(page);
    t.ok(!/add 2/.test((await counts(page)).layouts), 'over');
    await page.check('[value="beside"]');
    await planned(page);
    await page.fill('.backup-where .field', 'Brought');
    await page.locator('.backup-where .field').blur();
    await planned(page);
    await restore(page, 'Brought');
    t.equal(await page.evaluate(() => [window.__chartwick.workspace.name, window.__chartwick.workspace.list().length]), ['Brought', 2], 'open now');
    await page.waitForFunction(() => window.__chartwick.chart().plugin('drawings').list().length === 1);
  });

  await t.step('on a phone, in Chinese', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN' });
    await run(phone, 'backup.open');
    await phone.waitForSelector('.backup-row');
    await t.shot(phone, 'phone');
    const wide = await phone.evaluate(() => { const d = document.querySelector('.dialog'); return [d.scrollWidth - d.clientWidth, d.getBoundingClientRect().right - innerWidth]; });
    t.ok(wide.every((x) => x <= 0), `too wide: ${wide}`);
    const box = await phone.locator('.backup-row').first().boundingBox();
    await phone.locator('.backup-row').first().scrollIntoViewIfNeeded();
    const at = (await phone.locator('.backup-row').first().boundingBox()) ?? box;
    await longPress(phone, { x: at.x + 40, y: at.y + at.height / 2 });
    t.ok(await menuOpen(phone), 'long press');
    await phone.click('.menu-sheet [data-item="backup.restore"]');
    await planned(phone);
    await t.shot(phone, 'phone-plan');
    t.ok((await phone.locator('.backup-dialog').last().innerText()).includes('同时删除文件里没有的内容'), 'Chinese');
  });
}
