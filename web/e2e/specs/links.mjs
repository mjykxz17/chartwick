import { run, start } from '../chart.mjs';
import { ready, until } from '../lib.mjs';

export const serverArgs = ['-tick', '0'];

/** Addresses: a kept picture, and one chart in a tab of its own. */
export default async function (t) {
  const page = await t.open();
  await start(page, 'US:TEST', '1h');
  await run(page, 'indicator.add', { id: 'lib:ema', name: 'EMA' });
  await page.mouse.move(700, 300);
  // Another tab opens what is stored.
  await until(page, async () => { const c = (await (await fetch('/api/docs/layout?full=1')).json()).docs[0]?.data.charts[0]; return c?.tf === '1h' && c.indicators.length === 1; });
  const pictures = () => page.evaluate(async () => ((await (await fetch('/api/docs/misc')).json()).docs ?? []).filter((d) => d.id.startsWith('shot-')).length);

  await t.step('the address of a picture', async () => {
    await page.evaluate(() => navigator.clipboard.writeText('nothing'));
    await page.keyboard.press('Alt+s');
    await page.waitForSelector('.toast');
    const link = await page.evaluate(() => navigator.clipboard.readText());
    t.ok(link.includes('#picture='), `copied: ${link}`);
    await t.shot(page, 'copied');
    t.equal(await pictures(), 1, 'pictures on the server');
    const other = await page.context().newPage();
    await other.goto(link);
    await other.waitForFunction(() => document.querySelector('.picture-dialog img')?.naturalWidth > 600);
    t.equal(new URL(other.url()).hash, '', 'the address afterwards');
    await t.shot(other, 'picture');
    const [file] = await Promise.all([other.waitForEvent('download'), other.click('.picture-dialog .btn.primary')]);
    t.ok(/^US-TEST-1h-.*\.(png|webp|jpeg)$/.test(file.suggestedFilename()), file.suggestedFilename());
    await other.click('.picture-dialog .btn:not(.primary)');
    await other.click('.dialog .btn.danger');
    await until(other, async () => !((await (await fetch('/api/docs/misc')).json()).docs ?? []).some((d) => d.id.startsWith('shot-')));
    await other.close();
    // Without the picture its address says so.
    t.expected.push(/404/);
    await page.evaluate((h) => { location.hash = h; }, new URL(link).hash);
    await page.waitForSelector('.toast.error');
  });

  await t.step('one chart in a tab of its own changes no layout', async () => {
    const stored = () => page.evaluate(async () => (await (await fetch('/api/docs/layout?full=1')).json()).docs.map((d) => [d.id, d.rev]));
    await page.waitForTimeout(1300);
    const was = await stored();
    const [tab] = await Promise.all([page.context().waitForEvent('page'), run(page, 'symbol.openTab', { symbol: 'US:AAPL' })]);
    await ready(tab);
    const now = () => tab.evaluate(() => { const c = window.__chartwick.chart(); return [c.symbol, c.tf, c.plugin('indicators').list().map((i) => i.id).join(), window.__chartwick.workspace.loose]; });
    t.equal(await now(), ['US:AAPL', '1h', 'lib:ema', true], 'the chart of the link, with the look of the layout');
    await t.shot(tab, 'own-tab');
    await run(tab, 'chart.type.line');
    await tab.evaluate(() => window.__chartwick.workspace.setInterval('4h'));
    await ready(tab);
    await tab.waitForTimeout(1300);
    t.equal(await stored(), was, 'the layouts on the server');
    await tab.reload();
    await ready(tab);
    t.equal((await now())[0], 'US:AAPL', 'after a reload');
    await tab.keyboard.press('Control+s');
    t.equal(await tab.inputValue('.dialog input'), 'AAPL', 'the name proposed');
    await tab.keyboard.press('Enter');
    await tab.waitForFunction(() => !window.__chartwick.workspace.loose && window.__chartwick.workspace.name === 'AAPL');
    t.equal(new URL(tab.url()).hash, '', 'the address once it is a layout');
    await tab.waitForTimeout(500);
    t.equal((await stored()).length, was.length + 1, 'layouts on the server');
    await tab.close();
  });
}
