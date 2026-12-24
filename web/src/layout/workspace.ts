import { charts, type ChartHost } from '../chart/host';
import { typesFor } from '../chart/types/registry';
import type { ChartController } from '../chart/controller';
import { MAIN } from '../chart/panes';
import { fullSettings } from '../chart/settings';
import type { ChartCellState } from '../chart/state';
import { docs, type Doc } from '../core/docs';
import { deepEqual } from '../core/equal';
import { Disposer, Emitter } from '../core/events';
import { shortSymbol } from '../core/format';
import { t } from '../core/i18n';
import { stillLeft, type Left } from '../core/left';
import { debounce } from '../core/scheduler';
import { asStartError, wantsEmpty } from '../core/start';
import { prefs, store } from '../core/store';
import { currentTheme, onTheme } from '../core/theme';
import { UndoStack } from '../core/undo';
import type { ComparePlugin } from '../chart/compare/manager';
import { morePlugins } from '../chart/plugins';
import { indicatorsOf } from '../indicators/manager';
import { h, isPhone } from '../ui/dom';
import { icon } from '../ui/icons';
import { toast } from '../ui/toast';
import { arrangement, ARRANGEMENTS, cellCount, type Sizes } from './arrangements';
import { Cell } from './cell';
import { isGroup, type GroupId } from './groups';
import { Grid } from './grid';
import { chartOfHash, defaultLayout, glance, layoutOfHash, MOST_CELLS, newCell, normalizeLayout, sharedPart, storedLayout, type LayoutDoc, type LayoutSync } from './model';
import { ViewSync } from './view-sync';
import './messages';
import './layout.css';

interface WorkspaceEvents {
  /** Another chart is active, or the active one shows something else */
  active: ChartController | null;
  /** Charts were made or removed */
  cells: void;
  /** Name, arrangement or sync of the open layout */
  layout: void;
  /** The list of stored layouts */
  layouts: void;
  /** What of the open layout could not be restored */
  left: void;
}

const SAVE_MS = 900;
const AUTO = 'layoutAutosave';
const RECENT = 'layoutRecent';

/** Address that opens a layout; works for whoever is signed in here. */
export const layoutLink = (id: string): string => `${location.origin}${location.pathname}#layout=${encodeURIComponent(id)}`;

/** Address that opens one chart, beside whatever layout is open. */
export const chartLink = (symbol: string, tf: string): string => `${location.origin}${location.pathname}#${new URLSearchParams({ symbol, tf })}`;

/** The layout named in the address, once: later reloads open what was open last. */
function linkedLayout(): string {
  const id = layoutOfHash(location.hash);
  if (id === null) return '';
  history.replaceState(null, '', location.pathname);
  return id;
}

/** The open layout: its charts, which one is active, what they share, and storing all of it. */
export class Workspace implements ChartHost {
  readonly el = h('div', { class: 'workspace' });
  readonly events = new Emitter<WorkspaceEvents>();
  readonly undo = new UndoStack();
  id = '';
  private doc: LayoutDoc = defaultLayout('');
  private cells: Cell[] = [];
  /** Charts the arrangement has no place for at the moment */
  private spare: ChartCellState[] = [];
  private at = 0;
  private big = false;
  private last: LayoutDoc | null = null;
  private stored = new Map<string, Doc<LayoutDoc>>();
  private readonly grid = new Grid((sizes) => this.setSizes(sizes));
  private readonly pager = h('div', { class: 'cell-pager', hidden: true, data: { lift: '' } });
  private off = new Disposer();
  /** Without autosave the change only shows in the top bar. */
  private readonly saveSoon = debounce(() => (this.autosave ? void this.store() : this.events.emit('layout', undefined)), SAVE_MS);
  private readonly view = new ViewSync(() => this.all(), () => this.doc.sync);

  constructor() {
    this.el.append(this.grid.el, this.pager);
  }

  // --- Life cycle ---------------------------------------------------------------

  async mount(): Promise<void> {
    this.off = new Disposer();
    charts.use(this);
    let phone = isPhone();
    this.off.add(
      docs.onChange('layout', (id, rev, remote) => void this.onDoc(id, rev, remote)),
      onTheme(() => this.all().forEach((c) => c.setTheme(this.theme()))),
    );
    this.off.listen(window, 'resize', () => {
      if (phone === isPhone()) return;
      phone = isPhone();
      this.arrange();
    });
    const list = await docs.list<LayoutDoc>('layout');
    this.stored = new Map(list.map((d) => [d.id, d]));
    const wanted = linkedLayout() || store.get().activeLayout;
    const empty = wantsEmpty();
    if (!empty) await typesFor(this.first(wanted)?.data);
    try {
      if (empty) void this.create(defaultLayout(t('layout.empty')));
      else this.openFirst(wanted);
    } catch (err) {
      // Nothing of what is half there may be stored.
      this.forget();
      throw asStartError(err);
    }
  }

  unmount(): void {
    this.flush();
    this.off.dispose();
    this.closeCells();
    this.undo.clear();
    this.events.clear();
    this.stored.clear();
    this.id = '';
    this.last = null;
    charts.use(null);
    this.el.remove();
  }

  theme = currentTheme;

  /** The wanted layout, or the newest one */
  private first = (wanted: string): Doc<LayoutDoc> | undefined => this.stored.get(wanted) ?? Array.from(this.stored.values()).sort((a, b) => b.updatedAt - a.updatedAt)[0];

  private openFirst(wanted: string): void {
    const d = this.first(wanted);
    const one = chartOfHash(location.hash);
    if (one) return this.showLoose(one, normalizeLayout(d?.data));
    if (d) this.open(d.id);
    else void this.create(defaultLayout(t('layout.first')), 'default');
  }

  /**
   * One chart that belongs to no layout, looking like the active one of a layout. It has no id, so
   * nothing is stored; the address keeps it over a reload until a layout is opened.
   */
  private showLoose(one: { symbol: string; tf?: string }, like: LayoutDoc): void {
    const { range: _r, barSpacing: _b, compares: _c, group: _g, left: _l, ...look } = like.charts[like.active];
    this.show('', { ...defaultLayout(t('layout.loose')), charts: [newCell('c1', { ...look, symbol: one.symbol, tf: one.tf ?? look.tf })] });
  }

  /** Whether the chart on screen belongs to no layout. */
  get loose(): boolean {
    return this.id === '';
  }

  // --- Stored layouts --------------------------------------------------------------

  list(): Array<{ id: string; name: string; symbol: string; tf: string; grid: string; updatedAt: number }> {
    return Array.from(this.stored.values(), (d) => {
      const l = d.id === this.id ? glance({ ...this.doc, active: 0, charts: [this.cells[this.at]?.snapshot()] }) : glance(d.data);
      return { ...l, id: d.id, name: l.name || d.id, updatedAt: d.updatedAt };
    }).sort((a, b) => a.name.localeCompare(b.name));
  }

  get name(): string {
    return this.doc.name;
  }

  nameOf = (id: string): string => (id === this.id ? this.doc.name : glance(this.stored.get(id)?.data).name);

  /** Layouts opened last, the newest first */
  recent = (): string[] => prefs.get<string[]>(RECENT, []).filter((id) => this.stored.has(id));

  open(id: string): void {
    const d = this.stored.get(id);
    if (!d || id === this.id) return;
    this.flush();
    this.show(id, normalizeLayout(d.data, id));
  }

  /** Stores a new layout and opens it. */
  create(l: LayoutDoc, id = `l-${Date.now().toString(36)}`): Promise<string> {
    this.flush();
    this.stored.set(id, { id, rev: 0, updatedAt: Date.now() / 1000, data: l });
    this.show(id, normalizeLayout(l));
    this.events.emit('layouts', undefined);
    return this.put(id, l).then(() => id);
  }

  /** A stored layout as it is now, for a copy. */
  copyOf(id: string, name: string): LayoutDoc {
    const d = id === this.id ? this.snapshot() : storedLayout(normalizeLayout(this.stored.get(id)?.data, id));
    return { ...d, name };
  }

  async rename(id: string, name: string): Promise<void> {
    if (id === this.id) {
      this.doc = { ...this.doc, name };
      // Only the name: other changes may still wait for "Save".
      if (this.last) await this.put(id, (this.last = { ...this.last, name }));
      this.events.emit('layout', undefined);
      this.events.emit('layouts', undefined);
      return;
    }
    const d = this.stored.get(id);
    if (!d) return;
    const data = storedLayout({ ...normalizeLayout(d.data), name });
    this.stored.set(id, { ...d, data });
    this.events.emit('layouts', undefined);
    await this.put(id, data);
  }

  async remove(id: string): Promise<void> {
    this.stored.delete(id);
    if (id === this.id) {
      this.saveSoon.cancel();
      this.id = '';
      this.openFirst('');
    }
    this.events.emit('layouts', undefined);
    await docs.del('layout', id);
  }

  /** Whether it is stored; if not, a message has said so. */
  private put(id: string, data: LayoutDoc): Promise<boolean> {
    return docs.put('layout', id, data).then(
      (d) => {
        const known = this.stored.get(id);
        if (known) this.stored.set(id, { ...known, rev: d.rev, updatedAt: d.updatedAt, data: d.data });
        return true;
      },
      (err: Error) => {
        if (this.stored.has(id)) toast({ title: t('layout.saveFailed', { error: err.message }), kind: 'error' });
        return false;
      },
    );
  }

  /** Whether changes are stored by themselves */
  get autosave(): boolean {
    return prefs.get(AUTO, true);
  }
  set autosave(on: boolean) {
    // What was changed until now is still stored by itself.
    this.flush();
    prefs.set(AUTO, on);
    if (on) void this.store();
    this.events.emit('layout', undefined);
  }

  /** Changes wait for "Save". */
  get unsaved(): boolean {
    return !this.autosave && this.id !== '' && this.last !== null && !deepEqual(this.snapshot(), this.last);
  }

  /** Saves if anything differs from what is stored. False when that failed: the changes then still wait. */
  async store(): Promise<boolean> {
    this.saveSoon.cancel();
    const before = this.last;
    if (!this.id || !before) return true;
    const now = this.snapshot();
    if (deepEqual(now, before)) return true;
    this.last = now;
    if (!this.autosave) this.events.emit('layout', undefined);
    const ok = await this.put(this.id, now);
    if (!ok && this.last === now) {
      this.last = before;
      this.events.emit('layout', undefined);
    }
    this.events.emit('layouts', undefined);
    return ok;
  }

  /** Stores what autosave has not stored yet; `docs.flush()` sends it at once. */
  flush(): void {
    if (this.autosave) void this.store();
  }

  /** The server got other layouts than this page has: nothing of what is on screen is stored any more. */
  forget(): void {
    this.saveSoon.cancel();
    this.last = null;
  }

  private async onDoc(id: string, rev: number, remote: boolean): Promise<void> {
    if (!remote) return;
    if (rev === 0) {
      this.stored.delete(id);
      if (id === this.id) {
        this.id = '';
        this.openFirst('');
      }
    } else {
      const d = await docs.get<LayoutDoc>('layout', id);
      if (!d) return;
      await typesFor(d.data);
      this.stored.set(id, d);
      // What was changed here a moment ago and waits to be stored must not be drawn over.
      if (id === this.id) this.saveSoon.flush();
      if (id === this.id && !docs.isDirty('layout', id) && !this.unsaved) this.follow(normalizeLayout(d.data, id));
    }
    this.events.emit('layouts', undefined);
  }

  /** Another tab changed this layout: take over what differs, keep this tab's scroll position. */
  private follow(next: LayoutDoc): void {
    const mine = this.snapshot();
    if (deepEqual(sharedPart(mine), sharedPart(storedLayout(next)))) return;
    const ids = (l: LayoutDoc): string => l.charts.map((c) => c.id).join();
    // A chart that still waits for plugins has nothing to hand their part to.
    if (morePlugins.expected || mine.grid !== next.grid || ids(mine) !== ids(next)) {
      this.show(this.id, { ...next, active: Math.min(this.at, cellCount(arrangement(next.grid).tree) - 1) });
      return;
    }
    this.doc = { ...next };
    this.cells.forEach((cell, i) => {
      const s = next.charts[i];
      if (cell.chart) applyState(cell.chart, s);
      cell.setLeft(s.left);
      cell.setGroup(isGroup(s.group) ? s.group : null);
    });
    this.arrange();
    this.last = this.snapshot();
    this.events.emit('layout', undefined);
    this.events.emit('left', undefined);
  }

  /** For what changes charts without being the user's doing: it is no reason to store the layout. */
  settle(fn: () => void): void {
    const clean = this.id !== '' && deepEqual(this.snapshot(), this.last);
    fn();
    if (clean) this.last = this.snapshot();
  }

  snapshot(): LayoutDoc {
    if (this.doc.left) this.doc.left = stillLeft(this.doc, this.doc.left);
    const out: LayoutDoc = {
      ...this.doc,
      active: this.at,
      charts: [...this.cells.map((c) => c.snapshot()), ...this.spare],
    };
    if (!out.sizes) delete out.sizes;
    return storedLayout(out);
  }

  // --- What could not be restored -------------------------------------------------------

  /** By chart; what is of the layout itself comes last and without one. */
  left(): Array<{ cell?: Cell; n: number; left: readonly Left[] }> {
    const { left = [], unread = [] } = this.doc;
    const own = [...stillLeft(this.doc, left), ...unread.map((raw): Left => ({ path: ['unread'], raw }))];
    return [...this.cells.map((cell, i) => ({ cell, n: i + 1, left: cell.left })), { n: 0, left: own }].filter((x) => x.left.length > 0);
  }

  /** A cell whose chart could not be made */
  brokenCell = (id: string): Cell | undefined => this.cells.find((c) => c.id === id && c.broken);

  /** The user does not want it any more. */
  dropLeft(cell: Cell | undefined, list: readonly Left[]): void {
    if (cell) cell.dropLeft(list);
    else {
      const gone = list.map((l) => l.raw);
      this.doc = { ...this.doc, left: this.doc.left?.filter((l) => !list.includes(l)), unread: this.doc.unread?.filter((x) => !gone.includes(x)) };
      if (!this.doc.unread?.length) delete this.doc.unread;
    }
    this.events.emit('left', undefined);
    this.saveSoon();
  }

  // --- Cells -------------------------------------------------------------------------

  private show(id: string, l: LayoutDoc): void {
    this.closeCells();
    this.undo.clear();
    this.id = id;
    this.doc = l;
    this.big = false;
    this.at = l.active;
    const n = cellCount(arrangement(l.grid).tree);
    this.spare = l.charts.slice(n);
    this.cells = l.charts.slice(0, n).map((c) => this.makeCell(c));
    this.arrange();
    this.last = this.snapshot();
    if (id && chartOfHash(location.hash)) history.replaceState(null, '', location.pathname);
    if (id && store.get().activeLayout !== id) store.update((s) => (s.activeLayout = id));
    if (id && this.recent()[0] !== id) prefs.set(RECENT, [id, ...this.recent().filter((x) => x !== id)].slice(0, 8));
    this.events.emit('cells', undefined);
    this.events.emit('layout', undefined);
    this.events.emit('left', undefined);
    this.events.emit('active', this.active());
  }

  private closeCells(): void {
    for (const c of this.cells) c.destroy();
    this.cells = [];
    this.view.lead = null;
  }

  private makeCell(state: ChartCellState): Cell {
    const cell = new Cell(state, { theme: this.theme, undo: this.undo, onReady: (c) => this.connect(c), onAgain: () => this.remade() });
    cell.el.addEventListener('pointerdown', () => this.setActive(this.cells.indexOf(cell)), true);
    for (const type of ['pointerdown', 'wheel', 'touchstart'] as const) {
      cell.el.addEventListener(type, () => (this.view.lead = cell.chart), { capture: true, passive: true });
    }
    cell.el.addEventListener('focusin', () => this.setActive(this.cells.indexOf(cell)));
    return cell;
  }

  /** A cell has another chart than before. */
  private remade(): void {
    this.undo.clear();
    this.saveSoon();
    this.events.emit('cells', undefined);
    this.events.emit('left', undefined);
    this.events.emit('active', this.active());
  }

  private connect(c: ChartController): void {
    c.events.on('state', () => this.saveSoon());
    c.events.on('left', () => this.events.emit('left', undefined));
    for (const k of ['symbol', 'tf', 'type', 'info'] as const) {
      c.events.on(k, () => c === this.active() && this.events.emit('active', c));
    }
    c.events.on('crosshair', (x) => {
      if (!this.doc.sync.crosshair || (x && !x.own)) return;
      for (const other of this.all()) {
        if (other !== c) other.syncCrosshair(x && { time: x.time, price: other.symbol === c.symbol ? x.price : null });
      }
    });
    c.events.on('range', () => {
      if (c === this.view.lead) this.view.follow(c);
    });
    // On the way down: a press a drawing takes for itself does not come up again, and Delete would go on in the list.
    c.root.addEventListener('pointerdown', () => c.root.focus({ preventScroll: true }), { capture: true });
  }

  /** Shows the cells the arrangement, the screen and "maximise" ask for. */
  private arrange(): void {
    const one = this.cells.length > 1 && (this.big || isPhone());
    this.grid.set({
      id: this.doc.grid,
      sizes: this.doc.sizes,
      cells: this.cells.map((c) => c.el),
      only: one ? this.at : null,
    });
    this.cells.forEach((c, i) => {
      c.el.classList.toggle('active', this.cells.length > 1 && i === this.at);
      if (!one || i === this.at) c.show();
    });
    this.writePager(one);
  }

  private writePager(on: boolean): void {
    this.pager.hidden = !on;
    if (!on) return;
    const step = (d: number, name: string, tip: string): HTMLElement =>
      h('button', { type: 'button', class: 'icon-btn', tip: t(tip), on: { click: () => this.step(d) } }, icon(name));
    this.pager.replaceChildren(
      step(-1, 'chevron-left', 'layout.prevCell'),
      h('span', null, `${shortSymbol(this.cells[this.at]?.snapshot().symbol ?? '')} · ${this.at + 1}/${this.cells.length}`),
      step(1, 'chevron-right', 'layout.nextCell'),
    );
  }

  all = (): ChartController[] => this.cells.map((c) => c.chart).filter((c) => c !== null);
  active = (): ChartController | null => this.cells[this.at]?.chart ?? null;

  get count(): number {
    return this.cells.length;
  }

  setActive(i: number): void {
    if (i < 0 || i === this.at || i >= this.cells.length) return;
    this.at = i;
    this.arrange();
    this.saveSoon();
    this.events.emit('active', this.active());
  }

  step(d: number): void {
    this.setActive((this.at + d + this.cells.length) % this.cells.length);
    this.active()?.root.focus({ preventScroll: true });
  }

  get maximised(): boolean {
    return this.big;
  }

  maximise(on = !this.big, c?: ChartController): void {
    if (c) this.setActive(this.cells.findIndex((x) => x.chart === c));
    this.big = on && this.cells.length > 1;
    this.arrange();
    this.events.emit('layout', undefined);
  }

  // --- Arrangement and sync -------------------------------------------------------------

  get arrangement(): string {
    return this.doc.grid;
  }

  setArrangement(id: string): void {
    if (id === this.doc.grid) return;
    const n = cellCount(arrangement(id).tree);
    if (n < this.cells.length) {
      // The active chart is the one the user looks at: it must not be the one that goes.
      if (this.at >= n) {
        const [cur] = this.cells.splice(this.at, 1);
        this.cells.splice(n - 1, 0, cur);
        this.at = n - 1;
      }
      const gone = this.cells.splice(n);
      this.spare = [...gone.map((c) => c.snapshot()), ...this.spare];
      gone.forEach((c) => c.destroy());
    }
    while (this.cells.length < n) this.cells.push(this.makeCell(this.spare.shift() ?? this.freshCell()));
    this.doc = { ...this.doc, grid: id };
    delete this.doc.sizes;
    this.big = false;
    // Its entries may be about charts that are gone.
    this.undo.clear();
    this.arrange();
    this.saveSoon();
    this.events.emit('cells', undefined);
    this.events.emit('layout', undefined);
  }

  private freshCell(over: Partial<ChartCellState> = {}): ChartCellState {
    const used = new Set([...this.cells.map((c) => c.id), ...this.spare.map((s) => s.id)]);
    let n = 1;
    while (used.has(`c${n}`)) n++;
    const like = this.cells[this.at]?.snapshot();
    // A new chart gets the indicators of the first one, but looks as by default.
    const indicators = structuredClone(this.cells[0]?.snapshot().indicators ?? []);
    return newCell(`c${n}`, { symbol: like?.symbol, tf: like?.tf, type: like?.type, indicators, ...over });
  }

  get canGrow(): boolean {
    return this.cells.length < MOST_CELLS;
  }

  /** Shows a symbol in one more cell. */
  openInNewCell(symbol: string): void {
    const n = this.cells.length + 1;
    const next = ARRANGEMENTS.find((a) => cellCount(a.tree) === n) ?? ARRANGEMENTS.find((a) => cellCount(a.tree) > n);
    if (!next) return;
    this.spare = [this.freshCell({ symbol }), ...this.spare];
    this.setArrangement(next.id);
    this.setActive(n - 1);
  }

  /** Shows a symbol in the cell with this number. */
  openInCell(symbol: string, to: number): void {
    const { chart } = this.cells[to] ?? {};
    this.setActive(to);
    if (chart) this.setSymbol(symbol, chart);
  }

  /** Takes one chart out; the others move together. */
  closeCell(c: ChartController): void {
    const i = this.cells.findIndex((x) => x.chart === c);
    const next = ARRANGEMENTS.find((a) => cellCount(a.tree) === this.cells.length - 1);
    if (i < 0 || !next) return;
    this.cells.splice(i, 1)[0].destroy();
    if (this.at >= i && this.at > 0) this.at--;
    this.setArrangement(next.id);
    this.events.emit('active', this.active());
  }

  /** What each cell shows, in order */
  places = (): Array<{ symbol: string; tf: string }> => this.cells.map((c) => c.snapshot());

  indexOf = (c: ChartController): number => this.cells.findIndex((x) => x.chart === c);

  /** Swaps a chart with its neighbour; the charts themselves are not loaded again. */
  moveCell(c: ChartController, d: -1 | 1): void {
    const i = this.indexOf(c);
    const to = i + d;
    if (i < 0 || to < 0 || to >= this.cells.length) return;
    [this.cells[i], this.cells[to]] = [this.cells[to], this.cells[i]];
    this.at = to;
    this.arrange();
    this.saveSoon();
  }

  /** Makes another cell show the same chart: symbol, interval, look and indicators. */
  copyCell(c: ChartController, to: number): void {
    const old = this.cells[to];
    if (!old || old.chart === c) return;
    const { left: _, ...look } = structuredClone(c.snapshot());
    const cell = this.makeCell({ ...look, id: this.freshCell().id, group: old.group ?? undefined });
    this.cells[to] = cell;
    old.destroy();
    this.undo.clear();
    this.arrange();
    this.saveSoon();
    this.events.emit('cells', undefined);
  }

  get uneven(): boolean {
    return this.doc.sizes !== undefined;
  }

  dividerMoved = (i: number): boolean => this.grid.moved(i);
  resetDivider = (i: number): void => this.grid.reset(i);

  evenSizes(): void {
    this.setSizes(undefined);
    this.arrange();
  }

  private setSizes(sizes: Sizes | undefined): void {
    this.doc = { ...this.doc, sizes };
    this.saveSoon();
  }

  get sync(): LayoutSync {
    return this.doc.sync;
  }

  setSync(key: keyof LayoutSync, on: boolean): void {
    this.doc = { ...this.doc, sync: { ...this.doc.sync, [key]: on } };
    const c = this.active();
    if (on && c) {
      if (key === 'symbol') this.all().forEach((x) => void x.setSymbol(c.symbol));
      if (key === 'interval') this.all().forEach((x) => void x.setTF(c.tf));
      if (key === 'time' || key === 'range') this.view.follow(c);
    }
    if (!on && key === 'crosshair') this.all().forEach((x) => x.syncCrosshair(null));
    this.saveSoon();
    this.events.emit('layout', undefined);
  }

  setSymbol(symbol: string, c = this.active() ?? undefined): void {
    if (!c) return;
    this.change(this.doc.sync.symbol ? this.all() : this.together(c), { symbol }, shortSymbol(symbol));
    const recent = prefs.get<string[]>('recentSymbols', []);
    prefs.set('recentSymbols', [symbol, ...recent.filter((s) => s !== symbol)].slice(0, 20));
  }

  setInterval(tf: string, c = this.active() ?? undefined): void {
    if (c) this.change(this.doc.sync.interval ? this.all() : this.together(c), { tf }, tf);
  }

  followInterval(c: ChartController): void {
    for (const x of this.doc.sync.interval ? this.all() : this.together(c)) if (x !== c) void x.setTF(c.tf);
  }

  // --- Groups by colour ---------------------------------------------------------------

  groupOf = (c: ChartController): GroupId | null => this.cells.find((x) => x.chart === c)?.group ?? null;

  /** The charts of its group, itself among them */
  private together(c: ChartController): ChartController[] {
    const group = this.groupOf(c);
    return group ? this.all().filter((x) => this.groupOf(x) === group) : [c];
  }

  /** A chart that joins a group shows what the group shows. */
  setGroup(c: ChartController, group: GroupId | null): void {
    const cell = this.cells.find((x) => x.chart === c);
    if (!cell || cell.group === group) return;
    const first = group && this.all().find((x) => this.groupOf(x) === group);
    cell.setGroup(group);
    if (first) void c.switchTo({ symbol: first.symbol, tf: first.tf });
    this.saveSoon();
  }

  private change(list: ChartController[], next: { symbol?: string; tf?: string }, label: string): void {
    const before = list.map((c) => ({ c, symbol: c.symbol, tf: c.tf }));
    const go = (): void => list.forEach((c) => void c.switchTo(next));
    if (before.every((b) => (next.symbol ?? b.symbol) === b.symbol && (next.tf ?? b.tf) === b.tf)) return;
    go();
    this.undo.push({ label, undo: () => before.forEach((b) => void b.c.switchTo({ symbol: b.symbol, tf: b.tf })), redo: go });
  }
}

/** Brings a chart to a stored state without recording it. */
function applyState(c: ChartController, s: ChartCellState): void {
  const now = c.snapshot();
  if (s.type !== now.type || !deepEqual(s.typeOptions, now.typeOptions)) c.setType(s.type, s.typeOptions?.[s.type]);
  c.settings.replace(fullSettings(s.settings));
  c.plugin<ComparePlugin>('compare')?.restore(s.compares, s.scaleBefore);
  indicatorsOf(c)?.apply(s.indicators);
  if (!deepEqual(s.panes, now.panes)) c.panes.restore(s.panes);
  if (!deepEqual(s.scale, now.scale)) {
    c.scales.set(MAIN, { auto: undefined, mode: undefined, invert: undefined, ratio: undefined, ...s.scale });
  }
  if (!deepEqual(s.secondScales, now.secondScales)) c.scales.restoreSeconds(s.secondScales);
  void c.switchTo({ symbol: s.symbol, tf: s.tf, session: s.session, adj: s.adj });
}

export const workspace = new Workspace();
