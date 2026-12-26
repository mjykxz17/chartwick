import { MismatchDirection, PriceScaleMode, type IPriceScaleApi } from 'lightweight-charts';
import type { Unsub } from '../core/events';
import type { ChartController } from './controller';
import { MAIN } from './panes';
import type { ChartCellState, PaneState, ScaleMode, ScaleState } from './state';
import type { AnySeries } from './types/registry';

const MODES: Record<ScaleMode, PriceScaleMode> = {
  normal: PriceScaleMode.Normal,
  log: PriceScaleMode.Logarithmic,
  percent: PriceScaleMode.Percentage,
  indexed: PriceScaleMode.IndexedTo100,
};

export type Side = 'left' | 'right';
const SECOND = '@2';
const FURTHER = /@(2|(?:left|right)\d)$/;

/** A series that is not on its pane's main scale: on the second one, or on a further one with an axis of ours. */
export interface ScaleUser {
  pane: string;
  series: AnySeries | null;
  axis?: string;
  /** Those whose newest value the axis shows, where `series` is not the only one */
  all?: readonly AnySeries[];
  /** What stands on it */
  name?: string;
}

export interface Further {
  scale: string;
  pane: string;
  axis: string;
  side: Side;
  series: AnySeries[];
  /** Indicators and symbols on it */
  names: string[];
}

/**
 * Price scales of every pane: automatic or manual, mode, inversion and a locked price-to-bar
 * ratio. A scale is named by its pane ('main'), the second one, on the other side, by
 * `second('main')`, further ones by `further('main', 'right2')`; wherever a pane is asked for here,
 * any of the names will do. The library draws an axis for the first two; the further ones are
 * hidden scales to it, whose axes chart/axes draws.
 */
export class ScaleControl {
  private states = new Map<string, ScaleState>();
  /** Set by hand, but to no prices yet: the library fits them to the values first (see `fit`). */
  private readonly unfitted = new Set<string>();
  private frame = 0;
  private spacing = 0;
  private place = '';
  private readonly users = new Map<string, () => Iterable<ScaleUser>>();
  /** Width the axes at an edge must have at least: further ones stand in it */
  private readonly least = { left: 0, right: 0 };
  readonly widthOfFurther = { left: 0, right: 0 };

  constructor(
    private readonly c: ChartController,
    state: ChartCellState,
  ) {
    if (state.scale) this.states.set(MAIN, state.scale);
    for (const p of state.panes ?? []) if (p.scale) this.states.set(p.id, p.scale);
    this.takeSeconds(state.secondScales);
    this.apply();
    c.panes.events.on('changed', () => this.apply());
    c.events.on('range', () => {
      this.keepRatio();
      this.watchPlace();
    });
    c.events.on('bars', () => this.fit());
    c.events.on('symbol', () => {
      for (const s of this.names()) {
        if (this.get(s).auto !== false) continue;
        this.unfitted.add(s);
        this.applyOne(s);
      }
    });
  }

  /** The axes and the panes get their sizes only when the chart is drawn: tell those that stand on the panes. */
  settle(): void {
    requestAnimationFrame(() => requestAnimationFrame(() => !this.c.gone && this.watchPlace()));
  }

  private watchPlace(): void {
    const now = [this.c.lwc.priceScale('left').width(), this.c.lwc.timeScale().width(), this.c.panes.rect(MAIN)?.height].join();
    if (now === this.place) return;
    this.place = now;
    this.c.events.emit('panes', undefined);
  }

  // --- Two scales in a pane ---------------------------------------------------

  second = (pane: string): string => pane + SECOND;
  isSecond = (scale: string): boolean => scale.endsWith(SECOND);
  paneOf = (scale: string): string => scale.replace(FURTHER, '');
  further = (pane: string, axis: string): string => `${pane}@${axis}`;
  /** `right2` for a further scale, else empty */
  axisOf = (scale: string): string => (this.isSecond(scale) ? '' : (FURTHER.exec(scale)?.[1] ?? ''));

  side = (): Side => this.c.settings.get().scales.side;
  secondSide = (): Side => (this.side() === 'right' ? 'left' : 'right');
  /** The scale at one edge of a pane. */
  at = (pane: string, side: Side | undefined): string => (side === this.secondSide() && this.hasSecond(pane) ? this.second(pane) : pane);

  /** A feature says which of its series are on second scales. Call `apply` when that changes. */
  claimSecond(owner: string, list: () => Iterable<ScaleUser>): Unsub {
    this.users.set(owner, list);
    return () => this.users.delete(owner);
  }

  private seconds(): Map<string, AnySeries | null> {
    const out = new Map<string, AnySeries | null>();
    for (const list of this.users.values()) {
      for (const { pane, series, axis } of list()) if (!axis) out.set(pane, out.get(pane) ?? series);
    }
    return out;
  }

  /** The further scales something is on now, from the edge of the plot outwards. */
  furthers(): Further[] {
    const out = new Map<string, Further>();
    for (const list of this.users.values()) {
      for (const { pane, axis, series, all, name = '' } of list()) {
        if (!axis || !series || !this.c.panes.has(pane)) continue;
        const scale = this.further(pane, axis);
        const known = out.get(scale) ?? { scale, pane, axis, side: axis.startsWith('left') ? 'left' : 'right', series: [], names: [] };
        known.names.push(name);
        known.series.push(...(all ?? [series]));
        out.set(scale, known);
      }
    }
    return [...out.values()].sort((a, b) => a.axis.localeCompare(b.axis));
  }

  /** The library's name of the scale for one series; `own` tells hidden ones apart. */
  idOf(scale: 'pane' | 'same' | 'second' | 'none', axis: string | undefined, own: string): string {
    if (scale === 'second') return this.secondSide();
    return scale !== 'none' ? this.side() : axis ? `axis-${axis}` : `none-${own}`;
  }

  /** Keeps room for further axes at an edge. */
  setRoom(side: Side, own: number, further: number): void {
    const width = further && own + further;
    if (this.least[side] === width && this.widthOfFurther[side] === further) return;
    this.least[side] = width;
    this.widthOfFurther[side] = further;
    this.applyRoom();
    this.settle();
  }

  applyRoom(): void {
    this.c.lwc.applyOptions({ leftPriceScale: { minimumWidth: this.least.left }, rightPriceScale: { minimumWidth: this.least.right } });
  }

  /** Is anything on a second scale, in this pane or in any? */
  hasSecond(pane?: string): boolean {
    const all = this.seconds();
    return pane === undefined ? all.size > 0 : all.has(pane);
  }

  /** Is there more than the main scale anywhere? */
  several = (): boolean => this.hasSecond() || this.furthers().length > 0;

  /** A series on a scale that is not a pane's main one. */
  seriesOf = (scale: string): AnySeries | null => (this.isSecond(scale) ? this.seconds().get(this.paneOf(scale)) : this.furthers().find((f) => f.scale === scale)?.series[0]) ?? null;

  /** Price at a height of a pane, read off any scale. */
  priceAt(scale: string, y: number): number | null {
    const pane = this.paneOf(scale);
    if (pane === scale) return this.c.panes.yToPrice(scale, y);
    if (this.c.stale) return null;
    return this.seriesOf(scale)?.coordinateToPrice(y) ?? null;
  }

  // --- State ------------------------------------------------------------------

  get(scale = MAIN): ScaleState {
    return this.states.get(scale) ?? {};
  }

  private libraryId(scale: string): string {
    const axis = this.axisOf(scale);
    return axis ? this.idOf('none', axis, '') : this.isSecond(scale) ? this.secondSide() : this.side();
  }

  /** Null while the pane is not there. */
  api(scale = MAIN): IPriceScaleApi | null {
    const pane = this.paneOf(scale);
    if (!this.c.panes.has(pane) || (this.axisOf(scale) && !this.furthers().some((f) => f.scale === scale))) return null;
    try {
      return this.c.lwc.priceScale(this.libraryId(scale), this.c.panes.index(pane));
    } catch {
      return null;
    }
  }

  set(scale: string, patch: Partial<ScaleState>): void {
    const next: ScaleState = { ...this.get(scale), ...patch };
    // Percent and indexed scales follow the first visible bar, so a fixed ratio means nothing there.
    if (next.mode === 'percent' || next.mode === 'indexed') next.ratio = undefined;
    for (const k of Object.keys(next) as Array<keyof ScaleState>) {
      if (next[k] === undefined || next[k] === (k === 'auto' ? true : k === 'mode' ? 'normal' : false)) delete next[k];
    }
    this.states.set(scale, next);
    this.applyOne(scale);
    this.c.changed();
    this.c.events.emit('panes', undefined);
  }

  /** From a stored chart. */
  restoreSeconds(stored: ChartCellState['secondScales']): void {
    for (const name of Array.from(this.states.keys())) if (this.paneOf(name) !== name) this.states.delete(name);
    this.takeSeconds(stored);
    this.apply();
  }

  private takeSeconds(stored: ChartCellState['secondScales']): void {
    for (const [name, s] of Object.entries(stored ?? {})) this.states.set(this.axisOf(name) ? name : this.second(name), s);
  }

  reset(scale: string): void {
    const { mode, invert } = this.get(scale);
    this.set(scale, { mode, invert, auto: true, ratio: undefined });
  }

  /** All scales there are, first ones first. */
  names(): string[] {
    const panes = this.c.panes.ids();
    return [...panes, ...Array.from(this.seconds().keys(), this.second).filter((s) => panes.includes(this.paneOf(s))), ...this.furthers().map((f) => f.scale)];
  }

  // --- Price to bar ratio -------------------------------------------------------

  /** Keeps the height of a price unit relative to the width of a bar while zooming; by default as it is now. */
  lockRatio(on: boolean, ratio?: number): void {
    if (!on) return this.set(MAIN, { ratio: undefined });
    const now = this.measure();
    if (!now) return;
    this.set(MAIN, { ratio: ratio ?? now.ratio, auto: false, mode: 'normal' });
    this.spacing = 0;
    this.keepRatio();
  }

  /** Price units per bar where both take the same number of pixels. */
  ratio = (): number | null => this.get().ratio ?? this.measure()?.ratio ?? null;

  private measure(): { ratio: number } | null {
    const r = this.api()?.getVisibleRange();
    const height = this.c.panes.rect(MAIN)?.height ?? 0;
    if (!r || height <= 0) return null;
    return { ratio: ((r.to - r.from) / height) * this.c.lwc.timeScale().options().barSpacing };
  }

  private keepRatio(): void {
    const { ratio } = this.get();
    if (this.unfitted.has(MAIN)) return;
    const spacing = this.c.lwc.timeScale().options().barSpacing;
    if (!ratio || Math.abs(spacing - this.spacing) < 1e-6) return;
    const api = this.api();
    const r = api?.getVisibleRange();
    const height = this.c.panes.rect(MAIN)?.height ?? 0;
    if (!api || !r || height <= 0) return;
    this.spacing = spacing;
    const half = ((ratio / spacing) * height) / 2;
    const mid = (r.from + r.to) / 2;
    api.setVisibleRange({ from: mid - half, to: mid + half });
  }

  // --- To and from the chart -----------------------------------------------------

  apply(): void {
    const second = this.hasSecond();
    const further = this.furthers();
    const visible = (side: Side): boolean => second || side === this.side() || further.some((f) => f.side === side);
    this.c.lwc.applyOptions({
      rightPriceScale: { visible: visible('right') },
      leftPriceScale: { visible: visible('left') },
    });
    for (const s of this.names()) this.applyOne(s);
    this.settle();
    this.fit();
  }

  /**
   * A scale that is set by hand has no prices of its own when a chart is opened, a pane comes back or the scale changes
   * sides, and those of another symbol after a change: what is on it would be out of sight. The library fits it to the
   * values, and once they are drawn it stands still again. To be called when values have come.
   */
  fit(): void {
    if (this.unfitted.size === 0) return;
    // The library has asked for its frame when it was given the values, so it draws before this runs.
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => {
      if (this.c.gone || this.c.loading || this.c.moving) return;
      for (const s of Array.from(this.unfitted)) {
        if (!this.hasValues(s)) continue;
        this.unfitted.delete(s);
        this.applyOne(s);
      }
      if (this.unfitted.has(MAIN)) return;
      this.spacing = 0;
      this.keepRatio();
    });
  }

  private hasValues(scale: string): boolean {
    const pane = this.paneOf(scale);
    if (!this.c.panes.has(pane)) return false;
    const id = this.libraryId(scale);
    return (this.c.lwc.panes()[this.c.panes.index(pane)]?.getSeries() ?? []).some((s) => {
      const { priceScaleId = this.side(), visible } = s.options();
      return visible && priceScaleId === id && s.dataByIndex(Number.MAX_SAFE_INTEGER, MismatchDirection.NearestLeft) !== null;
    });
  }

  private hasPrices(scale: string): boolean {
    try {
      return Boolean(this.api(scale)?.getVisibleRange());
    } catch {
      return false; // Nothing was on it yet.
    }
  }

  private applyOne(scale: string): void {
    const s = this.get(scale);
    const { marginTop, marginBottom } = this.c.settings.get().canvas;
    if (s.auto !== false) this.unfitted.delete(scale);
    else if (!this.hasPrices(scale)) this.unfitted.add(scale);
    const api = this.api(scale);
    const mode = MODES[s.mode ?? 'normal'];
    // Told a mode, also the one it has, the library works the prices out anew, for the bars that were in view when it last did:
    // a scale that was dragged would jump. Percent and indexed scales have to be told, as that makes them automatic.
    const same = mode === api?.options().mode && (mode === PriceScaleMode.Normal || mode === PriceScaleMode.Logarithmic);
    api?.applyOptions({
      autoScale: s.auto !== false || this.unfitted.has(scale),
      ...(same ? {} : { mode }),
      invertScale: s.invert ?? false,
      scaleMargins:
        this.paneOf(scale) === MAIN
          ? { top: marginTop / 100, bottom: marginBottom / 100 }
          : { top: 0.1, bottom: 0.08 },
    });
  }

  /** Dragging or double-clicking the axis switches the automatic scale; take note of it. */
  readBack(): void {
    for (const scale of this.names()) {
      if (this.unfitted.has(scale)) continue;
      const auto = this.api(scale)?.options().autoScale;
      if (auto === undefined || auto === (this.get(scale).auto !== false)) continue;
      const next: ScaleState = { ...this.get(scale), auto };
      if (auto) {
        delete next.auto;
        delete next.ratio;
      }
      this.states.set(scale, next);
      this.c.changed();
      this.c.events.emit('panes', undefined);
    }
  }

  snapshot(): Pick<ChartCellState, 'scale' | 'panes' | 'secondScales'> {
    const own = (name: string): ScaleState | undefined => {
      const s = this.states.get(name);
      return s && Object.keys(s).length > 0 ? s : undefined;
    };
    const panes = this.c.panes.snapshot()?.map((p): PaneState => {
      const scale = own(p.id);
      return p.id !== MAIN && scale ? { ...p, scale } : p;
    });
    const seconds = this.c.panes.ids().flatMap((id) => {
      const s = own(this.second(id));
      return s ? [[id, s] as const] : [];
    });
    for (const { scale } of this.furthers()) {
      const s = own(scale);
      if (s) seconds.push([scale, s]);
    }
    return { scale: own(MAIN), panes, secondScales: seconds.length > 0 ? Object.fromEntries(seconds) : undefined };
  }
}
