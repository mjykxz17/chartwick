import { run, start } from '../chart.mjs';
import { until } from '../lib.mjs';

export const serverArgs = ['-tick', '0'];

/** The buttons to buy and sell keep below the legend, also when a row goes and comes back faster than its size is looked at. */
export default async function (t) {
  const page = await t.open();
  await start(page, 'US:AAPL', '1D');
  for (const [id, name] of [['lib:ema', 'EMA'], ['lib:bollinger', 'Bollinger Bands']]) await run(page, 'indicator.add', { id, name });
  await until(page, () => { const l = window.__chartwick.chart().plugin('indicators').entries; return l.length === 2 && l.every((e) => e.view && !e.loading); });
  await t.step('an indicator moved to a pane of its own, and back at once', async () => {
    const covered = await page.evaluate(async () => {
      const c = window.__chartwick.chart();
      const wait = (ms) => new Promise((done) => setTimeout(done, ms));
      const bad = [];
      for (let i = 0; i < 40; i++) {
        c.plugin('indicators').moveTo(c.plugin('indicators').list()[0].key, 'new');
        await wait(i % 10);
        window.__chartwick.commands.run('edit.undo');
        await wait(120);
        const legend = c.root.querySelector('.legend[data-pane="main"] .legend-rows').getBoundingClientRect();
        const box = c.root.querySelector('.paper-quick-box').getBoundingClientRect();
        if (box.top < legend.bottom - 1) bad.push({ after: i % 10, box: box.top, legend: legend.bottom });
      }
      return bad;
    });
    t.equal(covered, [], 'the buttons lie over the legend');
  });
}
