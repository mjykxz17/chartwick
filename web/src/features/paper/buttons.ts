import type { ChartController } from '../../chart/controller';
import { MAIN } from '../../chart/panes';
import type { ChartPlugin } from '../../chart/plugins';
import { Disposer } from '../../core/events';
import { t } from '../../core/i18n';
import { quotes } from '../../net/market';
import { menuTarget } from '../../ui/contextmenu';
import { h, setText } from '../../ui/dom';
import { replay } from '../replay/service';
import { classOf, lastPrice, marketOrder, quick } from './actions';
import { options } from './options';
import { paper } from './service';
import { DEFAULT_QTY } from './math';
import type { AssetClass, Side } from './types';

const CLASSES = Object.keys(DEFAULT_QTY) as AssetClass[];

/** Buy and sell at the market, under the legend of the chart. */
export class TradeButtonsPlugin implements ChartPlugin {
  readonly id = 'paper-buttons';

  attach(c: ChartController): () => void {
    const off = new Disposer();
    const price = { buy: h('b'), sell: h('b') };
    const side = (s: Side): HTMLButtonElement =>
      h('button', { type: 'button', class: `paper-quick ${s}`, data: { side: s }, tip: t('paper.badge'), on: { click: () => !c.stale && void quick(c, marketOrder(c, s)) } }, price[s], h('span', null, t(`paper.${s}`)));
    const qty = h('input', { type: 'number', min: '0', step: 'any', inputMode: 'decimal', class: 'paper-quick-qty', 'aria-label': t('paper.quantity'), data: { ownMenu: '' } });
    qty.addEventListener('change', () => {
      const n = qty.valueAsNumber;
      if (n > 0) options.setQty(classOf(c), n);
      else show();
    });
    const el = h('div', { class: 'paper-quick-box', data: { overChart: '' } }, side('sell'), qty, side('buy'));
    menuTarget(el, (p) => ({ target: 'paper.quick', chart: c, data: { side: p.el.closest<HTMLElement>('[data-side]')?.dataset.side }, title: t('paper.badge') }));
    c.root.append(el);

    const show = (): void => {
      qty.value = String(options.qty(classOf(c)));
      prices();
      place();
    };
    const prices = (): void => {
      const p = lastPrice(c);
      const text = p === undefined ? '—' : c.formatPrice(p);
      setText(price.buy, text);
      setText(price.sell, text);
    };
    let legend: HTMLElement | null = null;
    const size = new ResizeObserver(() => (legend?.isConnected ? under() : place()));
    const place = (): void => {
      // A symbol whose price is not one to trade at has none, and while another pane fills the chart they would lie on its legend.
      el.hidden = !options.flag('buttons') || (c.data.length === 0 && !c.late) || !c.panes.rect(MAIN);
      // The legend makes the box of a pane when it has something for it.
      const now = c.root.querySelector<HTMLElement>(`.legend[data-pane="${MAIN}"] .legend-rows`);
      legend = now;
      // Watched anew, it is measured once more when the frame is done: a row may be gone just now and back before the
      // observer has seen it, and then its size has not changed.
      size.disconnect();
      if (now) size.observe(now);
      under();
    };
    const under = (): void => {
      const pane = c.panes.rects()[0];
      // Under the text of the legend, which keeps clear of the names on a left scale.
      const pad = legend ? parseFloat(getComputedStyle(legend).paddingLeft) : 8;
      el.style.left = `${(pane?.left ?? 0) + pad + 4}px`;
      el.style.top = `${(legend?.offsetHeight ?? 30) + 4}px`;
    };
    off.add(
      () => size.disconnect(),
      ...(['symbol', 'info', 'settings'] as const).map((k) => c.events.on(k, show)),
      c.events.on('bars', (x) => (x.reason === 'live' ? prices() : show())),
      // An order is filled at the quote, which may come without a bar.
      quotes.hear((items) => items.some((q) => q.symbol === c.symbol) && prices()),
      c.events.on('panes', place),
      paper.events.on('changed', show),
      replay.events.on('time', prices),
      options.onFlag('buttons', show),
      ...CLASSES.map((k) => options.onQty(k, show)),
      () => el.remove(),
    );
    show();
    return () => off.dispose();
  }
}
