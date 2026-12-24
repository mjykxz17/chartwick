import { DESKTOP, PHONE, ready } from '../lib.mjs';
import { closeMenus, drawn, longPress, menuOpen, readMenu, rightClick } from '../menus.mjs';
import { account, menuAt, menuItem, run, spot } from '../trade.mjs';

export const serverArgs = ['-tick', '0'];

/** Asks until it is so. */
const until = async (test, what) => {
  for (const end = Date.now() + 15_000; !(await test()); await new Promise((r) => setTimeout(r, 60))) if (Date.now() > end) throw new Error(`not within 15 s: ${what}`);
};
const LABEL = '.currency-label';
const show = async (page, symbol, tf = '1h') => {
  await page.evaluate(([s, i]) => { window.__chartwick.workspace.setSymbol(s); window.__chartwick.workspace.setInterval(i); }, [symbol, tf]);
  await page.waitForFunction((s) => window.__chartwick.chart().symbol === s && window.__chartwick.chart().info?.symbol === s, symbol);
  await ready(page);
  await drawn(page);
};
const closes = (page, symbol, tf) => page.evaluate(async ([s, i]) => { const x = await (await fetch(`/api/bars?symbol=${encodeURIComponent(s)}&tf=${i}&limit=2000`)).json(); return x.t.map((time, k) => [time, x.c[k]]); }, [symbol, tf]);

/** The chart in another currency, and goods by another unit. */
export default async function (t) {
  const page = await t.open({ viewport: DESKTOP });
  const label = async () => { await page.mouse.move(500, 300); return page.locator(LABEL).innerText(); };
  const pick = async (command, name) => {
    await page.mouse.move(500, 300);
    await page.click(LABEL);
    await page.locator(`.menu-pop [data-item="${command}"]`, { hasText: name instanceof RegExp ? name : new RegExp(`^\\s*${name}\\b`) }).click();
  };
  const at = (symbol) => page.waitForFunction((s) => { const c = window.__chartwick?.chart(); return c?.symbol === s && c.info?.symbol === s && c.data.length > 0; }, symbol);

  await t.step('a share in yen: every bar is the share times the pair', async () => {
    await show(page, 'US:AAPL');
    t.equal(await label(), 'USD', 'as traded');
    await page.click(LABEL);
    await t.shot(page, 'menu');
    t.ok(/USD · US Dollar.*as traded/s.test(await page.locator('.menu-pop').innerText()), 'its own currency is named');
    await page.keyboard.press('Escape');
    await pick('chart.currency', 'JPY');
    await at('US:AAPL*FX:USDJPY');
    await ready(page);
    t.equal(await label(), 'JPY', 'the label');
    const [a, fx, got] = [await closes(page, 'US:AAPL', '1h'), await closes(page, 'FX:USDJPY', '1h'), await page.evaluate(() => window.__chartwick.chart().data.bars.slice(-40).map((b) => [b.time, b.close]))];
    // The share's hours begin at the half: with each goes the pair's bar that was open then.
    const wrong = got.filter(([time, close]) => {
      const share = a.find((x) => x[0] === time);
      const pair = fx.findLast((x) => x[0] <= time);
      return !share || !pair || Math.abs(close / (share[1] * pair[1]) - 1) > 1e-6;
    });
    t.equal([got.length, wrong.slice(0, 2)], [40, []], 'the numbers');
    t.equal(await page.locator('.legend-symbol-name').first().innerText(), 'AAPL · JPY', 'the legend');
    t.equal(await page.locator('.symbol-text').innerText(), 'AAPL · JPY', 'the top bar');
    await t.shot(page, 'yen');
  });

  await t.step('an order goes to the share itself, in dollars, and stands at the rate of now', async () => {
    const price = await page.evaluate(() => window.__chartwick.chart().data.bars.at(-1).close * 0.995);
    const wanted = price / 0.995 / (await closes(page, 'US:AAPL', '1h')).at(-1)[1];
    const entry = menuItem(page, 'paper.at', 'Buy');
    // The rate of now comes after the bars; without it nothing is offered.
    for (const end = Date.now() + 10_000; ; await page.waitForTimeout(100)) {
      await menuAt(page, await spot(page, { back: 30, price }));
      if ((await entry.count()) > 0 || Date.now() > end) break;
      await closeMenus(page);
    }
    t.ok(/USD$/.test((await entry.innerText()).trim().split('\n')[0]), `the entry says dollars: ${await entry.innerText()}`);
    await entry.click();
    await page.locator('.dialog .btn.primary').last().click();
    const order = async () => (await account(page)).orders[0];
    await until(order, 'the order');
    const o = await order();
    t.equal([o.symbol, o.type], ['US:AAPL', 'limit'], 'what is ordered');
    t.ok(Math.abs((o.limit * wanted) / price - 1) < 0.002, `${price} yen are ${o.limit} dollars`);
    const label = page.locator('.paper-line .paper-line-text').first();
    await label.waitFor();
    t.ok((await label.innerText()).includes(`${o.limit.toFixed(2)} USD`), await label.innerText());
    const off = () => page.evaluate((usd) => {
      const c = window.__chartwick.chart();
      const r = document.querySelector('.paper-line').getBoundingClientRect();
      const share = c.mainSeries().coordinateToPrice(r.top + r.height / 2 - c.root.getBoundingClientRect().top - c.panes.rects()[0].top);
      return share / usd;
    }, o.limit);
    t.ok(Math.abs((await off()) / wanted - 1) < 0.002, `the line stands at the rate: ${await off()} for ${wanted}`);
    await t.shot(page, 'order');

    const at = await label.boundingBox();
    await page.mouse.move(at.x + 8, at.y + 8);
    await page.mouse.down();
    await page.mouse.move(at.x + 8, at.y + 40, { steps: 5 });
    await page.mouse.up();
    await until(async () => (await order()).limit < o.limit, 'the dragged order');
    const moved = (await order()).limit;
    t.ok(moved > o.limit * 0.9 && Math.abs(moved * 100 - Math.round(moved * 100)) < 1e-6, `${moved} is a price of the share`);

    await until(async () => (await label.innerText()).includes(`${moved.toFixed(2)} USD`), 'the line at its new price');
    const now = await label.boundingBox();
    await menuAt(page, { x: now.x + 8, y: now.y + 8 });
    await menuItem(page, 'paper.modify').click();
    await page.waitForSelector('.paper-ticket');
    t.ok((await page.locator('.paper-ticket .dialog-title').innerText()).endsWith('AAPL'), 'the ticket is for the share');
    t.equal(Number(await page.locator('.paper-ticket [data-field="limit"]').inputValue()), moved, 'and in dollars');
    await page.keyboard.press('Escape');
  });

  await t.step('drawings and alerts stay with the currency they were made in, orders are on both charts', async () => {
    const drawn = () => page.evaluate(() => window.__chartwick.chart().plugin('drawings').list().length);
    const lines = () => page.locator('.paper-line').count();
    const price = await page.evaluate(() => window.__chartwick.chart().data.bars.at(-1).close);
    await page.evaluate((p) => { const c = window.__chartwick.chart(); const m = c.plugin('drawings'); m.add([{ ...m.blank('hline', 'main'), points: [{ t: c.data.bars.at(-5).time, p }] }]); }, price);
    await page.evaluate((p) => fetch('/api/alerts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol: 'US:AAPL*FX:USDJPY', conditions: [{ left: { type: 'price' }, op: 'crossing', right: { type: 'value', value: p } }], trigger: 'once', notify: { popup: true }, enabled: true }) }), Math.round(price * 1.002));
    const bells = () => page.evaluate(() => { const l = window.__chartwick.chart().plugin('alert-lines').layer('main')?.layout; return l ? l.above.length + l.below.length + l.lines.length : 0; });
    t.equal([await drawn(), await lines()], [1, 1], 'in yen');
    await until(async () => (await bells()) === 1, 'the alert in yen');
    await pick('chart.currency', 'USD');
    await at('US:AAPL');
    await ready(page);
    await until(async () => (await lines()) === 1, 'the order in dollars');
    t.equal([await drawn(), await bells()], [0, 0], 'the drawing and the alert are in yen');
    t.ok(!(await page.locator('.paper-line .paper-line-text').first().innerText()).includes('USD'), 'nothing to add in its own currency');
    await pick('chart.currency', 'JPY');
    await at('US:AAPL*FX:USDJPY');
    await until(async () => (await drawn()) === 1, 'the drawing is back');
    await page.click(LABEL);
    t.ok((await page.locator('.convert-note').innerText()).includes('stay with the currency'), 'the menu says so');
    await t.shot(page, 'note');
    await page.keyboard.press('Escape');
    await run(page, 'paper.cancelAll');
    await page.locator('.dialog .btn.danger').last().click();
    await until(async () => (await lines()) === 0, 'no order');
  });

  await t.step('a page that opens with it names it as well', async () => {
    // The layout is stored a moment after the last change.
    await until(() => page.evaluate(async () => (await (await fetch('/api/docs/layout?full=1')).text()).includes('US:AAPL*FX:USDJPY')), 'the layout is stored');
    await page.reload();
    await at('US:AAPL*FX:USDJPY');
    await until(async () => (await page.locator('.symbol-text').innerText()) === 'AAPL · JPY', 'the top bar');
    await until(async () => (await page.locator('.legend-symbol-name').first().innerText()) === 'AAPL · JPY', 'the legend');
  });

  await t.step('from one to the next and back to its own', async () => {
    for (let i = 0; i < 2; i++) {
      await pick('chart.currency', 'EUR');
      await at('US:AAPL/FX:EURUSD');
      await pick('chart.currency', 'USD');
      await at('US:AAPL');
    }
    await pick('chart.currency', 'EUR');
    await at('US:AAPL/FX:EURUSD');
    t.equal(await page.locator(`${LABEL}`).innerText(), 'EUR');
    await pick('chart.currency', 'USD');
    await at('US:AAPL');
  });

  await t.step('the label takes a click also while the bars are on their way', async () => {
    let go = () => undefined;
    const held = new Promise((r) => (go = r));
    await page.route('**/api/bars*', async (r) => { await held; await r.continue().catch(() => undefined); });
    await pick('chart.currency', 'EUR');
    await page.waitForFunction(() => { const c = window.__chartwick.chart(); return c.info?.symbol === 'US:AAPL/FX:EURUSD' && c.stale; });
    await pick('chart.currency', 'USD');
    await page.waitForFunction(() => window.__chartwick.chart().symbol === 'US:AAPL');
    go();
    await page.unroute('**/api/bars*');
    await at('US:AAPL');
    await ready(page);
  });

  await t.step('gold by the gram, in yuan', async () => {
    await show(page, 'CME:GC');
    t.equal(await label(), 'USD/oz');
    const ounce = await page.evaluate(() => window.__chartwick.chart().data.bars.at(-1).close);
    await pick('chart.unit', 'Gram');
    await at('CME:GC/31.1034768');
    await ready(page);
    const gram = await page.evaluate(() => window.__chartwick.chart().data.bars.at(-1).close);
    t.ok(Math.abs((gram * 31.1034768) / ounce - 1) < 1e-9, `${ounce} an ounce, ${gram} a gram`);
    await pick('chart.currency', 'CNH');
    await at('CME:GC*FX:USDCNH/31.1034768');
    await ready(page);
    t.equal(await label(), 'CNH/g');
    await t.shot(page, 'gold');
  });

  await t.step('the menu of the price scale has both, that of an index of no currency neither', async () => {
    const axis = async () => {
      const b = await page.locator('.chart-canvas').first().boundingBox();
      await rightClick(page, { x: b.x + b.width - 25, y: b.y + 300 });
    };
    const has = async () => { const l = await readMenu(page, axis); return ['chart.currency', 'chart.unit'].map((id) => l.filter((x) => x.id === id).length); };
    t.equal(await has(), [11, 5], 'gold');
    await closeMenus(page);
    await show(page, 'CBOE:VIX', '1D');
    t.equal(await has(), [0, 0], 'the VIX');
    await closeMenus(page);
    t.ok(await page.locator(LABEL).isHidden(), 'no label');
    await show(page, 'US:AAPL/US:MSFT', '1D');
    t.equal(await has(), [0, 0], 'a ratio');
  });

  await t.step('a number of the scale fades out below the label, on both sides, in both themes and on a colour of its own', async () => {
    await show(page, 'US:AAPL');
    const theme = (name) => page.evaluate((n) => { if (document.documentElement.dataset.theme !== n) window.__chartwick.commands.run('app.theme'); }, name).then(() => page.waitForSelector(`:root[data-theme="${name}"]`));
    const looks = [['dark', 'right', ''], ['dark', 'left', ''], ['light', 'right', ''], ['light', 'left', ''], ['dark', 'right', '#1b3a4b'], ['light', 'left', '#fdf0d5']];
    for (const [name, side, color] of looks) {
      await theme(name);
      await page.evaluate(([s, x]) => window.__chartwick.chart().settings.update({ scales: { side: s }, canvas: { color: x } }), [side, color]);
      await drawn(page);
      const root = await page.locator('.chart-root').first().boundingBox();
      await until(async () => { const b = await page.locator(LABEL).boundingBox(); return b && (side === 'left' ? b.x - root.x < 3 : root.x + root.width - b.x - b.width < 3); }, `the label is on the ${side}`);
      const b = await page.locator(LABEL).boundingBox();
      if (color) t.equal(await page.locator(LABEL).evaluate((el) => getComputedStyle(el).backgroundColor), `rgb(${[1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)).join(', ')})`, 'its ground');
      for (const by of [0, 9, 9, 9]) {
        // Moves the numbers a few pixels up.
        await page.evaluate((px) => { const c = window.__chartwick.chart(); const s = c.scales.api(); const r = s.getVisibleRange(); const d = ((r.to - r.from) * px) / c.panes.rect('main').height; s.setVisibleRange({ from: r.from - d, to: r.to - d }); }, by);
        await drawn(page);
        await page.mouse.move(500, 300);
        await t.shot(page, `label-${name}-${side}${color && '-colour'}`, { x: Math.max(0, b.x - 30), y: b.y, width: b.width + 40, height: 64 });
      }
    }
    // The next page opens with what is stored, and what one page stores the other takes over: all of it has to be there first.
    await theme('dark');
    await page.evaluate(() => window.__chartwick.chart().settings.update({ scales: { side: 'right' }, canvas: { color: '' } }));
    await show(page, 'CME:SI', '1D');
    await until(() => page.evaluate(async () => (await (await fetch('/api/docs/layout?full=1')).text()).includes('CME:SI')), 'the layout is stored');
  });

  await t.step('on a phone, in Chinese', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN' });
    await show(phone, 'CME:SI', '1D');
    const b = await phone.locator('.chart-canvas').first().boundingBox();
    await longPress(phone, { x: b.x + b.width - 20, y: b.y + 250 });
    t.ok(await menuOpen(phone), 'the menu');
    await phone.locator('.menu-sheet .menu-item', { hasText: '计价单位' }).tap();
    await t.shot(phone, 'phone');
    await phone.locator('.menu-sheet [data-item="chart.unit"]', { hasText: '千克' }).last().tap();
    await phone.waitForFunction(() => window.__chartwick.chart().symbol === 'CME:SI*32.15074657');
  });
}
