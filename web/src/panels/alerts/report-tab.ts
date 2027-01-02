import { Disposer } from '../../core/events';
import { t } from '../../core/i18n';
import { debounce } from '../../core/scheduler';
import { getAlertReport } from '../../net/api';
import type { AlertReport, AlertReportRow } from '../../net/types';
import { button } from '../../ui/dialog';
import { h } from '../../ui/dom';
import type { PanelTab } from './list-tab';
import './report.css';
import { groupRows, rowId } from './report';
import { openReportRow } from './report-view';
import { follow, nameOf, spanButtons, spanPref, stateText, verdictText } from './report-parts';
import { alerts } from './service';

/** What prices did after each alert: those that stand out, those that do not, and those of which it is too early to say. */
export function createReportTab(): PanelTab {
  const off = new Disposer();
  let report: AlertReport | null = null;
  let error = '';
  let text = '';
  const spans = spanButtons();
  const state = h('div', { class: 'alert-report-state', role: 'status', hidden: true });
  const body = h('div', { class: 'alert-scroll', data: { list: 'report' } });
  const el = h('div', { class: 'alert-tab' }, h('div', { class: 'alert-report-top' }, spans.el), state, body);

  const row = (r: AlertReportRow): HTMLElement => {
    const c = r.spans[spanPref.get()];
    const apart = r.state !== 'current' && c.verdict !== 'too_early' ? `${t(`alert.report.verdict.${c.verdict}`)} · ` : '';
    return h(
      'button',
      { type: 'button', class: `alert-report-row ${c.verdict}`, data: { report: rowId(r) }, on: { click: () => openReportRow(r) } },
      h(
        'span',
        { class: 'alert-report-head' },
        h('span', { class: 'alert-report-name' }, nameOf(r)),
        h('span', { class: 'alert-meta' }, r.moments === 1 ? t('alert.report.times.1') : t('alert.report.times', { n: r.moments })),
      ),
      c.verdict === 'too_early' ? null : h('span', { class: 'alert-report-bar', 'aria-hidden': 'true' }, h('span', { style: { width: `${c.rank * 100}%` } })),
      h('span', { class: 'alert-meta' }, apart + verdictText(c)),
    );
  };

  const draw = (): void => {
    const held = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-report]')?.dataset.report;
    const top = body.scrollTop;
    const said = report && !error ? stateText(report) : null;
    state.hidden = said === null || (report?.working === true && report.rows.length === 0);
    state.textContent = said ?? '';
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const all = report?.rows ?? [];
    const rows = all.filter((r) => {
      const of = `${nameOf(r)} ${r.symbols.join(' ')}`.toLowerCase();
      return words.every((w) => of.includes(w));
    });
    if (error) body.replaceChildren(h('div', { class: 'empty' }, h('p', null, t('alert.report.failed', { error })), button(t('alert.report.retry'), feed.load)));
    else if (rows.length === 0) {
      body.replaceChildren(h('div', { class: 'empty' }, !report || (report.working && all.length === 0) ? (report && stateText(report)) || t('alert.report.working') : t(all.length > 0 ? 'alert.report.none.match' : 'alert.report.none')));
    } else {
      body.replaceChildren(
        ...groupRows(rows, spanPref.get()).map((g) =>
          h('section', { class: 'alert-report-group', data: { group: g.group } }, h('h3', null, t(`alert.report.group.${g.group}`)), g.rows.map(row)),
        ),
        h('div', { class: 'alert-report-foot' }, h('p', null, t('alert.report.line')), h('p', null, t('alert.report.luck'))),
      );
    }
    body.scrollTop = top;
    if (held) body.querySelector<HTMLElement>(`[data-report="${CSS.escape(held)}"]`)?.focus({ preventScroll: true });
  };

  const feed = follow(
    getAlertReport,
    (r) => {
      [report, error] = [r, ''];
      draw();
    },
    (err) => {
      error = (err as Error).message;
      draw();
    },
  );
  const again = debounce(feed.load, 1500);
  const back = (): void => {
    if (document.visibilityState === 'visible' && el.offsetParent !== null) again();
  };
  draw();
  feed.load();
  document.addEventListener('visibilitychange', back);
  off.add(
    spanPref.on(() => {
      spans.sync();
      draw();
    }),
    // An entry whose webhook is done is no news here.
    alerts.events.on('log', ({ entry, fresh }) => {
      if (!entry || fresh) again();
    }),
    alerts.events.on('changed', () => again()),
    () => document.removeEventListener('visibilitychange', back),
    () => {
      again.cancel();
      feed.stop();
    },
  );
  return {
    el,
    search: (q) => {
      text = q;
      draw();
    },
    query: () => ({}),
    destroy: () => off.dispose(),
  };
}
