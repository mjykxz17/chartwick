import { run } from '../chart.mjs';
import { PHONE } from '../lib.mjs';
import { longPress, menuOpen, readMenu } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const rows = (page) => page.locator('.session-row');
const have = (page, n) => page.waitForFunction((want) => document.querySelectorAll('.session-row').length === want, n);

/** The devices that are signed in, and signing one of them out. */
export default async function (t) {
  // Three devices begin at once, and each may store what it was opened with.
  t.expected.push(/status of 409/);
  const page = await t.open();
  const second = await t.open();
  const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });

  await t.step('the list from the account menu', async () => {
    await page.click('[data-open="account"]');
    await page.click('[data-item="account.sessions"]');
    await have(page, 3);
    const first = await rows(page).first().innerText();
    t.ok(/^Chrome \d+ on Linux\s*This device/.test(first) && first.includes('127.0.0.1'), first);
    t.equal(await page.locator('.session-tag:not(.this)').count(), 2, 'open on the other two');
    await t.shot(page, 'list');
    const answer = await page.evaluate(async () => (await fetch('/api/sessions')).text());
    const cookies = await page.context().cookies();
    t.ok(cookies.length > 0 && cookies.every((c) => !answer.includes(c.value)), 'no cookie in the answer');
    t.equal(Object.keys(JSON.parse(answer).sessions[0]).sort(), ['address', 'agent', 'createdAt', 'current', 'expiresAt', 'id', 'lastUsedAt', 'online'], 'nothing else is told');
  });

  await t.step('menus: this one signs out the ordinary way, another one is ended', async () => {
    const menu = (n) => async () => { await rows(page).nth(n).click({ button: 'right', position: { x: 60, y: 12 } }); await page.waitForSelector('.context-menu'); };
    t.equal((await readMenu(page, menu(0))).map((x) => x.id), ['account.logout'], 'of this one');
    t.equal((await readMenu(page, menu(1))).map((x) => x.id), ['account.session.end'], 'of another one');
  });

  await t.step('one is signed out, its page asks for the password at once; the others stay', async () => {
    const id = await second.evaluate(async () => (await (await fetch('/api/sessions')).json()).sessions[0].id);
    t.expected.push(/status of 401/);
    const row = page.locator(`[data-session="${id}"]`);
    await row.click({ button: 'right', position: { x: 60, y: 12 } });
    await page.click('.context-menu [data-item="account.session.end"]');
    await t.shot(page, 'ask');
    await page.locator('.dialog .btn.danger[data-autofocus]').click();
    await have(page, 2);
    await page.waitForSelector('.toast:has-text("is signed out")');
    await second.waitForSelector('input[type="password"]');
    t.equal(await second.evaluate(async () => (await fetch('/api/state')).status), 401, 'its cookie is worth nothing');
    t.equal(await phone.evaluate(async () => (await fetch('/api/state')).status), 200, 'the phone stays');
  });

  await t.step('from a phone, in Chinese', async () => {
    await run(phone, 'account.sessions');
    await have(phone, 2);
    await t.shot(phone, 'phone');
    const box = await phone.locator('.sessions-dialog').boundingBox();
    t.ok(box.x >= 0 && box.x + box.width <= PHONE.width, 'wider than the screen');
    const at = await rows(phone).nth(1).boundingBox();
    await longPress(phone, { x: at.x + 80, y: at.y + 20 });
    t.ok(await menuOpen(phone), 'long press');
    await phone.click('.menu-sheet [data-item="account.session.end"]');
    await phone.locator('.dialog .btn.danger[data-autofocus]').click();
    await have(phone, 1);
    await page.waitForSelector('input[type="password"]');
    t.ok((await phone.locator('.sessions').innerText()).includes('没有其他设备登录'), 'alone now');
  });
}
