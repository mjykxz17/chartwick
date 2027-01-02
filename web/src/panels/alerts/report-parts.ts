import { shortSymbol } from '../../core/format';
import { prefs } from '../../core/store';
import { t } from '../../core/i18n';
import type { AlertReport, AlertReportCard, AlertReportRow, AlertReportSpan } from '../../net/types';
import { h } from '../../ui/dom';
import { alertName } from './format';
import { LEAST, SPANS } from './report';
import './report-messages';
import { alerts } from './service';

const KEY = 'alertReportSpan';
/** The length of time looked at, in the list and in the details */
export const spanPref = {
  get: (): AlertReportSpan => {
    const v = prefs.get<string>(KEY, 'week');
    return SPANS.find((s) => s === v) ?? 'week';
  },
  set: (v: AlertReportSpan): void => prefs.set(KEY, v),
  on: (fn: () => void) => prefs.on(KEY, fn),
};

/** Buttons for the three lengths of time; `sync` marks the one in use. */
export function spanButtons(): { el: HTMLElement; sync(): void } {
  const btns = SPANS.map((s) => h('button', { type: 'button', class: 'segment', data: { span: s }, on: { click: () => spanPref.set(s) } }, t(`alert.report.span.${s}`)));
  const sync = (): void =>
    btns.forEach((b, i) => {
      const on = SPANS[i] === spanPref.get();
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  sync();
  return { el: h('div', { class: 'segments alert-report-spans', role: 'group', 'aria-label': t('alert.report.span') }, btns), sync };
}

/** What the user called it, or what it does; of one that is gone, what it was on. */
export function nameOf(r: AlertReportRow): string {
  const a = r.state === 'current' ? alerts.get(r.alertId) : undefined;
  if (a) return alertName(a);
  const on = r.symbols.length > 1 ? `${shortSymbol(r.symbols[0])} +${r.symbols.length - 1}` : shortSymbol(r.symbols[0] ?? '');
  return r.name || `${on} · ${t(`alert.type.${r.type}`)}`;
}

/** "Beats 74% of usual moves", or what is lacking */
export function verdictText(c: AlertReportCard): string {
  if (c.verdict !== 'too_early') return t('alert.report.beats', { n: Math.round(c.rank * 100) });
  const needs = t('alert.report.needs', { least: LEAST, n: c.groups });
  return c.pending > 0 ? `${needs} · ${t('alert.report.waiting', { n: c.pending })}` : needs;
}

const NAMED = 5;
/** Symbols without prices, and how far the work has come; null for nothing to say */
export function stateText(r: AlertReport): string | null {
  if (r.working) return r.of > 0 ? t('alert.report.workingOf', { done: r.done, of: r.of }) : t('alert.report.working');
  if (r.missing.length === 0) return null;
  const named = r.missing.slice(0, NAMED).map(shortSymbol).join(', ');
  const more = r.missing.length - NAMED;
  return t('alert.report.missing', { symbols: more > 0 ? t('alert.report.missing.more', { symbols: named, n: more }) : named });
}

const AGAIN = 1000;
/** Asks for a report now, and again while it is being worked out. `stop` ends that for good. */
export function follow(ask: () => Promise<AlertReport>, got: (r: AlertReport) => void, failed: (err: unknown) => void): { load(): void; stop(): void } {
  let seq = 0;
  let timer = 0;
  const load = (): void => {
    const mine = ++seq;
    window.clearTimeout(timer);
    ask().then(
      (r) => {
        if (mine !== seq) return;
        got(r);
        if (r.working) timer = window.setTimeout(load, AGAIN);
      },
      (err: unknown) => {
        if (mine === seq) failed(err);
      },
    );
  };
  return {
    load,
    stop: () => {
      seq++;
      window.clearTimeout(timer);
    },
  };
}
