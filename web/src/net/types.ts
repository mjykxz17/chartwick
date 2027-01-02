/** Wire types only: what the server sends and accepts. */

import type { PaperAccount, PaperEvent } from '../features/paper/types';
import type { StrategyProps } from '../features/strategy/types';
import type { WSIndicatorErrorMsg, WSIndicatorUpdateMsg } from './indicator-types';

export * from './indicator-types';
export * from './tile-types';

export type Theme = 'dark' | 'light';
export type Session = 'rth' | 'eth';

export interface AuthStatus {
  needsSetup: boolean;
  authenticated: boolean;
}

/** Columnar bars. `more`: older bars exist before the first one. */
/**
 * How older prices differ from the usual ones: adjusted for splits alone, with the dividends left in; or, of a
 * continuous contract, moved by the gaps between its months
 */
export type Adj = 'splits' | 'back';

export interface BarsResponse {
  symbol: string;
  tf: string;
  t: number[];
  o: number[];
  h: number[];
  l: number[];
  c: number[];
  v: number[];
  /** How much of `v` was bought, null where that is not known; missing where the source does not say */
  b?: Array<number | null>;
  more: boolean;
  /** Newer bars exist after the last one (only for a request with `to`) */
  newer?: boolean;
  /** The session these bars are of */
  session?: Session;
  adj?: Adj;
}

export interface Bar {
  /** Unix seconds */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /** How much of it was bought, where the source says */
  buy?: number;
}

export interface SearchResult {
  symbol: string;
  code: string;
  name: string;
  /** Chinese, where the server knows one; `name` is it already while the program is in Chinese */
  nameZh?: string;
  kind: string;
  /** Where it is traded; missing for an expression */
  exchange?: string;
}

/** What a search is limited to; the server does it, before it cuts the list. */
export interface SearchLimits {
  kind?: string;
  exchange?: string;
  source?: string;
}

/** `GET /api/search/places`; `kind` is of all its symbols, "" where they differ. */
export interface SearchPlaces {
  exchanges: Array<{ name: string; kind: string }>;
  sources: Array<{ name: string; kind: string }>;
}

/** `GET /api/symbol`. Everything but the symbol may be missing. */
export interface SymbolInfo {
  symbol: string;
  name?: string;
  nameZh?: string;
  exchange?: string;
  kind?: string;
  /** A "stock" that is a fund */
  fund?: boolean;
  currency?: string;
  /** IANA zone of the exchange */
  timezone?: string;
  hours?: TradingHours;
  /** Null when the source does not say */
  tick?: number | null;
  decimals?: number | null;
  source?: string;
  /** Minutes the data is behind */
  delay?: number | 'realtime' | 'unknown';
  /** The running session has no bar yet at the source in use */
  missing?: 'today';
  /** First bar whose open, high and low are sure, Unix ms; missing where all are */
  tradesFrom?: number;
  /** Its bars within a day are made of one price a minute: right closes, ranges that are too small */
  onePrice?: boolean;
  /** From when on the prices between were seen too, Unix ms; missing where never */
  rangesFrom?: number;
  /** The running price is a smoothed one of the source, not a trade */
  smoothed?: boolean;
  /** What one point of price of a contract is worth, where that is not 1 */
  point?: number;
  hasVolume?: boolean;
  hasSeconds?: boolean;
  /** The server keeps its minutes while it is on a watchlist: the source gives those of the last days only */
  collected?: boolean;
  /** With the prefix of its exchange, for lists other programs read */
  ticker?: string;
  /** Of a US company, in English; with many symbols at once only */
  industry?: string;
  /** No exchange known to the server has it */
  unlisted?: boolean;
  /** Continuous contracts of the same future, the front month first */
  months?: string[];
  /** Sessions its intraday bars can be asked for */
  sessions?: Session[];
  /** Its bars come adjusted for dividends or not */
  dividends?: boolean;
  /** They come without the jumps between contract months or with them */
  rolls?: boolean;
  defaultSession?: Session;
}

/** Times of day in the exchange's zone; a close before its open is on the next day. */
export interface TradingHours {
  regular: Array<[string, string]>;
  extended: Array<[string, string]>;
  weekend: boolean;
  allDay: boolean;
  /** Which holidays and short days it keeps; missing where they are not known */
  calendar?: Calendar;
}

/** `market.Calendar` of the server: New York's shares and their indices, the VIX, the CME's futures on indices, its metals and oil */
export type Calendar = 'us' | 'vix' | 'cme-index' | 'cme-goods';

export interface WatchSymbol {
  symbol: string;
  display?: string;
}

export interface WatchSection {
  /** '' for the symbols above the first heading */
  name: string;
  symbols: WatchSymbol[];
  collapsed?: boolean;
}

export interface Watchlist {
  id: string;
  name: string;
  sections: WatchSection[];
}

/** `GET|PUT /api/state`, version 2. Layouts live in the document store. */
export interface AppState {
  version: number;
  activeWatchlist: string;
  watchlists: Watchlist[];
  prefs: Record<string, unknown>;
  activeLayout: string;
  /** Set by the server, see docs/API.md */
  revision?: number;
}

export type DocKind =
  | 'layout'
  | 'drawings'
  | 'drawing_template'
  | 'indicator_template'
  | 'chart_template'
  | 'note'
  | 'screener'
  | 'newsflow'
  | 'alert_preset'
  | 'misc'
  | 'portfolio';

export interface Doc<T> {
  id: string;
  rev: number;
  updatedAt: number;
  data: T;
}

// --- Alerts ---

export type AlertOp =
  | 'crossing'
  | 'crossing_up'
  | 'crossing_down'
  | 'greater'
  | 'less'
  | 'entering'
  | 'exiting'
  | 'inside'
  | 'outside'
  | 'moving_up'
  | 'moving_down'
  | 'moving_up_pct'
  | 'moving_down_pct'
  | 'moving_pct'
  | 'fires'
  | 'reaches'
  | 'happens';
export type AlertTrigger = 'once' | 'once_per_bar' | 'once_per_bar_close' | 'once_per_minute' | 'every';
export type AlertStatus = 'active' | 'paused' | 'triggered' | 'expired' | 'error';
export type AlertType = 'price' | 'indicator' | 'drawing' | 'script' | 'strategy' | 'watchlist' | 'time' | 'event' | 'company';

/** The geometry of a drawing; with docId and id the server follows its edits. */
export interface AlertDrawing {
  docId?: string;
  id?: string;
  tool?: string;
  shape?: 'level' | 'line' | 'channel' | 'box' | 'levels' | 'time' | 'plan' | 'vwap';
  points: Array<{ t: number; p: number }>;
  extendLeft?: boolean;
  extendRight?: boolean;
  edge?: 'upper' | 'lower' | 'middle';
  /** Ratio of a Fibonacci level */
  level?: number;
  /** Several of them: any will do, and `level` is one of them */
  levels?: number[];
  /** What is written at its levels, for the message */
  texts?: Array<{ v: number; text: string }>;
  reverse?: boolean;
  /** The levels are spaced evenly on a logarithmic scale; the chart had one when the alert was made, where lines are straight in another way */
  logLevels?: boolean;
  logScale?: boolean;
  /** Of an anchored VWAP: the price of a bar; one of its bands, so many deviations or percent wide, both sides of it without `edge` */
  source?: string;
  band?: string;
  bandSize?: number;
  percent?: boolean;
  /** It was deleted; the alert goes on with the last geometry */
  gone?: boolean;
  /** Which version of the drawing this is (`Drawing.mod`): the server follows no older one */
  mod?: number;
}

/** Something that is told, not a price: docs/API.md, "Alerts on events" */
export interface AlertEvent {
  kind: 'story' | 'earnings' | 'results' | 'filing' | 'enters' | 'leaves';
  /** Of a story: lists with commas, one of these must be in its title, none of those may be */
  words?: string;
  not?: string;
  lang?: 'en' | 'zh';
  /** Id of a saved news flow, instead of a symbol; of 'enters' and 'leaves', of a saved screen */
  flow?: string;
  /** Before a report */
  days?: number;
  /** Of a filing; none for all */
  forms?: string[];
}

export interface AlertOperand {
  /** 'level': of a profile, 'footprint': of a bar; which one is in `inputs`, see panels/alerts/level-text and footprint */
  type: 'value' | 'price' | 'plot' | 'drawing' | 'condition' | 'alert' | 'order' | 'time' | 'event' | 'figure' | 'report' | 'forecast' | 'level' | 'footprint';
  value?: number;
  /** Of a time on the right: Unix seconds */
  at?: number;
  field?: 'open' | 'high' | 'low' | 'close';
  indicatorId?: string;
  inputs?: Record<string, unknown>;
  /** Properties changed of a strategy */
  strategy?: StrategyProps;
  /** Index of the plot, or of the alertcondition() */
  plot?: number;
  plotTitle?: string;
  drawing?: AlertDrawing;
  event?: AlertEvent;
  /** Of a company: a column of the screener ('pe', 'roe.t'), or of a report 'eps' or 'revenue' */
  figure?: string;
}

/** Where the levels of a profile are now; null for one it does not have. */
export interface AlertLevels {
  poc: number | null;
  vah: number | null;
  val: number | null;
  poorHigh: number | null;
  poorLow: number | null;
  singles: Array<[number, number]>;
  from?: number;
  to?: number;
}

export interface AlertCondition {
  left: AlertOperand;
  op: AlertOp;
  right?: AlertOperand;
  right2?: AlertOperand;
  /** How many bars back a `moving_…` looks */
  bars?: number;
  /** Interval of its indicators where it is longer than the alert's */
  tf?: string;
}

export interface AlertNotify {
  popup: boolean;
  /** Also to devices without an open page */
  push?: boolean;
  /** Where the server has a mail server set */
  email?: boolean;
  sound?: { id: string; seconds?: number };
  webhook?: { url: string };
  /** Makes noise at quiet times too */
  loud?: boolean;
  /** One that fires once stays on when that was at a quiet time, and tells again after it */
  again?: boolean;
}

/** A time of the day at which alerts may make noise, by the clocks of `zone` */
export interface AlertSpan {
  /** On which it begins, 0 for Sunday */
  days: number[];
  from: string;
  /** On the next day when it is not after `from` */
  to: string;
  zone: string;
}

export interface AlertQuiet {
  on: boolean;
  loud: AlertSpan[];
  /** What devices get at other times */
  push: 'silent' | 'none';
  holdWebhooks?: boolean;
}

/** The times, and what the server makes of them now. Unix seconds. */
export interface AlertQuietNow extends AlertQuiet {
  loudUntil?: number;
  now: number;
  quiet: boolean;
  /** When that changes; missing for never */
  until?: number;
}

export interface AlertUpsertInput {
  name?: string;
  symbol?: string;
  /** Id of a list: judged for each of its symbols */
  watchlist?: string;
  tf?: string;
  session?: string;
  adj?: Adj | '';
  conditions: AlertCondition[];
  trigger: AlertTrigger;
  cooldownSec?: number;
  /** Unix seconds, 0 for never */
  expiresAt?: number;
  message?: string;
  notify?: AlertNotify;
  enabled?: boolean;
  /** Of one that comes back: of when its prices are, Unix seconds */
  pricedAt?: number;
}

export interface AlertItem {
  id: string;
  name: string;
  symbol: string;
  watchlist?: string;
  tf?: string;
  session?: string;
  adj?: Adj | '';
  conditions: AlertCondition[];
  trigger: AlertTrigger;
  cooldownSec?: number;
  expiresAt?: number;
  message: string;
  notify: AlertNotify;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  /** When its conditions were last changed, where that was not at `updatedAt` */
  pricedAt?: number;
  /** The last split its prices were converted for by themselves */
  split?: { at: number; new: number; old: number };
  armedAt: number;
  lastTriggeredAt?: number;
  triggerCount?: number;
  status: AlertStatus;
  type: AlertType;
  error?: { code: string; message: string; zh?: string };
  /** Nothing is wrong, but it cannot tell yet: of an alert on a company */
  hint?: { code: string; message: string; zh?: string };
  /** Of a watchlist: the error code of each symbol in trouble */
  symbolErrors?: Record<string, string>;
  /** Where each condition stands, for what the page cannot work out itself; empty where that is not known */
  now?: AlertSide[];
}

/** The two sides of a condition as of the bar at `t`; a line moves on with each bar. */
export interface AlertSide {
  left?: number;
  right?: number;
  right2?: number;
  t?: number;
}

export interface AlertDelivery {
  status: 'ok' | 'failed' | 'pending';
  code?: number;
  error?: string;
  tries?: number;
  ms?: number;
}

export interface AlertLogEntry {
  id: string;
  alertId: string;
  name?: string;
  type: AlertType;
  symbol: string;
  tf?: string;
  message: string;
  price: number;
  value?: number;
  level: number;
  barTime?: number;
  firedAt: number;
  /** The time it waited for: long before `firedAt` if the server was off then */
  dueAt?: number;
  /** Which prices of a position were crossed (entry, target, stop), or which ratios of a Fibonacci drawing */
  parts?: string[];
  /** Where to read of an event */
  url?: string;
  notify: { popup: boolean; push?: boolean; sound?: { id: string; seconds?: number } };
  /** It fired at a quiet time: `notify` is what was left of what the alert asks for */
  quiet?: boolean;
  webhook?: AlertDelivery;
  email?: AlertDelivery;
  /** It would have gone out by push, webhook or e-mail, but the server sends nothing */
  unsent?: boolean;
  /** Set where it did not fire: its script fails, as `message` says */
  problem?: { code: string; message: string; zh?: string };
}

export type AlertReportSpan = 'day' | 'week' | 'month';

/** What prices did after the firings of an alert, for one length of time: docs/OUTCOMES.md. 0.05 is 5 %. */
export interface AlertReportCard {
  scored: number;
  pending: number;
  overlap: number;
  noDays: number;
  price: number;
  /** How many results are independent */
  groups: number;
  verdict: 'stands_out' | 'no_different' | 'too_early';
  rank: number;
  /** What `rank` has to exceed to stand out */
  bar: number;
  up: number;
  typical: number;
  usualUp: number;
  usualSize: number;
  usualLow: number;
  usualHigh: number;
}

export interface AlertReportOne {
  id: string;
  symbol: string;
  at: number;
  /** In the shares of then */
  price: number;
  status: 'scored' | 'pending' | 'overlap' | 'no_days' | 'price';
  until?: number;
  move?: number;
  rank?: number;
}

/** An alert for as long as it waited for the same thing */
export interface AlertReportRow {
  alertId: string;
  since: number;
  state: 'current' | 'changed' | 'deleted';
  name?: string;
  type: AlertType;
  tf?: string;
  symbols: string[];
  moments: number;
  first: number;
  last: number;
  spans: Record<AlertReportSpan, AlertReportCard>;
  /** Only where one row was asked for; the newest first */
  results?: Record<AlertReportSpan, AlertReportOne[]>;
}

export interface AlertReport {
  /** It is being worked out: the rows are of before, or there are none yet */
  working: boolean;
  done: number;
  of: number;
  at: number;
  missing: string[];
  rows: AlertReportRow[];
}

export type AlertBulkAction = 'pause' | 'resume' | 'restart' | 'delete' | 'push' | 'no_push' | 'email' | 'no_email' | 'loud' | 'no_loud';

export interface AlertLogQuery {
  limit?: number;
  offset?: number;
  alertId?: string;
  symbol?: string;
  tf?: string;
  type?: string;
  q?: string;
  webhook?: string;
}

export interface QuoteItem {
  symbol: string;
  last: number;
  open: number;
  chg: number;
  /** Volume of a stock's session, of a coin's last 24 hours, where the source tells it with the price */
  vol?: number;
  /** Price of a US stock before or after the regular hours; `last` stays that of the regular ones. See `extOf`. */
  ext?: ExtQuote;
}

export interface ExtQuote {
  session: 'pre' | 'post';
  price: number;
  /** From the regular close, as a fraction */
  chg: number;
  /** When it was traded, and when those hours end: Unix seconds */
  at: number;
  until: number;
}


/** A bar for every chart of this tab that shows symbol + tf + session. */
export interface WSBarMsg {
  type: 'bar';
  symbol: string;
  tf: string;
  session?: Session;
  adj?: Adj;
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  b?: number;
  closed: boolean;
}

export interface WSQuotesMsg {
  type: 'quotes';
  quotes: QuoteItem[];
}

export interface WSStateChangedMsg {
  type: 'state_changed';
  state: AppState;
  clientId?: string;
}

export interface WSDocChangedMsg {
  type: 'doc_changed';
  kind: DocKind;
  id: string;
  rev: number;
  deleted?: boolean;
  clientId?: string;
}

export interface WSAlertFiredMsg {
  type: 'alert_fired';
  event: AlertLogEntry;
  alert: AlertItem;
}

/** An entry of the log has changed: its webhook was sent, or failed. */
export interface WSAlertLogMsg {
  type: 'alert_log';
  event: AlertLogEntry;
}

export interface WSAlertsChangedMsg {
  type: 'alerts_changed';
}

export interface WSPongMsg {
  type: 'pong';
}

/** Why there is no order book: no public one, not here yet, the exchange refuses, too many are followed. */
export type DepthState = 'none' | 'wait' | 'refused' | 'full';

/** An order book, put together in steps of price; docs/API.md. */
export interface WSDepthMsg {
  type: 'depth';
  symbol: string;
  exchange?: string;
  state?: DepthState;
  step?: number;
  bid?: number;
  ask?: number;
  /** Price and size, the best first */
  bids?: Array<[number, number]>;
  asks?: Array<[number, number]>;
  /** First and last price of which all orders are known */
  low?: number;
  high?: number;
}

/** The best bid and ask of a symbol; with a `state` there are none. */
export interface WSTopMsg {
  type: 'top';
  symbol: string;
  state?: DepthState;
  bid?: number;
  ask?: number;
}

export interface WSErrorMsg {
  type: 'error';
  message: string;
  chart?: string;
}

/** A paper trading account changed; without `account` it was deleted. */
export interface WSPaperMsg {
  type: 'paper';
  id: string;
  account?: PaperAccount;
  events?: PaperEvent[];
}

export type ServerWSMessage =
  | WSPaperMsg
  | WSBarMsg
  | WSDepthMsg
  | WSTopMsg
  | WSQuotesMsg
  | WSIndicatorUpdateMsg
  | WSIndicatorErrorMsg
  | WSStateChangedMsg
  | WSDocChangedMsg
  | WSAlertFiredMsg
  | WSAlertLogMsg
  | WSAlertsChangedMsg
  | WSPongMsg
  | WSErrorMsg;
