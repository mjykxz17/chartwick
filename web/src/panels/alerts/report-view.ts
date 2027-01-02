import { commands } from '../../core/commands';
import { formatPrice, shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { formatLocal } from '../../core/time';
import { ApiError } from '../../net/api-first';
import { getAlertReportOf } from '../../net/api';
import type { AlertReportCard, AlertReportOne, AlertReportRow, AlertReportSpan } from '../../net/types';
import { button, openDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import './report.css';
import { linesOf, scaleOf, share, signed, SPANS, stagger, type ReportLine } from './report';
import { follow, nameOf, spanButtons, spanPref, stateText, verdictText } from './report-parts';

const PAGE = 20;
/** Rows of dots, and how near two in one row may be, as a part of the width */
const ROWS = 5;
const GAP = 0.018;

const tone = (v: number): string => (v > 0 ? 'up' : v < 0 ? 'down' : '');

function figures(c: AlertReportCard, span: AlertReportSpan): HTMLElement {
  const tile = (name: string, big: string, small: string): HTMLElement => h('div', { class: 'alert-report-tile', data: { tile: name } }, h('strong', null, big), h('span', null, small));
  return h(
    'div',
    { class: 'alert-report-tiles' },
    tile('verdict', t(`alert.report.verdict.${c.verdict}`), c.verdict === 'too_early' ? verdictText(c) : t('alert.report.beats.long', { n: Math.round(c.rank * 100) })),
    c.scored > 0 ? tile('typical', share(c.typical), t(`alert.report.typical.${span}`, { usual: share(c.usualSize) })) : null,
    c.scored > 0 ? tile('up', t('alert.report.up', { up: c.up, n: c.scored }), t(`alert.report.up.${span}`, { usual: share(c.usualUp, 0) })) : null,
  );
}

/** A lane for each length of time: a dot for every firing, on a band with the middle half of the usual moves. */
function dots(r: AlertReportRow, several: boolean): HTMLElement | null {
  const lanes = SPANS.map((span) => ({ span, card: r.spans[span], list: (r.results?.[span] ?? []).filter((x) => x.status === 'scored' && x.move !== undefined) })).filter((l) => l.list.length > 0);
  if (lanes.length === 0) return null;
  const scale = scaleOf(lanes.flatMap((l) => [l.card.usualLow, l.card.usualHigh, ...l.list.map((x) => x.move ?? 0)]));
  const at = (v: number): number => (v - scale.from) / (scale.to - scale.from);
  const pct = (v: number): string => `${(at(v) * 100).toFixed(2)}%`;
  const digits = scale.ticks.some((v) => Math.abs(v * 100 - Math.round(v * 100)) > 1e-6) ? 1 : 0;
  const lane = ({ span, card, list }: (typeof lanes)[number]): HTMLElement => {
    const rows = stagger(list.map((x) => at(x.move ?? 0)), ROWS, GAP);
    return h(
      'div',
      { class: 'alert-report-lane', data: { lane: span } },
      h('span', { class: 'alert-report-lane-name' }, t(`alert.report.after.${span}`)),
      h(
        'div',
        { class: 'alert-report-field' },
        h('span', { class: 'alert-report-band', style: { left: pct(card.usualLow), width: `${((at(card.usualHigh) - at(card.usualLow)) * 100).toFixed(2)}%` } }),
        list.map((x, i) =>
          h('span', {
            class: `alert-report-dot ${tone(x.move ?? 0)}`,
            tip: [formatLocal(x.at), several ? shortSymbol(x.symbol) : '', signed(x.move ?? 0)].filter(Boolean).join(' · '),
            style: { left: pct(x.move ?? 0), top: `${((rows[i] + 1) / (ROWS + 1)) * 100}%` },
          }),
        ),
      ),
    );
  };
  return h(
    'section',
    null,
    h('h3', null, t('alert.report.dots')),
    h('p', { class: 'muted' }, t('alert.report.dots.note')),
    // The table below has the same in words.
    h(
      'div',
      { class: 'alert-report-dots', 'aria-hidden': 'true' },
      h('div', { class: 'alert-report-grid' }, scale.ticks.map((v) => h('span', { class: Math.abs(v) < 1e-12 ? 'zero' : '', style: { left: pct(v) } }, h('span', null, signed(v, digits))))),
      lanes.map(lane),
    ),
  );
}

function outcome(one: AlertReportOne | undefined): HTMLElement {
  if (one?.status === 'scored' && one.move !== undefined) return h('td', { class: `right ${tone(one.move)}` }, signed(one.move));
  const why = one?.status;
  const text = why === 'pending' || why === 'overlap' ? t(`alert.report.one.${why}`) : '—';
  return h('td', { class: 'right muted', tip: why && why !== 'scored' ? t(`alert.report.one.${why}.tip`) : undefined }, text);
}

/** Everything about one row of the report: the verdict, every firing as a dot, and the firings in a table. */
export function openReportRow(first: AlertReportRow): void {
  let row: AlertReportRow = first;
  let note: string | null = null;
  let error = '';
  let shown = PAGE;
  const spans = spanButtons();
  const body = h('div', { class: 'alert-report-body' });

  const table = (lines: ReportLine[], several: boolean): HTMLElement =>
    h(
      'section',
      null,
      h('h3', null, t('alert.report.latest')),
      h(
        'div',
        { class: 'table-wrap' },
        h(
          'table',
          { class: 'table alert-report-table' },
          h(
            'thead',
            null,
            h(
              'tr',
              null,
              h('th', { class: 'left' }, t('alert.report.col.fired')),
              several ? h('th', { class: 'left' }, t('alert.report.col.symbol')) : null,
              h('th', { class: 'right' }, t('alert.report.col.price')),
              SPANS.map((s) => h('th', { class: 'right' }, t(`alert.report.span.${s}`))),
            ),
          ),
          h(
            'tbody',
            null,
            lines.slice(0, shown).map((l) =>
              h(
                'tr',
                { class: 'clickable', data: { fired: l.id }, on: { click: () => go(l) } },
                // For the keyboard; a click on it is one on the row.
                h('td', { class: 'left' }, h('button', { type: 'button', class: 'alert-report-go', tip: t('alert.log.goTo') }, formatLocal(l.at))),
                several ? h('td', { class: 'left' }, shortSymbol(l.symbol)) : null,
                h('td', { class: 'right' }, formatPrice(l.price)),
                SPANS.map((s) => outcome(l.by[s])),
              ),
            ),
          ),
        ),
      ),
      lines.length > shown
        ? button(t('alert.report.more'), () => {
            shown += PAGE * 5;
            draw();
          })
        : null,
      h('p', { class: 'muted' }, t('alert.report.kept')),
    );

  const draw = (): void => {
    const top = body.scrollTop;
    const several = row.symbols.length > 1;
    const lines = linesOf(row);
    const date = formatLocal(row.first, false);
    const about = [
      row.moments === 1 ? t('alert.report.fired.1', { date }) : t('alert.report.fired', { n: row.moments, date }),
      row.state === 'current' ? '' : t(`alert.report.state.${row.state}`),
    ];
    const span = spanPref.get();
    const parts: Array<HTMLElement | null> = [
      h('p', { class: 'muted alert-report-about' }, about.filter(Boolean).join(' · ')),
      spans.el,
      error ? h('div', { class: 'form-error', role: 'alert' }, error) : note ? h('p', { class: 'muted', role: 'status' }, note) : null,
      figures(row.spans[span], span),
      dots(row, several),
      lines.length > 0 ? table(lines, several) : null,
      h('p', { class: 'muted' }, t('alert.report.luck')),
    ];
    body.replaceChildren(...parts.filter((x) => x !== null));
    body.scrollTop = top;
  };

  const feed = follow(
    () => getAlertReportOf(first.alertId, first.since),
    (r) => {
      error = '';
      note = stateText({ ...r, missing: r.missing.filter((s) => row.symbols.includes(s)) });
      if (r.rows.length > 0) row = r.rows[0];
      draw();
    },
    (err) => {
      error = err instanceof ApiError && err.status === 404 ? t('alert.report.gone') : t('alert.report.failed', { error: (err as Error).message });
      draw();
    },
  );
  const off = spanPref.on(() => {
    spans.sync();
    draw();
  });
  draw();
  const dlg = openDialog({
    title: nameOf(first),
    className: 'alert-report-dialog',
    body,
    onClose: () => {
      off();
      feed.stop();
    },
  });
  const go = (l: ReportLine): void => {
    dlg.close();
    commands.run('alert.open', { symbol: l.symbol, tf: row.tf, time: l.at });
  };
  feed.load();
}
