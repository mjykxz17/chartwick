import { commands } from '../../core/commands';
import { contextMenus } from '../../core/contextmenu';
import { t } from '../../core/i18n';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { createTabs } from '../../ui/tabs';
import type { PanelInstance } from '../registry';
import './alerts.css';
import { createListTab, type PanelTab } from './list-tab';
import { createLogTab } from './log-tab';
import { quietBar } from './quiet-bar';
import { createReportTab } from './report-tab';
import './report-messages';
import './silent-messages';
import { alerts } from './service';

type TabId = 'list' | 'log' | 'report';

export function createAlertsPanel(host: HTMLElement): PanelInstance {
  let tab: TabId = alerts.wantLog ? 'log' : 'list';
  alerts.wantLog = false;
  let current: PanelTab | null = null;
  const place = h('div', { class: 'alert-place' });

  const titles = (): Array<{ id: TabId; title: string }> => [
    { id: 'list', title: t('alert.tab.list', { on: alerts.list.filter((a) => a.enabled).length, n: alerts.list.length }) },
    { id: 'log', title: alerts.unread > 0 ? t('alert.tab.logNew', { n: alerts.unread }) : t('alert.tab.log') },
    { id: 'report', title: t('alert.tab.report') },
  ];
  const search = h('input', { type: 'search', class: 'field alert-search', placeholder: t('alert.search'), 'aria-label': t('alert.search'), spellcheck: false });
  search.addEventListener('input', () => current?.search(search.value.trim()));

  const show = (id: TabId): void => {
    current?.destroy();
    tab = id;
    search.value = '';
    current = id === 'list' ? createListTab() : id === 'log' ? createLogTab() : createReportTab();
    place.replaceChildren(current.el);
  };
  const tabs = createTabs({ items: titles(), active: tab, onSelect: (id) => show(id as TabId) });
  tabs.el.classList.add('alert-tabs');

  const notify = h('button', { type: 'button', class: 'btn sm alert-notify', on: { click: () => void askPermission() } });
  const syncNotify = (): void => {
    const p = typeof Notification === 'undefined' ? 'granted' : Notification.permission;
    notify.hidden = p === 'granted';
    notify.disabled = p === 'denied';
    notify.textContent = t(p === 'denied' ? 'alert.notify.blocked' : 'alert.notify.ask');
    notify.dataset.tip = t(p === 'denied' ? 'alert.notify.blockedTip' : 'alert.notify.tip');
  };
  const askPermission = async (): Promise<void> => {
    await Notification.requestPermission().catch(() => undefined);
    syncNotify();
  };
  const context = (): { tab: TabId; query: object } => ({ tab, query: current?.query() ?? {} });
  const more = h('button', { type: 'button', class: 'icon-btn', tip: t('common.more'), data: { command: 'alert.menu' } }, icon('ellipsis'));
  more.addEventListener('click', () => {
    const r = more.getBoundingClientRect();
    contextMenus.open({ target: 'alert.list', data: context(), title: t('alert.title'), x: r.right - 8, y: r.bottom, origin: 'mouse' });
  });

  const quiet = quietBar();
  const silent = h('div', { class: 'alert-quiet', hidden: !alerts.silent, role: 'status', data: { f: 'silent' } }, icon('bell-off'), h('span', { class: 'alert-quiet-text' }, t('alert.silent')));
  host.append(
    h(
      'div',
      { class: 'panel-head' },
      h('span', { class: 'panel-title' }, t('alert.title')),
      h('span', { class: 'spacer' }),
      notify,
      quiet.bell,
      h('button', { type: 'button', class: 'icon-btn', tip: t('alert.new'), data: { command: 'alert.create' }, on: { click: () => commands.run('alert.create') } }, icon('plus')),
      more,
    ),
    silent,
    quiet.line,
    tabs.el,
    h('div', { class: 'alert-tools' }, search),
    place,
  );
  show(tab);
  syncNotify();
  const sync = (): void => {
    silent.hidden = !alerts.silent;
    for (const x of titles()) tabs.setTitle(x.id, x.title);
  };
  const off = [
    alerts.events.on('changed', sync),
    alerts.events.on('unread', sync),
    alerts.events.on('reveal', () => {
      if (tab === 'list') return;
      tabs.select('list');
      show('list');
    }),
    alerts.events.on('showLog', () => {
      alerts.wantLog = false;
      if (tab === 'log') return;
      tabs.select('log');
      show('log');
    }),
    menuTarget(host, () => ({ target: 'alert.list', data: context(), title: t('alert.title') })),
  ];
  return {
    shown: (on) => {
      if (!on) return;
      syncNotify();
      if (tab === 'log') alerts.markSeen();
    },
    destroy: () => {
      off.forEach((f) => f());
      quiet.destroy();
      current?.destroy();
    },
  };
}
