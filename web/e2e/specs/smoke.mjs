import { DESKTOP, PASSWORD, PHONE, ready, TABLET } from '../lib.mjs';

/** Setup, sign-in, and a look at every screen size in both themes. */
export default async function (t) {
  // Every page stays open and stores what it was opened with: of two at once the second is refused, and does it again.
  t.expected.push(/status of 409/);
  await t.step('first start: code and password', async () => {
    const page = await t.open({ signedIn: false });
    const fields = page.locator('.auth-form input');
    await fields.nth(0).fill(t.server.code());
    await fields.nth(1).fill(PASSWORD);
    await fields.nth(2).fill('something else 1');
    await page.click('.auth-btn');
    await page.waitForSelector('.form-error:not([hidden])');
    await t.shot(page, 'setup');
    await fields.nth(2).fill(PASSWORD);
    await page.click('.auth-btn');
    await ready(page);
    await page.waitForSelector('.wl-row');
  });
  for (const [name, viewport] of Object.entries({ desktop: DESKTOP, tablet: TABLET, phone: PHONE })) {
    for (const theme of ['dark', 'light']) {
      await t.step(`${name} ${theme}`, async () => {
        const page = await t.open({ viewport, touch: name !== 'desktop' });
        await page.evaluate((want) => {
          if (document.documentElement.dataset.theme !== want) window.__chartwick.commands.run('app.theme');
        }, theme);
        await page.waitForSelector(`:root[data-theme="${theme}"]`);
        await page.waitForTimeout(700);
        await t.shot(page, `${name}-${theme}`);
      });
    }
  }
}
