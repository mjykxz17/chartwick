import type { ChartController } from '../../chart/controller';
import { charts } from '../../chart/host';
import { Emitter } from '../../core/events';
import { t } from '../../core/i18n';
import { said } from '../../core/said';
import { indicatorsOf } from '../../indicators/manager';
import { ApiError, isAbort } from '../../net/api';
import { getReport, runJob, type StrategyRun } from './api';
import { CHART_RANGE, runOver, type TestRange } from './range';
import type { Trade } from './trades';
import type { StrategyDetail, StrategyJob, StrategyReport } from './types';

export interface Subject {
  c: ChartController;
  key: string;
}

export interface Progress {
  state: StrategyJob['state'];
  phase?: StrategyJob['phase'];
  done: number;
  total: number;
}

/** A trade the user asked to see: the chart draws it, whether or not its own run has it. */
export interface Focus {
  chart: string;
  symbol: string;
  key: string;
  trade: Trade;
  /** The test it is of: another one has other trades */
  test: string;
}

/** While prices move the report follows them, but not with every tick. */
const LIVE_MS = 3000;
/** The same for the steps of a replay */
const STEP_MS = 1000;

/** What a chart may know of: in a replay nothing from its time on. */
export const knownUntil = (c: ChartController): number => c.replay?.time ?? Infinity;

/** The run of a job over a range of the chart's strategy. */
export function jobRun(c: ChartController, run: StrategyRun, range: TestRange): StrategyRun {
  const over = runOver(run, range, c.replay?.time ?? Math.floor(Date.now() / 1000));
  if (!over) throw new Error(t('strategy.job.no_bars'));
  return over;
}

/** What makes a test another one. More bars, by scrolling or the steps of a replay, do not. */
const settingsOf = (run: StrategyRun): object => ({ ...run, limit: 0, theme: '', to: 0, bar: undefined, until: undefined, replay: run.to !== undefined });

/** The strategy the tester is about, its range and its report. */
class Tester {
  readonly events = new Emitter<{
    /** Another strategy or range, or its report, state or progress changed */
    changed: void;
    focus: void;
    /** Show this tab; the panel may only just be opening */
    tab: string;
  }>();
  detail: StrategyDetail | null = null;
  loading = false;
  error: string | null = null;
  progress: Progress | null = null;
  focus: Focus | null = null;
  /** The tab a panel that opens starts with */
  tab = 'overview';

  private shown = false;
  private readonly seen = new Set<string>();
  private readonly picked = new Map<string, string>();
  private readonly ranges = new Map<string, TestRange>();
  private abort: AbortController | null = null;
  /** What the present report, or the one on its way, was asked with */
  private asked = '';
  private askedRev: number | undefined;
  private askedAt = 0;
  /** What the report shown, or the one on its way, may know of */
  private knows = 0;
  private later = 0;

  /** The strategies of a chart. */
  strategies(c: ChartController | null): Array<{ key: string; title: string }> {
    const m = indicatorsOf(c);
    if (!c || !m) return [];
    // While its bars are loading a strategy has no result, but it is one all the same.
    const about = (i: { key: string; id: string }): string => `${c.id}/${i.key}/${i.id}`;
    for (const i of m.list()) {
      const r = m.result(i.key);
      if (r?.strategy) this.seen.add(about(i));
      else if (r) this.seen.delete(about(i));
    }
    return m
      .list()
      .filter((i) => this.seen.has(about(i)))
      .map((i) => ({ key: i.key, title: m.title(i.key) }));
  }

  subject(): Subject | null {
    const c = charts.active();
    if (!c) return null;
    const list = this.strategies(c);
    const picked = this.picked.get(c.id);
    const one = list.find((s) => s.key === picked) ?? list.at(-1);
    return one ? { c, key: one.key } : null;
  }

  report(s: Subject | null = this.subject()): StrategyReport | undefined {
    return s ? indicatorsOf(s.c)?.result(s.key)?.strategy : undefined;
  }

  title(s: Subject | null = this.subject()): string {
    return s ? (indicatorsOf(s.c)?.title(s.key) ?? '') : '';
  }

  range(s: Subject | null = this.subject()): TestRange {
    return (s && this.ranges.get(`${s.c.id}/${s.key}`)) || CHART_RANGE;
  }

  select(c: ChartController, key: string): void {
    this.picked.set(c.id, key);
    this.setFocus(null);
    this.sync();
  }

  setRange(range: TestRange): void {
    const s = this.subject();
    if (!s) return;
    this.ranges.set(`${s.c.id}/${s.key}`, range);
    this.sync();
  }

  show(on: boolean): void {
    this.shown = on;
    if (on) this.sync();
    else if (this.range().id === 'chart') {
      // What is broken off here has to be asked for again when the panel opens: a first report, or a newer one of the same test.
      if (this.loading) this.asked = '';
      else if (this.abort) this.askedRev = undefined;
      this.stop();
    }
  }

  openTab(id: string): void {
    this.tab = id;
    this.events.emit('tab', id);
  }

  setFocus(f: Focus | null): void {
    if (f === this.focus) return;
    this.focus = f;
    this.events.emit('focus', undefined);
  }

  /** Runs the same test again. */
  again(): void {
    this.asked = '';
    this.sync();
  }

  /** Ends a running test; the report before it stays. */
  cancel(): void {
    this.stop();
    this.error = t('strategy.job.cancelled');
    this.events.emit('changed', undefined);
  }

  private stop(): void {
    window.clearTimeout(this.later);
    this.abort?.abort();
    this.abort = null;
    this.loading = false;
    this.progress = null;
  }

  /** A replay of this chart began or went back: what was shown of later times goes at once. */
  cut(c: ChartController): void {
    if (this.focus?.chart === c.id && this.focus.trade.exitT >= knownUntil(c)) this.setFocus(null);
    this.sync();
  }

  /** Something the report depends on may have changed: asks for a new one if so. */
  sync(): void {
    window.clearTimeout(this.later);
    const s = this.subject();
    if (!s) {
      this.stop();
      this.detail = null;
      this.error = null;
      this.asked = '';
      this.events.emit('changed', undefined);
      return;
    }
    if (this.focus?.chart === s.c.id && this.focus.test !== this.test(s)) this.setFocus(null);
    const until = knownUntil(s.c);
    if (until < this.knows) {
      this.stop();
      this.detail = null;
      this.asked = '';
      this.knows = 0;
    }
    if (!this.shown) return;
    const m = indicatorsOf(s.c);
    const run = m?.runRequest(s.key);
    if (!run) {
      this.stop();
      this.detail = null;
      this.asked = '';
      this.error = m?.problem(s.key) ?? null;
      this.events.emit('changed', undefined);
      return;
    }
    const range = this.range(s);
    const deep = range.id !== 'chart';
    // The number of bars grows while a chart is scrolled; a range of its own does not care.
    const about = JSON.stringify([s.c.id, s.key, range, { ...settingsOf(run), ...(deep ? {} : { limit: run.limit, theme: run.theme }) }]);
    const rev = m?.result(s.key)?.rev;
    if (about === this.asked) {
      if (deep || this.loading || rev === this.askedRev) return this.events.emit('changed', undefined);
      const wait = this.askedAt + (s.c.replay ? STEP_MS : LIVE_MS) - Date.now();
      if (wait > 0) {
        this.later = window.setTimeout(() => this.sync(), wait);
        return;
      }
    } else if (!this.sameSubject(this.asked, about)) this.detail = null;
    const quiet = about === this.asked;
    this.stop();
    this.asked = about;
    this.askedRev = rev;
    this.askedAt = Date.now();
    this.knows = until;
    this.loading = !quiet;
    if (!quiet) this.error = null;
    const abort = (this.abort = new AbortController());
    this.events.emit('changed', undefined);
    const work = deep ? this.deep(s.c, run, range, abort.signal) : getReport(run, quiet ? this.detail?.rev : undefined, abort.signal);
    work.then(
      (d) => {
        if (abort.signal.aborted) return;
        if (d) this.detail = d;
        this.error = null;
        this.done();
      },
      (err) => {
        if (abort.signal.aborted || isAbort(err)) return;
        this.error = err instanceof ApiError && err.status === 429 ? t('strategy.job.full') : (err as Error).message;
        this.done();
      },
    );
  }

  /** What the trades of a test depend on. */
  private test(s: Subject): string {
    const run = indicatorsOf(s.c)?.runRequest(s.key);
    return JSON.stringify([s.key, this.range(s), run && settingsOf(run)]);
  }

  private done(): void {
    this.loading = false;
    this.progress = null;
    this.abort = null;
    this.events.emit('changed', undefined);
  }

  private sameSubject(a: string, b: string): boolean {
    try {
      const [x, y] = [JSON.parse(a), JSON.parse(b)] as unknown[][];
      return x[0] === y[0] && x[1] === y[1];
    } catch {
      return false;
    }
  }

  private async deep(c: ChartController, run: StrategyRun, range: TestRange, signal: AbortSignal): Promise<StrategyDetail | null> {
    const job = await runJob({ kind: 'backtest', run: jobRun(c, run, range) }, signal, (j) => {
      this.progress = { state: j.state, phase: j.phase, done: j.done, total: j.total };
      this.events.emit('changed', undefined);
    });
    if (job.state === 'done' && job.report) return job.report;
    throw new Error(jobError(job));
  }

  /** Marks a trade on the chart and in the list. */
  pick(s: Subject, trade: Trade): void {
    this.setFocus({ chart: s.c.id, symbol: s.c.symbol, key: s.key, trade, test: this.test(s) });
  }

  /** Scrolls the chart to a trade and marks it there. */
  async locate(s: Subject, trade: Trade): Promise<void> {
    const { c } = s;
    this.pick(s, trade);
    const seen = c.visibleBars();
    const pad = Math.max(5, Math.round(trade.bars * 0.2)) * c.time.spacing();
    if (trade.bars + 10 > seen.to - seen.from) await c.setVisibleTimeRange(trade.entryT - pad, trade.exitT + pad);
    else await c.goTo(trade.entryT);
  }
}

/** Why a job gave nothing, in words. */
export function jobError(job: StrategyJob): string {
  const key = job.state === 'cancelled' ? 'strategy.job.cancelled' : `strategy.job.${job.error ?? 'script'}`;
  const detail = said(job.detail ?? '', job.detailZh);
  const text = t(key, { detail });
  return text === key ? detail || key : text;
}

export const tester = new Tester();
