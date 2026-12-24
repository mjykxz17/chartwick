import { run } from '../chart.mjs';
import { serverHelpers } from '../checks-panels.mjs';
import { PHONE, ready, until } from '../lib.mjs';
import { longPress, menuOpen, readMenu } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const BELL = '[data-open="notices"]';
const titles = (page) => page.locator('.notice strong').allInnerTexts();
const count = (page, n) => page.waitForFunction(([sel, want]) => (document.querySelector(sel).dataset.count ?? '') === want, [BELL, n]);
/** An error a user could meet: a file that is too big for a list. */
const mistake = async (page, t) => {
  t.save('no-list.txt', 'x'.repeat(300_000));
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), run(page, 'watchlist.import')]);
  await chooser.setFiles(`${t.out}/no-list.txt`);
};

/** The bell: alerts that fired and messages of this tab, in one list. */
export default async function (t) {
  const page = await t.open();
  await serverHelpers(page);
  await page.evaluate(() => { window.__chartwick.workspace.setSymbol('US:TEST'); window.__chartwick.workspace.setInterval('1h'); });
  await ready(page);
  const goOff = () => page.evaluate(async () => {
    const c = window.__chartwick.chart();
    const level = c.data.bars.at(-1).close;
    await window.makeAlert(level, c.symbol);
    for (const by of [0.999, 1.001]) {
      await fetch('/__fixture/price', { method: 'POST', body: JSON.stringify({ symbol: c.symbol, price: level * by }) });
      await new Promise((r) => setTimeout(r, 400));
    }
  });
  const open = async () => { await page.click(BELL); await page.waitForSelector('.notices'); };
  const close = async () => { await page.keyboard.press('Escape'); await page.waitForSelector('.notices', { state: 'detached' }); };

  await t.step('empty at first', async () => {
    await count(page, '');
    await open();
    t.ok((await page.locator('.notices .empty').innerText()).includes('Nothing yet'), 'a word when there is nothing');
    await close();
  });

  await t.step('an error and an alert are counted at the bell', async () => {
    await mistake(page, t);
    await count(page, '1');
    await mistake(page, t);
    await page.waitForTimeout(200);
    await count(page, '1');
    await goOff();
    await count(page, '2');
    t.ok(/\(2 new\)/.test(await page.getAttribute(BELL, 'aria-label')), 'said to a screen reader');
    await open();
    const all = await titles(page);
    // Those of the fixture's market have its time, which is some days ago.
    t.equal([all.length, all[0]], [2, 'This file is too big for a list of symbols (256 KB at most). (×2)'], `rows, ${all}`);
    t.equal(await page.locator('.notice.unread').count(), 2, 'both marked');
    await count(page, '');
    await t.shot(page, 'list');
    await page.click('[data-shows="messages"]');
    t.equal((await titles(page)).length, 1, 'messages alone');
    await page.click('[data-shows="alerts"]');
    t.equal((await titles(page)).length, 1, 'alerts alone');
    await page.click('[data-shows="all"]');
    await close();
    await count(page, '');
    t.ok(!/^\(\d/.test(await page.title()), 'the title counts nothing any more');
  });

  await t.step('a click on an alert goes to its chart', async () => {
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:AAPL'));
    await ready(page);
    await open();
    t.equal(await page.locator('.notice.unread').count(), 0, 'nothing new');
    await page.click('.notice[data-alert]');
    await page.waitForFunction(() => window.__chartwick.chart().symbol === 'US:TEST');
    await page.waitForSelector('.notices', { state: 'detached' });
  });

  await t.step('menus of both kinds', async () => {
    const menu = (sel) => async () => { if ((await page.locator('.notices').count()) === 0) await open(); await page.click(sel, { button: 'right' }); await page.waitForSelector('.context-menu'); };
    t.ok((await readMenu(page, menu('.notice[data-alert]'))).some((x) => x.id === 'alert.log.copy'), 'that of the alert log');
    const mine = menu('.notice[data-notice]');
    t.equal((await readMenu(page, mine)).map((x) => x.id), ['notices.copy', 'notices.remove', 'notices.clear'], 'of a message');
    await mine();
    await t.shot(page, 'menu');
    await page.click('.context-menu [data-item="notices.copy"]');
    await until(page, async () => (await navigator.clipboard.readText()) === 'This file is too big for a list of symbols (256 KB at most).');
    await mine();
    await page.click('.context-menu [data-item="notices.remove"]');
    await page.waitForFunction(() => document.querySelectorAll('.notice[data-notice]').length === 0);
    await mistake(page, t);
    await mine();
    await page.click('.context-menu [data-item="notices.clear"]');
    await page.waitForFunction(() => document.querySelectorAll('.notice[data-notice]').length === 0);
    await page.keyboard.press('Escape');
  });

  await t.step('messages outlast a reload, not a sign-out', async () => {
    await mistake(page, t);
    // The file is read first.
    await count(page, '1');
    await page.reload();
    await ready(page);
    await count(page, '1');
    t.expected.push(/status of 401/); // what the page was just asking for
    await run(page, 'account.logout');
    await page.waitForSelector('input[type="password"]');
    t.equal(await page.evaluate(() => sessionStorage.getItem('chartwick.notices')), '[]', 'after signing out');
  });

  await t.step('on a phone, in Chinese and light', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await mistake(phone, t);
    await phone.waitForSelector('.toast.error');
    await phone.click('[data-command="app.menu"]');
    await phone.click('.menu-sheet [data-item="notices.open"]');
    await phone.waitForSelector('.notices');
    await t.shot(phone, 'phone');
    const box = await phone.locator('.popover:has(.notices)').boundingBox();
    t.ok(box.x >= 0 && box.x + box.width <= PHONE.width, `beyond the edge: ${JSON.stringify(box)}`);
    const at = await phone.locator('.notice[data-notice]').first().boundingBox();
    await longPress(phone, { x: at.x + 60, y: at.y + at.height / 2 });
    t.ok(await menuOpen(phone), 'long press');
    t.ok((await phone.locator('.menu-sheet').innerText()).includes('删除这条消息'), 'Chinese');
  });
}
