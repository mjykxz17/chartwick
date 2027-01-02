import { panels } from '../registry';
import { charts } from '../../chart/host';
import { MAIN } from '../../chart/panes';
import { onMainScale } from '../../chart/target';
import { contextMenus, type ContextEntry, type MenuContext, type MenuSection } from '../../core/contextmenu';
import { formatPrice, shortSymbol } from '../../core/format';
import { store } from '../../core/store';
import { t } from '../../core/i18n';
import { push } from '../../features/push/service';
import { indicatorsOf } from '../../indicators/manager';
import { isNative } from '../../indicators/native/registry';
import { plotName } from '../../indicators/plot-names';
import type { AlertItem, AlertLogEntry } from '../../net/types';
import { registerCompanyMenus } from './company-menu';
import { isPlain } from './draft';
import { drawingPrices, findDrawing } from './drawings';
import { PRINT_EVENTS, PRINT_NUMBERS, PRINT_PRICES, printOperand, printText, tellsBought } from './footprint';
import { alertName, isPast, nearestLevel, timeText, zoneNow } from './format';
import { decimalsOf } from './levels';
import type { ListColumn, LogColumn, SortKey } from './prefs';
import { isHotList, watchlists } from '../watchlist/service';
import { alerts } from './service';

const cmd = (command: string, arg?: unknown, look: object = {}): ContextEntry => ({ command, arg, ...look });

/** Add an alert where the pointer is: at the price, on the line of the indicator, or on the drawing. */
function addItem(x: MenuContext, withValue = false): ContextEntry | null {
  const c = x.chart;
  if (!c) return null;
  if (x.target === 'indicator' || x.target === 'legend.indicator') {
    const key = x.ids?.[0] ?? '';
    const m = indicatorsOf(c);
    const inst = m?.get(key);
    // The server watches alerts and cannot run what only the browser computes.
    if (!m || !inst?.id || isNative(inst.id) || !isPlain(inst)) return null;
    const hit = x.data as { plot?: number; title?: string } | undefined;
    const name = m.label(key);
    const plot = hit?.title && hit.title !== name ? `${name}: ${plotName(inst.id, hit.title)}` : name;
    const value = withValue ? x.price : undefined;
    const arg = { chart: c, indicator: { key, plot: hit?.plot, value } };
    if (value === undefined) return cmd('alert.create', arg, { label: 'alert.new.plot', vars: { plot } });
    return cmd('alert.create', arg, { label: 'alert.new.plotAt', vars: { plot, value: formatPrice(value, decimalsOf(m.result(key)?.precision)) } });
  }
  const symbol = shortSymbol(c.symbol);
  const arg = { chart: c, symbol: c.symbol, price: x.price };
  return x.price === undefined
    ? cmd('alert.create', arg, { label: 'alert.new.on', vars: { symbol } })
    : cmd('alert.create', arg, { label: 'alert.new.at', vars: { symbol, price: c.formatPrice(x.price) } });
}

/** Add an alert at the time under the pointer, on a bar as lines drawn by hand are; the past cannot come. */
function timeItem(x: MenuContext): ContextEntry | null {
  const c = x.chart;
  const at = c && x.time !== undefined ? c.time.timeToLogical(x.time) : null;
  const time = c && at !== null ? c.time.logicalToTime(Math.round(at)) : null;
  if (!c || time === null || time <= Date.now() / 1000) return null;
  return cmd('alert.create', { chart: c, symbol: c.symbol, time }, { label: 'alert.new.time', vars: { time: timeText(time, zoneNow(c)) } });
}

/** In a sub-pane the price means nothing to the symbol: offer the indicators that are drawn there, at this value. */
function paneItems(x: MenuContext): Array<ContextEntry | null> {
  const m = indicatorsOf(x.chart);
  return (m?.list() ?? [])
    .filter((i) => m?.paneOf(i.key) === x.pane)
    .map((i) => addItem({ ...x, target: 'indicator', ids: [i.key], data: undefined }, true));
}

const inSubPane = (x: MenuContext): boolean => x.pane !== undefined && x.pane !== MAIN && !x.ids;

/** Only where it does something: a device gets them, or one of the alerts has the mark. */
const pushItem = (l: readonly AlertItem[]): ContextEntry | null =>
  push.devices.length > 0 || l.some((a) => a.notify.push) ? cmd('alert.push', { ids: l.map((a) => a.id) }) : null;

const mailItem = (l: readonly AlertItem[]): ContextEntry | null => (alerts.email ? cmd('alert.email', { ids: l.map((a) => a.id) }) : null);

/** On a chart of volume footprints, where the exchange says what was bought. */
function printItem(x: MenuContext): ContextEntry | null {
  const c = x.chart;
  if (!c || c.type !== 'footprint' || !tellsBought(c.symbol) || !onMainScale(x)) return null;
  const items = [...PRINT_NUMBERS, ...PRINT_EVENTS, ...PRINT_PRICES].map((print) =>
    cmd('alert.create', { chart: c, symbol: c.symbol, print }, { label: 'alert.print.item', vars: { what: printText(printOperand(print, { back: 1 })) }, variant: true }),
  );
  return { label: 'alert.new.print', icon: 'alarm', submenu: items };
}

const loudItem = (l: readonly AlertItem[]): ContextEntry | null =>
  alerts.quiet?.on || l.some((a) => a.notify.loud) ? cmd('alert.loud', { ids: l.map((a) => a.id) }) : null;

/** Several alerts at once: a selection in the list, or the ones beyond the edge of the chart. */
function manyMenu(l: readonly AlertItem[], x: MenuContext): MenuSection[] {
  const arg = { ids: l.map((a) => a.id) };
  const { chart } = x;
  const onEdge = x.target === 'alertLine' && chart !== undefined;
  return [
    { id: 'open', order: 10, items: onEdge ? [cmd('alert.locate', { ...arg, chart }), l.length <= 12 && { label: 'alert.edit', icon: 'pencil', submenu: l.map((a) => cmd('alert.edit', { chart, ids: [a.id] }, { label: alertName(a), icon: undefined })) }] : [] },
    {
      id: 'edit',
      order: 20,
      items: [
        l.some((a) => a.enabled) && cmd('alert.pause', arg),
        l.some((a) => !a.enabled && !isPast(a)) && cmd('alert.resume', arg),
        pushItem(l),
        mailItem(l),
        loudItem(l),
        cmd('alert.clone', arg, { label: 'alert.clone.many' }),
      ],
    },
    { id: 'look', order: 60, items: [onEdge && cmd('chart.line.alerts', { chart })] },
    { id: 'remove', order: 90, items: [cmd('alert.delete', arg, { label: 'alert.delete.many', vars: { n: l.length }, danger: true })] },
    { id: 'settings', order: 100, items: [onEdge && cmd('chart.settings', { chart, tab: 'alerts' }, { label: 'menu.settings' })] },
  ];
}

export const toggleLook = (a: AlertItem): { label: string; icon: string } =>
  a.enabled ? { label: 'alert.pause', icon: 'pause' } : { label: a.status === 'paused' ? 'alert.resume' : 'alert.restart', icon: 'play' };

function alertMenu(x: MenuContext): MenuSection[] {
  const l = (x.ids ?? []).map(alerts.get).filter((a) => a !== undefined);
  if (l.length > 1) return manyMenu(l, x);
  const a = l[0];
  if (!a) return [];
  const inList = x.target === 'alert.item';
  const chart = x.chart ?? charts.active() ?? undefined;
  const arg = { chart, ids: [a.id] };
  const price = nearestLevel(a, x.price ?? chart?.lastClose ?? 0);
  return [
    { id: 'open', order: 10, items: [inList && a.symbol !== '' && cmd('alert.open', { symbol: a.symbol, tf: a.tf })] },
    {
      id: 'edit',
      order: 20,
      items: [
        cmd('alert.edit', arg),
        (a.enabled || !isPast(a)) && cmd('alert.toggle', arg, toggleLook(a)),
        pushItem([a]),
        mailItem([a]),
        loudItem([a]),
        cmd('alert.clone', arg),
        price !== null && chart && cmd('price.copy', { chart, price }, { label: 'menu.copyPrice', vars: { price: formatPrice(price) } }),
        !inList && cmd('alert.locate', arg),
      ],
    },
    { id: 'look', order: 60, items: [!inList && cmd('chart.line.alerts', { chart })] },
    { id: 'all', order: 70, items: inList ? allItems() : [] },
    { id: 'remove', order: 90, items: [cmd('alert.delete', arg, { danger: true })] },
    { id: 'settings', order: 100, items: [!inList && cmd('chart.settings', { chart, tab: 'alerts' }, { label: 'menu.settings' })] },
  ];
}

const allItems = (): ContextEntry[] => [cmd('alert.resumeAll'), cmd('alert.pauseAll'), cmd('alert.deleteInactive', undefined, { danger: true })];

function logMenu(x: MenuContext): MenuSection[] {
  const { entries, query } = x.data as { entries: AlertLogEntry[]; query: object };
  const [e] = entries;
  const arg = { ids: entries.map((y) => y.id) };
  if (entries.length > 1) {
    return [{ id: 'remove', order: 90, items: [cmd('alert.log.remove', arg, { label: 'alert.log.remove.many', vars: { n: entries.length }, danger: true })] }];
  }
  return [
    {
      id: 'open',
      order: 10,
      items: [
        e.url !== undefined && cmd('news.openStory', { url: e.url }, { label: 'alert.event.read' }),
        e.url !== undefined && cmd('news.copyLink', { url: e.url }),
        cmd('alert.open', { symbol: e.symbol, tf: e.tf }),
        cmd('alert.open', { symbol: e.symbol, tf: e.tf, time: e.barTime ?? e.firedAt }, { label: 'alert.log.goTo', icon: 'clock' }),
        alerts.get(e.alertId) && cmd('alert.edit', { ids: [e.alertId] }, { label: 'alert.log.edit' }),
        cmd('alert.log.copy', { entry: e }),
      ],
    },
    { id: 'export', order: 70, items: [cmd('alert.log.export', { query })] },
    { id: 'remove', order: 90, items: [cmd('alert.log.remove', arg, { danger: true }), cmd('alert.log.clear', undefined, { danger: true })] },
  ];
}

const SORTS: SortKey[] = ['symbol', 'name', 'message', 'created', 'fired', 'status'];
const COLUMNS: ListColumn[] = ['name', 'message', 'meta', 'price'];
const LOG_COLUMNS: LogColumn[] = ['name', 'message', 'values', 'webhook'];
export const TYPES = ['price', 'time', 'event', 'company', 'indicator', 'drawing', 'script', 'strategy', 'watchlist'];
export const STATUSES = ['active', 'paused', 'triggered', 'expired', 'error'];

const choices = (command: string, prefix: string, values: string[]): Array<ContextEntry | 'separator'> => [
  cmd(command, { value: '' }, { label: 'alert.all' }),
  'separator',
  ...values.map((value) => cmd(command, { value }, { label: `${prefix}.${value}` })),
];

/** The ⋯ menu of the panel; also a right click beside the rows. */
function listMenu(x: MenuContext): MenuSection[] {
  const { tab, query } = x.data as { tab: string; query: object };
  if (tab === 'log') {
    return [
      { id: 'filter', order: 10, items: [cmd('alert.log.symbol'), cmd('alert.log.tf'), { label: 'alert.filter.type', submenu: choices('alert.log.type', 'alert.type', TYPES) }] },
      { id: 'show', order: 20, items: [{ label: 'alert.show.log', icon: 'eye', submenu: LOG_COLUMNS.map((key) => cmd('alert.log.column', { key }, { label: `alert.col.${key}`, keepOpen: true })) }] },
      { id: 'export', order: 70, items: [cmd('alert.log.export', { query })] },
      { id: 'remove', order: 90, items: [cmd('alert.log.clear', undefined, { danger: true })] },
      { id: 'settings', order: 100, items: [cmd('alert.settings')] },
    ];
  }
  if (tab === 'report') {
    return [
      { id: 'remove', order: 90, items: [cmd('alert.log.clear', undefined, { danger: true })] },
      { id: 'settings', order: 100, items: [cmd('alert.settings')] },
    ];
  }
  const sorts = SORTS.flatMap((by): Array<ContextEntry | 'separator'> => {
    const key = t(`alert.sort.${by}`);
    return [cmd('alert.sort', { by }, { label: 'alert.sort.up', vars: { key } }), cmd('alert.sort', { by, desc: true }, { label: 'alert.sort.down', vars: { key } })];
  });
  return [
    { id: 'new', order: 5, items: [cmd('alert.create')] },
    {
      id: 'filter',
      order: 10,
      items: [
        cmd('alert.list.symbol'),
        { label: 'alert.filter.status', submenu: choices('alert.list.status', 'alert.status', STATUSES) },
        { label: 'alert.filter.type', submenu: choices('alert.list.type', 'alert.type', TYPES) },
      ],
    },
    {
      id: 'show',
      order: 20,
      items: [
        { label: 'alert.sort', icon: 'sort', submenu: sorts },
        { label: 'alert.show', icon: 'eye', submenu: COLUMNS.map((key) => cmd('alert.list.column', { key }, { label: `alert.col.${key}`, keepOpen: true })) },
      ],
    },
    { id: 'all', order: 70, items: allItems() },
    { id: 'settings', order: 100, items: [cmd('alert.quiet.settings'), cmd('alert.settings')] },
  ];
}

export function registerAlertMenus(): () => void {
  const off = [
    contextMenus.register(['chart.empty', 'chart.series', 'chart.priceAxis', 'chart.plus', 'legend.symbol', 'indicator', 'legend.indicator', 'chart.pane'], (x) => [
      { id: 'alert', order: 30, items: inSubPane(x) ? paneItems(x) : [onMainScale(x) && addItem(x), printItem(x)] },
    ]),
    contextMenus.register('chart.timeAxis', (x) => [{ id: 'alert', order: 30, items: [timeItem(x)] }]),
    contextMenus.register('drawing', (x) => {
      const id = x.ids?.[0];
      const chart = x.chart;
      if (!id || !chart) return [];
      const whole = findDrawing(chart, id);
      const item = whole && cmd('alert.create', { chart, drawingId: id }, { label: whole.shape === 'plan' ? 'alert.new.plan' : 'alert.new.drawing' });
      const any = whole?.shape === 'levels' && cmd('alert.create', { chart, drawingId: id, anyLevel: true }, { label: 'alert.new.anyLevel', variant: true });
      if (whole && whole.shape !== 'plan') return [{ id: 'alert', order: 30, items: [item, any] }];
      const prices = drawingPrices(chart, id).map(({ name, price }) =>
        cmd('alert.create', { chart, symbol: chart.symbol, price }, { label: 'alert.new.level', vars: { name: t(name), price: chart.formatPrice(price) }, variant: true }),
      );
      return [{ id: 'alert', order: 30, items: [item, prices.length > 0 && { label: 'alert.new.levels', icon: 'alarm', submenu: prices }] }];
    }),
    contextMenus.register('watchlist.header', () => {
      const s = store.get();
      const watchlist = watchlists.active(s)?.id;
      return [{ id: 'alert', order: 30, items: [watchlist !== undefined && !isHotList(watchlist) && cmd('alert.create', { watchlist }, { label: 'alert.new.list' })] }];
    }),
    registerCompanyMenus(),
    contextMenus.register(['alertLine', 'alert.item'], alertMenu),
    contextMenus.register('alert.logRow', logMenu),
    contextMenus.register('alert.list', listMenu),
    contextMenus.register('panel.tab', (x) => (x.ids?.[0] === 'alerts' && !panels.isOpen('alerts') ? [{ id: 'alerts.new', order: 5, items: [cmd('alert.create'), ...allItems()] }] : [])),
  ];
  return () => off.forEach((f) => f());
}
