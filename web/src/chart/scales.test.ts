// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { axisChoices, pinValue, readPin } from './axes/menu';
import type { ChartController } from './controller';
import { ScaleControl, type ScaleUser } from './scales';
import type { ChartCellState } from './state';
import type { AnySeries } from './types/registry';

const series = (price: number): AnySeries => ({ coordinateToPrice: (y: number) => price - y }) as unknown as AnySeries;

function setUp(side: 'left' | 'right' = 'right') {
  const chart = {
    panes: { has: (id: string) => id !== 'gone', index: () => 0, ids: () => ['main'], events: { on: vi.fn() } },
    settings: { get: () => ({ scales: { side }, canvas: {} }) },
    events: { on: vi.fn(), emit: vi.fn() },
    gone: true,
    lwc: { applyOptions: vi.fn(), priceScale: () => ({ applyOptions: vi.fn(), options: () => ({}) }) },
  };
  const scales = new ScaleControl(chart as unknown as ChartController, {} as ChartCellState);
  const list: ScaleUser[] = [];
  scales.claimSecond('test', () => list);
  return { scales, list, c: { ...chart, scales } as unknown as ChartController };
}

describe('a scale that is set by hand', () => {
  /** One pane's scale as the library has it, with a frame to be drawn by hand. */
  function chart(scale: object | undefined) {
    const on: Record<string, (() => void)[]> = {};
    const now = { range: null as object | null, options: { autoScale: true } as { autoScale: boolean }, values: 0 };
    const frames: Array<() => void> = [];
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f));
    vi.stubGlobal('cancelAnimationFrame', (i: number) => (frames[i - 1] = () => undefined));
    const one = { options: () => ({ visible: true, priceScaleId: 'right' }), dataByIndex: () => (now.values > 0 ? {} : null) };
    const c = {
      panes: { has: () => true, index: () => 0, ids: () => ['main'], rect: () => null, events: { on: vi.fn() } },
      settings: { get: () => ({ scales: { side: 'right' }, canvas: {} }) },
      events: { on: (k: string, f: () => void) => (on[k] ??= []).push(f), emit: vi.fn() },
      changed: vi.fn(),
      loading: false,
      moving: false,
      lwc: {
        applyOptions: vi.fn(),
        panes: () => [{ getSeries: () => [one] }],
        timeScale: () => ({ options: () => ({ barSpacing: 6 }), width: () => 0 }),
        priceScale: () => ({
          applyOptions: (o: { mode?: number }) => {
            Object.assign(now.options, o);
            // Told a mode, the library works the prices out anew, also those that were dragged to.
            if (o.mode !== undefined && now.values > 0) now.range = { from: now.values, to: now.values + 1 };
          },
          options: () => now.options, getVisibleRange: () => now.range, width: () => 0 }),
      },
    };
    const scales = new ScaleControl(c as unknown as ChartController, { scale } as ChartCellState);
    const draw = (): void => {
      if (now.options.autoScale) now.range = now.values > 0 ? { from: now.values, to: now.values + 1 } : (now.range ?? { from: -0.5, to: 0.5 });
      frames.splice(0).forEach((f) => f());
    };
    return { c, scales, now, draw, tell: (k: string) => on[k]?.forEach((f) => f()) };
  }
  const state = ({ now, scales }: ReturnType<typeof chart>): unknown[] => [now.options.autoScale, scales.get().auto !== false, (now.range as { from: number } | null)?.from];

  it('gets its prices from the bars when the chart is opened, then stands still', () => {
    const x = chart({ auto: false });
    // Drawn without bars, as after a request that failed: it goes on waiting, and that is not taken for a scale set to automatic.
    x.draw();
    x.scales.readBack();
    x.tell('bars');
    x.draw();
    expect(state(x)).toEqual([true, false, -0.5]);
    x.now.values = 100;
    x.tell('bars');
    // The time that is asked for comes into sight later.
    x.c.moving = true;
    x.draw();
    expect(state(x)).toEqual([true, false, 100]);
    x.c.moving = false;
    x.now.values = 200;
    x.scales.fit();
    x.draw();
    expect(state(x)).toEqual([false, false, 200]);
    x.now.values = 300;
    x.tell('bars');
    x.draw();
    expect(state(x)).toEqual([false, false, 200]);
  });

  it('gets those of another symbol', () => {
    const x = chart({ auto: false });
    x.now.values = 100;
    x.tell('bars');
    x.draw();
    x.c.loading = true;
    x.tell('symbol');
    x.draw();
    x.c.loading = false;
    x.now.values = 9000;
    x.tell('bars');
    x.draw();
    expect(state(x)).toEqual([false, false, 9000]);
  });

  it('keeps the prices it was dragged to when something is added to the chart', () => {
    const x = chart(undefined);
    x.now.values = 100;
    x.tell('bars');
    x.draw();
    x.now.options.autoScale = false;
    x.now.range = { from: 70, to: 90 };
    x.scales.readBack();
    x.scales.apply();
    x.draw();
    expect(state(x)).toEqual([false, false, 70]);
    x.scales.set('main', { mode: 'log' });
    expect(x.now.options).toMatchObject({ mode: 1, autoScale: false });
  });

  it('and an automatic one stays automatic', () => {
    const x = chart(undefined);
    x.now.values = 100;
    for (const k of ['bars', 'symbol', 'bars']) {
      x.tell(k);
      x.draw();
      expect(state(x)).toEqual([true, true, 100]);
    }
  });
});

describe('further scales', () => {
  it('are made of what is on them, from the plot outwards', () => {
    const { scales, list } = setUp();
    expect([scales.furthers(), scales.several(), scales.hasSecond()]).toEqual([[], false, false]);
    list.push(
      { pane: 'main', series: series(300), axis: 'right3', name: 'C' },
      { pane: 'main', series: series(100), axis: 'right2', name: 'A' },
      { pane: 'main', series: series(200), axis: 'right2', name: 'B' },
      { pane: 'gone', series: series(1), axis: 'left2', name: 'D' },
      { pane: 'main', series: null, axis: 'left2', name: 'not loaded' },
    );
    expect(scales.furthers().map((f) => [f.scale, f.side, f.names])).toEqual([
      ['main@right2', 'right', ['A', 'B']],
      ['main@right3', 'right', ['C']],
    ]);
    // They are no second scale: its axis at the other edge stays away.
    expect([scales.several(), scales.hasSecond()]).toEqual([true, false]);
    expect(['main@right2', 'main@2', 'ind:a@left4', 'main'].map((s) => [scales.paneOf(s), scales.axisOf(s)])).toEqual([['main', 'right2'], ['main', ''], ['ind:a', 'left4'], ['main', '']]);
    expect(scales.priceAt('main@right3', 20)).toBe(280);
  });

  it('are offered as those there are and a new one at each edge that is in use', () => {
    const { list, c } = setUp();
    const axes = (now = ''): string[] => axisChoices(c, 'main', now).map((x) => x.axis);
    expect(axes()).toEqual(['right2']);
    list.push({ pane: 'main', series: series(1), axis: 'right2' });
    expect(axes()).toEqual(['right2', 'right3']);
    // Alone on it already: another new one would be the same again.
    expect(axes('right2')).toEqual(['right2']);
    list.push({ pane: 'main', series: series(1) });
    expect(axes()).toEqual(['right2', 'right3', 'left2']);
    list.push({ pane: 'main', series: series(1), axis: 'right3' }, { pane: 'main', series: series(1), axis: 'right4' });
    expect(axes()).toEqual(['right2', 'right3', 'right4', 'left2']);
  });

  it('are one value of a form', () => {
    expect([pinValue('none', 'right2'), pinValue('none', ''), pinValue('second', 'right2')]).toEqual(['none:right2', 'none', 'second']);
    expect([readPin('none:right2'), readPin('second')]).toEqual([{ scale: 'none', axis: 'right2' }, { scale: 'second', axis: '' }]);
  });
});
