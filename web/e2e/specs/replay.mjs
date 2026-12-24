import { DESKTOP, PHONE, ready } from '../lib.mjs';
import { menuAt, menuItem, spot } from '../trade.mjs';
import { draw, drawings, plot } from './drawing.mjs';

export const serverArgs = ['-tick', '100ms'];

/** The chart's facts a replay is judged by. */
const look = (page) =>
  page.evaluate(() => {
    const c = window.__chartwick.chart();
    const src = c.data.allSourceBars();
    const ind = c.plugin('indicators');
    return {
      n: c.data.length,
      last: src.at(-1),
      prev: src.at(-2)?.time,
      cut: c.replay?.time ?? null,
      open: c.replayOpen,
      symbol: c.symbol,
      tf: c.tf,
      ind: ind.list().map((i) => ({ t: ind.result(i.key)?.t.at(-1), n: ind.result(i.key)?.t.length })),
    };
  });
/** No chart shows whether the market is open now. */
const dots = () => [...document.querySelectorAll('.legend [data-phase]')].every((e) => e.hidden);
/** The present is another one, and the chart has the bars up to it and none after. */
const waitCut = (page, not) =>
  page.waitForFunction((x) => {
    const c = window.__chartwick.chart();
    const cut = c.replay?.time ?? null;
    const left = cut - (c.data.allSourceBars().at(-1)?.time ?? 0);
    return cut !== x && (cut === null || (left > 0 && left <= ({ '5m': 300, '1h': 3600 }[c.tf] ?? 4 * 86_400)));
  }, not);
/** Indicators have come to the last bar. */
const settled = (page) =>
  page.waitForFunction(() => {
    const c = window.__chartwick.chart();
    const ind = c.plugin('indicators');
    const at = c.data.allSourceBars().at(-1)?.time;
    if (c.replay && at >= c.replay.time) return false; // the cut is still to come
    return ind.list().every((i) => ind.result(i.key)?.t.at(-1) === at);
  });
const run = (page, id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);

export default async function (t) {
  const page = await t.open({ viewport: DESKTOP });
  /** Requests a chart makes for itself while it is in a replay */
  const asked = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.pathname === '/api/indicator/run') asked.push({ kind: 'run', to: r.postDataJSON().to, bar: r.postDataJSON().bar });
  });
  await run(page, 'chart.interval', { tf: '5m' });
  await page.waitForFunction(() => window.__chartwick.chart().tf === '5m');
  await ready(page);
  await page.evaluate(() => {
    const ind = window.__chartwick.chart().plugin('indicators');
    ind.add({ id: 'lib:ema', name: 'EMA' });
    ind.add({ id: 'lib:rsi', name: 'RSI' });
  });
  await settled(page);

  await t.step('starts from the menu at the clicked bar, and nothing later is left', async () => {
    const at = await spot(page, { back: 60, dy: 120 });
    const want = await page.evaluate(() => window.__chartwick.chart().data.bars.at(-61).time);
    asked.length = 0;
    await menuAt(page, at);
    await t.shot(page, 'menu');
    await menuItem(page, 'replay.fromHere').click();
    await waitCut(page, null);
    await settled(page);
    const s = await look(page);
    t.equal(s.last.time, want, 'the last bar');
    t.equal(s.cut, want + 300, 'the present');
    t.ok(asked.length > 0 && asked.every((r) => r.to === want), `indicators asked for more: ${JSON.stringify(asked)}`);
    const late = await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const ind = c.plugin('indicators');
      return ind.list().some((i) => ind.result(i.key).t.some((x) => x >= c.replay.time));
    });
    t.ok(!late, 'an indicator has values of the future');
    await page.waitForSelector('.replay-bar');
    const close = await page.evaluate(() => window.__chartwick.chart().formatPrice(window.__chartwick.chart().data.allSourceBars().at(-1).close));
    t.equal(await page.locator('.paper-quick b').allTextContents(), [close, close], 'the prices on the buttons');
    await t.shot(page, 'started');
  });

  await t.step('steps with the key, live bars stay out', async () => {
    const a = await look(page);
    await page.keyboard.press('Shift+ArrowRight');
    await waitCut(page, a.cut);
    const b = await look(page);
    t.equal([b.n, b.last.time, b.cut], [a.n + 1, a.last.time + 300, a.cut + 300], 'after a step');
    await page.waitForTimeout(700);
    t.equal((await look(page)).n, b.n, 'bars after waiting');
    await settled(page);
  });

  await t.step('a bar grows from minutes', async () => {
    await page.click('.replay-bar [data-open="grain"]');
    await t.shot(page, 'interval');
    await menuItem(page, 'replay.interval', '1m').click();
    const a = await look(page);
    const seen = [];
    for (let i = 0; i < 5; i++) {
      const { cut } = await look(page);
      await page.click('.replay-bar [data-command="replay.step"]');
      await waitCut(page, cut);
      seen.push(await look(page));
    }
    t.equal(seen.map((s) => s.cut - a.cut), [60, 120, 180, 240, 300], 'times');
    t.equal(seen.map((s) => s.open), [true, true, true, true, false], 'open bars');
    t.ok(seen.every((s) => s.n === a.n + 1 && s.last.time === a.last.time + 300), 'one new bar');
    for (let i = 1; i < 5; i++) t.ok(seen[i].last.high >= seen[i - 1].last.high && seen[i].last.volume > seen[i - 1].last.volume, 'it only grows');
    const real = await page.evaluate(async (s) => (await fetch(`/api/bars?symbol=${s.symbol}&tf=5m&from=${s.last.time}&limit=1`)).json(), seen[4]);
    t.equal([seen[4].last.open, seen[4].last.high, seen[4].last.low, seen[4].last.close, seen[4].last.volume], [real.o[0], real.h[0], real.l[0], real.c[0], real.v[0]], 'the finished bar');
    await settled(page);
    t.ok(asked.some((r) => r.bar), 'the open bar was not told to the indicators');
    await run(page, 'replay.interval', { grain: '' });
  });

  await t.step('plays ten bars a second', async () => {
    await run(page, 'replay.speed', { n: 10 });
    const a = await look(page);
    const frames = await page.evaluate(async () => {
      const gaps = [];
      let last = performance.now();
      let on = true;
      const tick = (now) => {
        gaps.push(now - last);
        last = now;
        if (on) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      window.__chartwick.commands.run('replay.play');
      await new Promise((r) => setTimeout(r, 5000));
      window.__chartwick.commands.run('replay.play');
      on = false;
      gaps.sort((x, y) => x - y);
      return { p50: gaps[gaps.length >> 1], p95: gaps[Math.floor(gaps.length * 0.95)], max: gaps.at(-1) };
    });
    const b = await look(page);
    console.log(`    ${b.n - a.n} bars in 5 s, frames ms ${JSON.stringify(frames)}`);
    // A machine too busy to draw says nothing about the replay: then it only has to go on.
    t.ok(b.n - a.n >= (frames.p50 < 40 ? 40 : 10), `only ${b.n - a.n} bars in 5 s`);
    await settled(page);
    await t.shot(page, 'played');
  });

  await t.step('another symbol and interval keep the time', async () => {
    const { cut } = await look(page);
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:AAPL'));
    await page.waitForFunction(() => window.__chartwick.chart().symbol === 'US:AAPL');
    await ready(page);
    let s = await look(page);
    t.equal([s.symbol, s.cut], ['US:AAPL', cut], 'after the symbol');
    t.ok(s.last.time < cut, 'future bars of the other symbol');
    await page.evaluate(() => window.__chartwick.workspace.setInterval('1h'));
    await page.waitForFunction(() => window.__chartwick.chart().tf === '1h');
    await ready(page);
    s = await look(page);
    t.equal(s.cut, cut, 'after the interval');
    t.ok(s.last.time < cut, 'future bars of the other interval');
    await page.evaluate(() => window.__chartwick.workspace.setInterval('5m'));
    await page.waitForFunction(() => window.__chartwick.chart().tf === '5m');
    await ready(page);
  });

  await t.step('survives a reload', async () => {
    const { cut } = await look(page);
    await page.waitForTimeout(1500);
    const bars = [];
    page.on('request', (r) => {
      const u = new URL(r.url());
      // Not the minute's bar that the label of the price before and after hours asks for, at those hours only.
      if (u.pathname === '/api/bars' && u.searchParams.get('tf') === '5m' && !u.searchParams.has('from') && !u.searchParams.has('before')) bars.push(Number(u.searchParams.get('to')));
    });
    await page.reload();
    await ready(page);
    const s = await look(page);
    t.equal([s.cut, s.symbol, s.tf], [cut, 'US:AAPL', '5m'], 'after the reload');
    t.ok(bars.length > 0 && bars.every((to) => to === cut - 1), `the chart asked for ${bars}, the present is ${cut}`);
    await page.waitForSelector('.replay-bar');
  });

  await t.step('ends, and the present is back', async () => {
    await page.click('.replay-bar [data-command="replay.exit"]');
    await waitCut(page, await page.evaluate(() => window.__chartwick.chart().replay?.time ?? -1));
    await page.waitForFunction(() => !document.querySelector('.replay-bar'));
    await ready(page);
    const before = (await look(page)).last;
    await page.waitForFunction((b) => window.__chartwick.chart().data.allSourceBars().at(-1).close !== b.close, before);
  });

  await t.step('the start is picked with a line, a date, the first or a random bar', async () => {
    await page.click('.topbar [data-command="replay.toggle"]');
    const at = await spot(page, { back: 40, dy: 200 });
    await page.mouse.move(at.x, at.y);
    await page.waitForSelector('.replay-pick:not([hidden])');
    await t.shot(page, 'pick');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.replay-pick'));
    await run(page, 'replay.toggle');
    const want = await page.evaluate(() => window.__chartwick.chart().data.bars.at(-41).time);
    await page.mouse.click(at.x, at.y);
    await waitCut(page, null);
    t.equal((await look(page)).last.time, want, 'the picked bar');
    let { cut } = await look(page);
    await run(page, 'replay.random');
    await waitCut(page, cut);
    ({ cut } = await look(page));
    await run(page, 'replay.date');
    // Typed in the zone the chart shows, that of the device.
    await page.fill('.dialog input', '2026-11-20T23:45');
    const day = await page.evaluate(async () => (await (await fetch(`/api/bars?symbol=${window.__chartwick.chart().symbol}&tf=5m&to=${new Date(2026, 10, 20, 23, 45) / 1000}&limit=1`)).json()).t.at(-1));
    await page.click('.dialog button[type=submit]');
    await waitCut(page, cut);
    t.equal((await look(page)).last.time, day, 'the picked date');
    ({ cut } = await look(page));
    await run(page, 'replay.first');
    await waitCut(page, cut);
    const first = await look(page);
    t.ok(first.n <= 31, 'the first bars');
    // Earlier than there is data: it begins with the first bar and says so.
    await run(page, 'replay.date');
    await page.fill('.dialog input', '2001-01-01T10:00');
    await page.click('.dialog button[type=submit]');
    await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((e) => /begins with the first one/.test(e.textContent)));
    await page.waitForFunction(() => window.__chartwick.chart().data.allSourceBars().length === 1);
  });

  await t.step('every chart type shows the past only, and goes on', async () => {
    await run(page, 'replay.date');
    await page.fill('.dialog input', '2026-12-08T23:45');
    const { cut } = await look(page);
    await page.click('.dialog button[type=submit]');
    await waitCut(page, cut);
    const types = await page.evaluate(() => window.__chartwick.commands.list().map((c) => c.id).filter((id) => id.startsWith('chart.type.')));
    t.ok(types.length >= 15, `only ${types.length} types`);
    for (const id of types) {
      await run(page, id);
      await page.waitForFunction((x) => window.__chartwick.chart().type === x, id.slice(11));
      const was = await look(page);
      await run(page, 'replay.step');
      await waitCut(page, was.cut);
      const now = await page.evaluate(() => ({ n: window.__chartwick.chart().data.length, ends: window.__chartwick.chart().data.bars.at(-1).srcTo, cut: window.__chartwick.chart().replay.time }));
      t.ok(now.n > 0 && now.ends < now.cut, `${id}: ${JSON.stringify(now)}`);
    }
    await t.shot(page, 'type');
    await run(page, 'chart.type.candles');
  });

  await t.step('compared symbols, event marks and labels do not know the future either', async () => {
    await page.evaluate(() => void window.__chartwick.chart().plugin('compare').add('US:MSFT'));
    await page.waitForFunction(() => {
      const c = window.__chartwick.chart();
      const [k] = c.plugin('compare').list();
      return k && c.plugin('compare').view(k.key).barAt(c.data.length - 1);
    });
    const check = () =>
      page.evaluate(async () => {
        const c = window.__chartwick.chart();
        const cmp = c.plugin('compare');
        const { key } = cmp.list()[0];
        const n = c.data.length - 1;
        const real = await (await fetch(`/api/bars?symbol=US:MSFT&tf=5m&from=${c.data.bars[n].srcTo}&limit=1`)).json();
        const marks = c.plugin('event-marks');
        const late = marks.shown().filter((e) => Date.parse(`${e.date}T00:00:00Z`) / 1000 > c.replay.time).length;
        return { t: cmp.view(key).barAt(n).time, want: c.data.bars[n].srcTo, last: cmp.lastPrice(key), close: real.c[0], late, points: cmp.view(key).series.data().at(-1).time === c.data.axis[n] };
      });
    for (let i = 0; i < 3; i++) {
      const x = await check();
      t.equal([x.t, x.last, x.late, x.points], [x.want, x.close, 0, true], 'the compared symbol');
      const { cut } = await look(page);
      await run(page, 'replay.step');
      await waitCut(page, cut);
    }
    t.ok(await page.evaluate(dots), 'the legend tells of the market of today');
    const [rows, box] = await page.evaluate(() => ['.legend[data-pane=main] .legend-rows', '.paper-quick-box'].map((q) => document.querySelector(q).getBoundingClientRect().toJSON()));
    t.ok(box.top >= rows.bottom, 'the buttons lie on the legend');
    await t.shot(page, 'compare');
    await page.evaluate(() => window.__chartwick.chart().plugin('compare').remove(window.__chartwick.chart().plugin('compare').list().map((x) => x.key)));
  });

  await t.step('alert lines are away, and what is drawn stays', async () => {
    const lines = () => page.evaluate(() => window.__chartwick.chart().plugin('alert-lines').layer('main')?.layout.lines.length ?? 0);
    const id = await page.evaluate(async () => {
      const c = window.__chartwick.chart();
      const body = { symbol: c.symbol, tf: c.tf, conditions: [{ left: { type: 'price' }, op: 'crossing', right: { type: 'value', value: c.data.last.close } }], enabled: true };
      const r = await (await fetch('/api/alerts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
      return r.id ?? r.alert?.id;
    });
    t.ok(id, 'no alert');
    await page.waitForFunction((a) => window.__chartwick.chart().plugin('alert-lines').layer('main')?.levels.some((l) => l.alert.id === a), id);
    await page.waitForTimeout(300);
    t.equal(await lines(), 0, 'lines of alerts');
    await draw(page, await plot(page), 'trendline', [0.4, 0.4, 0.7, 0.6]);
    const { cut } = await look(page);
    await run(page, 'replay.step');
    await waitCut(page, cut);
    t.equal((await drawings(page)).length, 1, 'drawn in the replay');
    await t.shot(page, 'drawn');
    const back = await page.evaluate(() => window.__chartwick.chart().replay.time);
    await run(page, 'replay.exit');
    await page.waitForFunction(() => !window.__chartwick.chart().replay);
    await ready(page);
    t.equal((await drawings(page)).length, 1, 'after the replay');
    // The price of then may be far from that of today: the line shows as a line or as a mark at the edge.
    await page.waitForFunction(() => ((l) => l.lines.length + l.above.length + l.below.length)(window.__chartwick.chart().plugin('alert-lines').layer('main').layout) > 0);
    await page.evaluate((a) => fetch(`/api/alerts/${a}`, { method: 'DELETE' }), id);
    await run(page, 'replay.last');
    await waitCut(page, null);
    t.equal((await look(page)).cut, back, 'the replay goes on');
    await page.evaluate(() => { const m = window.__chartwick.chart().plugin('drawings'); m.remove(m.list().map((d) => d.id)); });
  });

  await t.step('every item of the replay bar’s menu works', async () => {
    const open = async () => {
      await page.locator('.replay-time').click({ button: 'right' });
      await page.waitForSelector('.menu');
    };
    await open();
    await t.shot(page, 'bar-menu');
    const ids = await page.$$eval('.menu [data-item]', (l) => l.map((x) => x.dataset.item));
    for (const id of ['replay.play', 'replay.step', 'replay.live', 'replay.exit', 'replay.pick', 'replay.date', 'replay.first', 'replay.random']) t.ok(ids.includes(id), `no ${id} in ${ids}`);
    await menuItem(page, 'replay.play').click();
    await page.waitForSelector('.replay-play.active');
    await open();
    await menuItem(page, 'replay.play').click();
    await page.waitForSelector('.replay-play:not(.active)');
    const { cut } = await look(page);
    await open();
    await menuItem(page, 'replay.step').click();
    await waitCut(page, cut);
    const { cut: stepped } = await look(page);
    await open();
    await menuItem(page, 'replay.live').click();
    await page.waitForFunction(() => !window.__chartwick.chart().replay);
    // It can be gone on with, also from another symbol and interval.
    const from = await look(page);
    await page.evaluate(() => window.__chartwick.workspace.setInterval('1h'));
    await page.waitForFunction(() => window.__chartwick.chart().tf === '1h' && window.__chartwick.chart().data.length > 0);
    await run(page, 'replay.last');
    await waitCut(page, null);
    const back = await look(page);
    t.equal([back.symbol, back.tf, back.cut], [from.symbol, '5m', stepped], 'the last replay');
    await run(page, 'replay.exit');
    await page.waitForFunction(() => !window.__chartwick.chart().replay);
  });

  await t.step('all charts of a layout go together', async () => {
    await page.evaluate(() => window.__chartwick.workspace.setArrangement('2h'));
    await page.waitForFunction(() => window.__chartwick.workspace.all().length === 2 && window.__chartwick.workspace.all().every((c) => c.data.length > 0));
    await page.evaluate(() => window.__chartwick.workspace.all()[1].setTF('1h'));
    await page.waitForFunction(() => window.__chartwick.workspace.all()[1].tf === '1h' && window.__chartwick.workspace.all()[1].data.length > 0);
    await run(page, 'replay.all');
    await page.evaluate(() => {
      const c = window.__chartwick.workspace.all()[0];
      window.__chartwick.commands.run('replay.fromHere', { chart: c, time: c.data.bars.at(-31).time });
    });
    const both = () => page.evaluate(() => window.__chartwick.workspace.all().map((c) => ({ cut: c.replay?.time, last: c.data.allSourceBars().at(-1), n: c.data.length })));
    await page.waitForFunction(() => window.__chartwick.workspace.all().every((c) => c.replay && c.data.allSourceBars().at(-1).time < c.replay.time), undefined, { timeout: 30_000 });
    for (let i = 0; i < 4; i++) {
      const [a] = await both();
      await run(page, 'replay.step');
      await page.waitForFunction((x) => window.__chartwick.workspace.all()[0].replay.time !== x, a.cut);
      const [x, y] = await both();
      t.equal(x.cut, y.cut, 'one clock');
      t.equal(x.last.close, y.last.close, 'both charts show the same price');
      t.ok(y.last.time <= x.last.time && y.last.time < y.cut, 'the hour is not ahead');
    }
    t.ok(await page.evaluate(dots), 'a chart tells of the market of today');
    await t.shot(page, 'two-charts');
    await run(page, 'replay.exit');
    await page.waitForFunction(() => window.__chartwick.workspace.all().every((c) => !c.replay));
  });

  await t.step('on a phone, by long press', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await phone.evaluate(() => window.__chartwick.workspace.setInterval('5m'));
    await phone.waitForFunction(() => window.__chartwick.chart().tf === '5m');
    await ready(phone);
    const at = await spot(phone, { back: 20, dy: 150 });
    await menuAt(phone, at, true);
    await t.shot(phone, 'phone-menu');
    await menuItem(phone, 'replay.fromHere').tap();
    await waitCut(phone, null);
    await phone.waitForSelector('.replay-bar');
    await t.shot(phone, 'phone');
    const wide = await phone.evaluate(() => document.documentElement.scrollWidth);
    t.ok(wide <= 390, `the page is ${wide} wide`);
    const clock = await phone.evaluate(() => ((e) => [e.textContent, e.scrollWidth <= e.clientWidth + 1])(document.querySelector('.replay-time')));
    t.ok(clock[1] && /^\d\d-\d\d \d\d:\d\d$/.test(clock[0]), `the clock reads ${clock}`);
  });
}
