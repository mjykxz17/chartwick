# Chartwick: architecture

How the parts are cut and what they expect of each other. Change an interface here together with the code.

## 0. Principles
- One module owns one thing; features talk through `core/` (events, commands, store) and never import each other's internals.
- Everything a user can trigger is a **command**; toolbar buttons, menus, hotkeys and the palette only run commands.
- Everything that changes the chart or drawings goes through the **undo stack**.
- Everything the user makes is stored on the **server** (state or docs store) and synced to other tabs over the WebSocket.
- First paint loads only: core, one chart, watchlist. Everything else (`import()`): editor, dialogs, market pages, tester.
- All user-visible text goes through `t()` with `en` and `zh` in the feature's own message file.
- No UI framework. Plain TypeScript + DOM helpers from `ui/`. No inline event handlers, no inline `<script>`, no `eval`
  (CSP is `script-src 'self'`). Text from the network or the user enters the DOM with `textContent`, never `innerHTML`.

## 1. Front-end layout (`web/src`)
```
main.ts                 boot only: auth check → workspace
app/        boot.ts, features.ts (what is registered at the start), later.ts (what comes after the first bars), complete.ts,
            shell.ts, topbar.ts, dock.ts, panel-menu.ts (right and bottom panels), statusbar.ts,
            slots.ts (left toolbar), session.ts, account.ts (signing out, password), breaks.ts, search.ts (symbol search and command palette), search-places.ts (limited to an exchange or a source), shortcuts.ts, look.ts (theme, language)
core/       events.ts  commands.ts  contextmenu.ts  hotkeys.ts  undo.ts  store.ts  docs.ts  i18n.ts  equal.ts  format.ts  time.ts
net/        api.ts  ws.ts  pulse.ts  market.ts (the tab's one socket)  types.ts (wire types only)
ui/         dom.ts  dialog.ts  settings-dialog.ts (fetched by `settingsDialog()` of dialog.ts)  menu.ts  contextmenu.ts (mouse, long press)  context-view.ts (shows them; Menu key)  popover.ts  tabs.ts  form.ts  colorpicker.ts  toast.ts  icons.ts  table.ts  splitter.ts
chart/      controller.ts  target.ts (what lies under a point)  menus.ts  data.ts  timemap.ts  panes.ts  settings.ts  theme.ts  legend.ts  plugins.ts
            types/  (one file per chart type)   transforms/ (heikin-ashi, renko, …)   plugins/ (countdown, price lines, compare, events, …)
layout/     grid.ts (1–16 cells)  workspace.ts (load/save/sync)  edits.ts (what the user changes)
drawing/    model.ts registry.ts manager.ts geometry.ts hittest.ts render.ts toolbar.ts settings.ts objecttree.ts tools/*.ts
indicators/ manager.ts data.ts render.ts layer.ts draw/ catalog.ts settings.ts templates.ts native/
panels/     registry.ts + one folder per panel (watchlist, alerts, details, news, objecttree, datawindow, …)
features/   replay/ paper/ tester/ pine/ screener/ heatmap/ calendar/ … (each lazy loaded, each registers commands + panels)
styles/     tokens.css base.css + one css per module, imported by that module
```
Rule of thumb: ≤ 500 lines per file.

## 2. Core contracts
```ts
// core/events.ts
export class Emitter<M extends object> { on<K extends keyof M>(k: K, fn: (v: M[K]) => void): Unsub; emit<K extends keyof M>(k: K, v: M[K]): void; clear(): void }

// core/commands.ts
export interface Command { id: string;                       // 'chart.type.renko', 'drawing.tool.trendline'
  title: string;                                             // i18n key
  category: 'chart'|'drawing'|'indicator'|'layout'|'alert'|'panel'|'replay'|'trade'|'file'|'view'|'help';
  icon?: string; keys?: string[];                            // 'Alt+T', 'Mod+Z', '.' (Mod = Ctrl or Cmd)
  when?: () => boolean; checked?: () => boolean; hidden?: boolean; run(arg?: unknown): void | Promise<void> }
export const commands: { register(c: Command | Command[]): Unsub; run(id: string, arg?: unknown): void; get(id): Command|undefined; list(): Command[] }

// core/undo.ts        one stack per layout; entries hold both directions
export interface UndoEntry { label: string; undo(): void; redo(): void; mergeKey?: string }  // same mergeKey within 500 ms collapses
export class UndoStack { push(e: UndoEntry): void; undo(): void; redo(): void; group(label: string, fn: () => void): void; canUndo; canRedo; events }

// core/docs.ts        typed client of the server document store (section 4)
export interface Doc<T> { id: string; rev: number; updatedAt: number; data: T }
export class DocStore { list<T>(kind): Promise<Doc<T>[]>; get<T>(kind, id): Promise<Doc<T>|null>;
  put<T>(kind, id, data: T, opts?: { debounceMs?: number }): Promise<Doc<T>>;        // coalesces; retries once on 409 with merge()
  del(kind, id): Promise<void>; onChange(kind, fn: (id: string, rev: number, remote: boolean) => void): Unsub }

// core/store.ts       user state (watchlists, prefs, active layout); immutable updates, debounced save, remote sync
export const store: { get(): AppState; update(fn: (s: AppState) => void): void; subscribe(sel, fn): Unsub }
export const prefs: { get<T>(key: string, dflt: T): T; set(key: string, v: unknown): void; on(key, fn): Unsub }  // free-form, server-side

// core/i18n.ts
export function t(key: string, vars?: Record<string, string|number>): string; export function addMessages(m: { en: Record<string,string>; zh: Record<string,string> }): void
```

## 3. Chart contracts
```ts
// chart/controller.ts — one instance per cell; owns one Lightweight Charts instance
export interface ChartCellState { id: string; symbol: string; tf: string; type: ChartTypeId; typeOptions?: Record<string, unknown>;
  session?: 'rth'|'eth'; settings?: Partial<ChartSettings>; scale?: ScaleState; compares?: CompareState[]; indicators: IndicatorInstance[]; range?: {from:number;to:number} }
export class ChartController {
  readonly id: string; readonly root: HTMLElement; readonly lwc: IChartApi; readonly events: Emitter<ChartEvents>;
  readonly data: ChartData;      // source bars + display bars (after the chart-type transform); load older / newer, live updates, cut-off for replay
  readonly time: TimeMap;        // unix sec ⇄ logical index ⇄ x, also beyond the last bar
  readonly panes: PaneManager;   // stable pane ids ('main', 'ind:<key>'), price ⇄ y per pane, anchor series per pane
  readonly settings: SettingsHandle; info: SymbolInfo | null;
  mainSeries(): AnySeries;
  setSymbol(s: string): Promise<void>; setTF(tf: string): Promise<void>; setType(t: ChartTypeId, opts?): void;
  goTo(sec: number): Promise<void>; setVisibleTimeRange(from: number, to: number): Promise<void>;
  use(plugin: ChartPlugin): Unsub; snapshot(): ChartCellState; destroy(): void }
export interface ChartEvents { bars: {reason:'load'|'older'|'live'|'type'|'replay'}; symbol: string; tf: string; crosshair: CrosshairInfo|null; range: {from:number;to:number}; settings: void; theme: void; click: PointerInfo; dblclick: PointerInfo; contextmenu: PointerInfo; panes: void; state: void }
export interface ChartPlugin { id: string; attach(c: ChartController): void | Unsub }
// chart/types/*.ts
export interface ChartTypeDef { id: ChartTypeId; title: string; icon: string; group: number;
  transform?(src: Bar[], opts, ctx: { tickSize: number; atr(n: number): number }): DisplayBar[];   // Renko, Kagi, … ; DisplayBar keeps srcFrom/srcTo times
  incremental?: …; create(c: ChartController): MainSeriesHandle; options: OptionSpec[] }
```
- **Synthetic time**: price-based types can make several bars from one source bar. Lightweight Charts needs strictly
  ascending unique times, so display bar time = source time + k seconds (k small); `TimeMap.label(t)` maps back for the axis,
  crosshair and drawings. Drawings always store real source times.
- **TimeMap** interpolates between bars. Outside of them, before the first loaded and after the last, it counts the bars there would be by the
  hours of the market (`openings.ts`, set by the drawings: nights, weekends, holidays, short days, sessions of futures), so a line has the same slope before and after its
  bars are there. Without known hours it counts by the median distance of recent bars. `server/internal/alerts/openings.go` counts the same way:
  an alert on a line and the line on the chart say the same price; both are tested with one set of dates.
- Replay (`features/replay`): `c.replay` is a `ReplayGate`; `time` is the present. `ChartData` holds nothing that opens then or later
  (`setCutoff`), `BarLoader` does not ask for it nor subscribe, and the replay brings the next bars through `data.applyLive`, so that
  chart types, indicators and plugins treat them as live ones. Whoever fetches something for a chart by himself must end at
  `c.replay.time`; whoever shows live prices on a chart must not while `c.replay` is set. Compared symbols
  do load up to today; `CompareView.barAt` and `last` only give bars that have ended by then, and event marks and labels ask `c.replay` too.

### Plugins as built (`web/src/chart`)
```ts
registerChartPlugin(() => new MyPlugin());        // every chart gets one, also those on screen; or controller.use(plugin) for one chart
interface ChartPlugin { id; attach(c: ChartController): void | Unsub; snapshot?(): Partial<ChartCellState> }

c.panes.attachPrimitive(paneId, primitive): Unsub  // survives series and chart-type changes; pane ids: MAIN = 'main', 'ind:<key>'
c.panes.rects(): {id, left, top, width, height}[]   // relative to c.root
c.panes.priceToY(pane, price) / yToPrice(pane, y)   // y inside the pane; null while the pane has no scale
c.time.timeToX(sec) / xToTime(x) / snapX(x)         // source time, also beyond the last bar

c.pointer.use(handler, { order }): Unsub            // smaller order is asked first: active tool 0, drawings 10, lines 20, others 50
interface PointerHandler { clicks?; down?(p, ev): boolean /* true = whole gesture is mine, the chart does not see it */;
  move?; up?; cancel?; hover?(p | null): string | null /* cursor */; menu?(p): boolean /* true = right click used up, no menu */ }
c.addHitTester({ order: HIT.drawing, test(p) => Hit | null }): Unsub   // decides menu target, cursor and double click
interface Hit { target: MenuTarget; ids?; data?; title?; cursor?; open? /* command run on double click */ }
c.undo.push({ label, undo, redo })                  // one stack per workspace; cleared when charts are destroyed
```
- Hit testers feed the context menu: a drawing answers `{target: 'drawing', ids: [id]}` (several selected: `'drawings'`), and
  `contextMenus.register('drawing', provider)` supplies the items. `p.touch` asks for a wider tolerance.
- Buttons laid over the canvas carry `data-over-chart`; pointer handlers do not see their events.
- Left toolbar: `leftToolbar.register({id, order, create(host)})` in `app/slots.ts`; it takes no room while empty
  (`expected` keeps the room free until the tools have loaded).
- Object tree: `panels.register({id: 'objects', area: 'right', …})` in `panels/registry.ts`; the basic one lists series and
  indicators and is extended with `objectTree.addSource(...)`.

- **Second scales**: Lightweight Charts draws at most two price scales a pane, one per side; further series go on hidden overlay scales
  ("no scale"). `c.scales.second('main')` names the second one and every `ScaleControl` method takes either name.
- **Further scales** (`chart/axes/`): `axis: 'right2'…'right4' | 'left2'…'left4'` beside `scale: 'none'` of a compared symbol or an indicator gives its hidden
  scale an axis of ours (`main@right2`; series with the same `axis` in a pane share it). The library keeps range and series, `Strip` paints the numbers on one
  canvas per edge, in room that `ScaleControl.setRoom` makes with `minimumWidth`. It paints from `updateAllViews`, only while there is such a scale: a chart
  without one pays nothing. The library takes a range from outside only in the normal mode, so its axis is dragged there only. A version that does not know
  `axis` shows the series without a scale. What offers something at a price asks `onMainScale(x)` first: the other scales have the numbers of something else.
  A plugin with series there says so with `c.scales.claimSecond(owner, list)`; the other side's axis shows while anything is on it.
- **Panes several features use**: `c.panes.claim(owner, { panes, anchor? })`, then `c.panes.prune()` after removing a series; a pane goes when
  nobody claims it.
- **Compared symbols** (`chart/compare/`): `comparesOf(c)`; bars are matched to the main series by time, daily and longer ones by date.
- **Hours** (`chart/sessions.ts`): `clockOf(c.info)` knows trading days, pre/post market, US holidays and short days, and when a bar ends.
  `hours.calendar` of the symbol says whose holidays: shares and US indices, the VIX, the CME's futures. The server has the same rules (`Calendar.Cut` in
  `market/uscalendar.go`: alerts, paper trading, statistics, portfolios), and `server/internal/alerts/testdata/hours.json` holds both to the same 31 moments.
  The holidays are those of the year: `upstream/work/market/testdata/nyse-closed.txt` holds both to every weekday since 1928.
  On a short day whose last minute is not known (futures) a window has a `sure` end before its `to`: no countdown then, only "holiday hours".
- **Months of a future** (`chart/futures.ts`, `market/backup_contracts.go`): `CME:NQ2!` is the month after the one `CME:NQ` had at the end of the day before, so that no bar
  changes once it was shown. `Backup.Rolls` finds the days by comparing a continuous series with the single contracts.
- **Event marks** (`chart/events/`): `eventSources.add({ id, load(symbol, signal) })` puts letters on the time axis. News and the economic
  calendar register here; a kind without a switch in `events.*` is always shown.
- **Marks that would cover each other** (`chart/events/bunch.ts`) become a number, whose click opens the list and whose menu (`chart.marks`) has that of each mark as a submenu.
  `bunchMarks` is for the time axis, `bunchStood` for arrows at the bars (fills, orders of a strategy). Who has such marks answers `bunchTarget(items, n)` in his hit tester and
  gives a `BunchItem` for each. The sections `look` and `settings` are taken as the same for all of them and stand once.

### Chart types and transforms as built (`web/src/chart/types`, `web/src/chart/transforms`)
```ts
interface ChartTypeDef { id; title; icon; group; defaults: Values; options: OptionSpec[];
  transform?(options): Transform;            // source bars → display bars; without it both are the same
  create(c): MainSeriesHandle;
  ownVolume?: boolean;                       // the volume columns stay away
  readable?: number }                        // px per bar to zoom to when the user chooses it; leaving it zooms back
interface Transform { (src, ctx: TransformContext): DisplayBar[]; detail?(): string /* legend */; kept?(): number }
interface TransformContext { tickSize; atr(n); fresh: boolean /* other bars or options: forget everything */; session(sec): number }
```
- `kept()` says how many display bars are the same as after the last call, so a tick costs the same however long the history is.
  Price-based types are written as a `Machine` (`transforms/incremental.ts`): `step` takes a finished source bar in, `open`
  shows what is forming; the newest source bar is replayed on a copy with every tick.
- The time of an element is that of the first source bar in it. It does not move while the element forms. `DisplayBar.ghost`
  marks a projection, `last` the present price where it is not the close.
- Box sizes are chosen once per load, not per tick. The other choices are in the header of each transform.

### Profiles (`web/src/chart/profile`, import from `profile/index.ts`)
```ts
computeProfile(bars, { rows? | rowSize?, valueArea? }): Profile | null      // null: no volume
drawProfile(ctx, profile, rect: ProfileRect, style: ProfileStyle)           // bitmap context, lengths in CSS px + hpr/vpr
developing(bars, opts, everySeconds): { time, poc, vah, val }[]
computeAvwap(bars, anchorTime, { source? }): { start, points: { time, value, dev }[], timeOnly }; avwapBand(point, times, mode)
const { source, release } = useBarSource(chart);                            // one per chart, shared
source.get(from, to): { bars, tf, loading }; source.onChange(fn); source.problem()   // problem: i18n key, '' when there is volume
```
- `source.get` gives the finest interval that covers the span with about 6,000 bars at most, the chart's own bars until those
  have come (`loading`), live volume on top, and nothing after the replay position. Ask again after `onChange`.
- Volume is spread evenly over a bar's low–high. `ProfileBar.buy` is what was bought where the source tells (Binance). Elsewhere it is an **estimate**, and the footprint says so on the chart:
  a bar counts as bought when it closed at or above its open; in a footprint one that closed at its open goes by the close before (`directions`).
- A footprint is made of minutes up to days and of hours above (`insideSizes`), as `request.footprint` and the alerts are. What the three must give is one table,
  `upstream/work/pine/testdata/footprint.json` (`python3 -I footprint.py > footprint.json` there).

- **Sessions of one's own** (`day-sessions.ts`): `parts` = `apart` (a `LayerItem` for each opening of a session) or `together` (one, `blockColors` says whose each
  block is). A session counts to the trading day it opened in. The bars are asked for a day more on both sides and cut by `runsOf`. `LayerItem.period` is the day it belongs
  to, `from`/`to` are its own bars.
- **Levels that go on** (`lines.ts`): `Touches` remembers for each level how far it has looked for a bar that trades there; live bars only add to it. `placeLabels` puts
  names at the ends of the lines, the newest profile first, and leaves out what has no room.
- **Alerts** on levels: `alert-spec.ts` turns the options of a profile into the `inputs` of a side `level`. `server/internal/profile` works the same levels out in Go;
  `levels.test.ts` writes `testdata/levels.json` from what the chart draws (`npx vitest run -u levels`), and both sides are tested with it: **change a rule on one side and the other test
  fails**. `server/internal/alerts/levels.go` gets the bars, on a row of their own beside those the price is judged on.

### What a script draws (`web/src/indicators`)

- `data.ts` holds a run's result and merges live updates into it (rules in docs/API.md); `styles.ts` puts the user's choices of the style tab on it;
  `bar-colors.ts` gives `barcolor()` to the main series.
- `render.ts` (IndicatorView) owns invisible line series, one per plot, for the price scale, labels and autoscale. A `Layer` (`layer.ts`, a series primitive)
  paints the plots and drawings of an indicator on canvas with `draw/*.ts`: only what is in view, in the order `explicit_plot_zorder` and `behind_chart` ask for. Tables have a layer of their
  own, placed in the pane. `areaAt` finds what has a tooltip under the pointer, or the cell of a table: a table is a target of its own (`script.table`).
  A table is laid out once per run and size; a large one is kept as a picture, as its layer is drawn with every move of the pointer.
- `manager.ts` runs and subscribes, `manager-edits.ts` makes each change one step that can be undone, and `edits.ts`, which comes with the later part, has the changes themselves. Indicators whose source is a plot of another one run after it
  (`sources.ts` keeps rings out). A source can also be a price of another symbol (key `symbol:…`): a small script with `request.security` stands in for it. Alerts are
  not offered on indicators with such sources or a longer interval (`isPlain`), as the server judges them on prices; scripts that read the visible range run again 400 ms after the view has moved.

### What a script writes (`web/src/features/output`)

- `IndicatorInstance.tables: 'below'` takes the tables of an indicator off the chart into the panel “Script output”; hidden is the switch of the style tab. `m.setTables(key, place)` changes both.
- In the first bundles: `commands.ts` (`output.*`), `menus.ts` (`script.table` on the chart, `script.output` and `script.tab` in the panel), `source.ts` (which scripts of a chart have written what). The panel loads when it is opened.
- `model.ts` is free of the DOM: a table as rows with titles and heads, the numbers in it, sorting, CSV. `table-view.ts` puts new values into the cells that are there,
  so text can be marked; while some is marked the panel waits. After a drawing that took long it rests, at most a second.
- The log is `features/pine/log-view.ts`, the same in the editor's console and in the panel. Its commands take the log in `arg.log`, else that of the editor.

### Pine editor (`web/src/features/pine`)

- First bundle: `commands.ts`, `menus.ts`, `host.ts` (what commands need of the editor; `pineHost.ready()` waits for it), `drafts.ts`, `starters.ts`. All else loads with the panel.
- `panel.ts` joins the parts: `editor.ts` (CodeMirror), `drawer.ts` (problems, console, profiler), `reference-panel.ts`, `history.ts`, `open-dialog.ts`. `lang/` is free of the DOM and
  of CodeMirror's view: tokens, formatter, converter, scanner of names, line difference.
- Keys pressed in the panel do not reach the chart's shortcuts. The text in the editor is kept in the browser (`chartwick.pine.draft`) until it is saved.
- The panel is `movable` (`panels.move`): right, bottom, floating or filling the window. The address `#pine` opens the app with the editor filling the window.

- Names (`names.ts`): `m.label(key)` is "EMA 9" for legend, lists and menus, `m.title(key)` the full name for sentences and dialogs. `tint.ts` gives one more of a
  kind, and a single line of the library (or the middle one of bands) beside one of its colour, another main colour when its first values are there, as part of the step that added it (`Step.after`).
- Settings: `indicatorForm()` (`settings-form.ts`; `native/settings.ts` for native ones) says what there is to set and how values become an instance; `settings.ts`
  shows it as a dialog with OK, `settings-panel.ts` as a panel at the right that follows the selection. `docked.ts` knows which of the two the device wants
  (`localStorage` `chartwick.indicatorSettings`; a phone always has the dialog) and registers the panel only then. The panel changes through `m.session(key)`: one step of undo until something else is done.
- `library-names.ts` gives the inputs of the library their Chinese names out of `library-zh.json` (by the English text, or `id/text` where one script means something else by it), fetched with the first settings in Chinese. A new input needs its line there: `TestInputsHaveChineseNames`.
  `plot-names.ts` does the same for plots, levels, areas and alert conditions out of `plots-zh.json`, fetched when the first such name is to be shown (`plotNames` tells then); `TestPlotsHaveChineseNames`.
  Only what is shown goes through `plotName`: alerts, placeholders, CSV files and stored settings have the script's own names.

### Native indicators (`web/src/indicators/native`)
An `IndicatorInstance` whose `id` begins with `native:` is computed in the browser: the server neither runs nor watches it,
so it has no source, no alerts and no pane of its own. `inputs` holds the options that differ from the defaults.
```ts
registerNative({ id: 'native:vrvp', name /* i18n */, alias, defaults, tabs: SettingsTab[], initial?(c), detail(values), create(c, host): NativeView })
interface NativeView { tf; loading; problem(): string; hit(p); legend(index); restyle(); destroy() }
```
Everything else (list, order, hiding, copy, undo, layouts, object tree) is the `IndicatorManager`'s, as for scripts.
`manager.setOptions(key, patch)` changes options as one undo step.

### Paper trading (`web/src/features/paper`, `server/internal/paper`)
- The server does all the matching; the page only shows accounts. `paper` (`service.ts`) keeps them, fed by the `paper` message;
  `paper.forChart(c)` is the account a chart trades with: that of the replay while `c.replay` is set, otherwise the chosen one.
- In a replay the page sends the bars it goes through (`replay.ts`); orders are filled by those only. `replay.guard` is asked before
  the replay goes back or ends.
- For other features: `commands.run('paper.at', {chart, price, side})` places the order that waits at a price, `paper.order`
  opens the ticket (`{side, type, limit, stop, …}`), and `paper.fromPosition` takes `{side: 'long' | 'short', entry, stop, target, qty}`.
- On a chart in another currency (`market.ts`) orders go to the market itself, in its own money: `toMarket` turns a height of the chart into a price of the
  market at the rate of now, `rateOf` the other way for the lines, which move with the rate. In a replay the expression itself is traded, for its bars fill the orders.
- A pair of entries (`pairs.go`) is two orders without a `Role` with one `Group`, which a fill cancels the rest of, as it does with the exits of a position. `second.ts` is
  the part of the ticket for the other one, `pairAt` makes both from a point of the chart (`paper.pair`).
- Dividends (`dividends.go`): each look tells the unpaid ones anew from the events, so a corrected day costs nothing; what is booked is known by the list `payouts` and by the
  journal, which older versions keep. What was held on the ex-date is the position of now less the fills and splits since. `check/dividends.py` works made-up accounts out independently.
- `paper.hide` takes lines and arrows off all charts; what is ordered next shows them again.
- Menus: groups in `chart.*`, and `positionLine`, `orderLine`, `execution`, `paper.row`, `paper.header`, `paper.account`. The lines are DOM labels
  placed by a series primitive; their hit tester answers before drawings.
- `commands.forbid((id, arg) => boolean)` switches commands off for a time: a replay does it to alerts of its charts.

### Depth ladder (`web/src/features/depth`, `server/internal/hub/depth.go`)
- For symbols whose exchange gives its order book to everybody: the coins. `provider.DepthProvider` says which; the panel says for the others why there is none.
- One connection per symbol for all pages, only while a page shows the panel (`sub_depth`). The hub puts the levels into rows of the step a page asks for.
- After a break the book is gone until a new one is there, and so are prices beyond what the exchange tells: they are marked as unknown, not as empty.
- Orders go through `quick` and `ask` of paper trading. Menus: `depth.row`, `depth.head`; an own order in a row has `orderLine`.

### Drawings
```ts
export interface Anchor { t: number; p: number }                       // unix sec (source time), price in the pane's scale
export interface Drawing { id: string; tool: string; pane: string; points: Anchor[]; style: Record<string, unknown>; text?: string;
  locked?: boolean; hidden?: boolean; name?: string; group?: string; z: number; visibility?: IntervalVisibility; sync?: 'none'|'layout'|'global'; createdAt: number }
export interface ToolDef { id: string; title: string; icon: string; group: ToolGroupId; keys?: string[];
  points: number | 'path' | 'freehand';                                // clicks needed; 'path' ends on double click / Enter
  defaults: Record<string, unknown>; props: OptionSpec[];              // drives the settings dialog, quick toolbar and templates
  constrain?(pts: Anchor[], i: number, ctx: GeoCtx, shift: boolean): Anchor[];
  geometry(d: Drawing, ctx: GeoCtx): Shape[];                          // pure; screen-space primitives (line, ray, poly, arc, rect, text, path, fill)
  stats?(d: Drawing, ctx: GeoCtx): string[] }
```
- A tool is data + one pure `geometry()` function. Rendering, hit testing, handles, dragging, magnet, selection, undo, clone,
  templates, visibility, persistence are generic and live in `drawing/`. A new tool = one entry, no new event code.
- Rendering: one series primitive per pane; hit testing from the same `Shape[]`.
- Stored in docs kind `drawings`, id = `<layoutId>~<symbol>` (`global~<symbol>` for sync = global).
- Nothing drawn is lost while something loads. What is pasted before the bars of a new symbol are there waits in `arrival.ts` and is put down with them; where the
  chart goes on to another symbol it says so. A document that could not be read is read again, and what is drawn meanwhile is merged into it. What the
  server did not take goes the way of all documents (`core/docs-later.ts`, see "What the server could not take"); `base` tells there which drawings the
  server had, so that none comes back that others have removed. Undo changes only what is still as it was left: what another tab or device has changed since stays.
- A figure that counts from a time (anchored VWAP, regression, volume of a range, outcome of a position) asks `lacking(ctx, t)` first: bars not loaded yet are fetched
  (`older-bars.ts`, at most 10,000), and until then, or where there are more, the drawing says so instead of a wrong figure.
- `drawing.copyLayout` and `drawing.copyCell` (hidden commands, called by `layout/commands.ts`) take drawings along when a layout or a chart is copied.
- Volume by price (`tools/profile.ts`) counts with `chart/profile/engine.ts`, as the indicators do. `ctx.volume` (one per chart) gives the finest bars the
  server has for a range with at most 6,000 of them, coarser ones where those do not go back that far, and the chart's own while a drawing is dragged (it asks
  for better ones once it has stood still for 250 ms). A tool that computes something keeps it by `ctx.version` and answers `[]` first when it is out of sight.
- What belongs to one drawing and to no template (legs of an option, a typed volatility) is in `data`; `inputs(d, ctx)` puts it into the settings, `settle` puts
  it right after a move, `readout(d, ctx, at)` says something of the place under the pointer. `ctx.market` counts trading days (`trading-days.ts`).
- `mainOnly` tools are not made in the panes of indicators; `levels(d, ctx)` are prices by name, each to be copied or to get an alert.

### Context menus
Everything a right click, a long press (500 ms), `Shift+F10` or the menu key opens goes through one registry. A menu entry runs a command
with an argument; there is no other way to give it behaviour.
```ts
contextMenus.register('chart.empty', (x) => [            // or a list of targets; several features add to one menu
  { id: 'price', order: 20, items: [                      // sections with the same id become one, sorted by order, separated by lines
    x.price !== undefined && { command: 'price.copy', arg: { chart: x.chart, price: x.price }, label: 'menu.copyPrice', vars: {…} },
    { label: 'menu.scale', submenu: [ {command: …}, 'separator', … ] } ] } ])
menuTarget(el, () => ({ target: 'watchlist.row', ids: [symbol], data, title }))   // what a DOM element is about; the innermost wins
c.addHitTester({ order: HIT.drawing, test: (p) => ({ target: 'drawing', ids }) })  // what a point of the chart is about
contextMenus.sections(ctx)                               // the same sections for another place, e.g. the object tree
```
- **Adding a provider**: register the commands, then the provider, both in the feature's `registerXxx()`; return an unsubscribe that
  undoes both. The label is an i18n key; `checked`, `disabled` (`when`) and the shortcut come from the command, called with the entry's
  `arg`. An entry whose command does not exist is left out, and a section or submenu without entries disappears.
- `MenuContext` carries the chart, pane, exact price (rounded to the tick) and time under the pointer. For a new kind of object add its
  name to `MenuTarget`.
- Section orders in use: reset scale 5 · view, symbol, open 10 · price 20 · alert, trade 30 · clipboard, place 40 · watchlist 45 · objects 50 ·
  look 60 · cell 65 · pane 70 · copy 75 · template, about 80 · remove 90 · settings 100.
- **The long menus** (chart, indicator's pane, price axis, drawings, a row, the head and a column's head of the watchlist): `chart/menu-shape.ts` puts what the
  features offer into places, through `contextMenus.shape(target, fn)`. An entry not named there goes to the submenu "More"; name it there
  when it belongs elsewhere. Every menu has to fit into 700 px (`contextmenu-size`, `contextmenu-everywhere`). Of a tool's own entries
  (`menu` of its definition and what `special()` adds) more than three go to "Of this tool"; the first and the prices of its levels stay. Specs find an entry at any depth with `pick()` of `menus.mjs`.
- **By touch** five menus have a shape of their own (`*_TOUCH` in `chart/menu-shape.ts`): what is done most first, and all of it on the screen of a phone.
  A sheet can hold entries side by side (`{ tiles: [...] }` in `ui/menu.ts`). A submenu takes the place of its menu there, and Back and Escape undo that
  level first (`levels` and `up` of an overlay, `ui/overlay.ts`). A mode that Back should leave adds itself to `backSteps` (`ui/back.ts`).
- **The bars** (`app/bars.ts`, `app/bar-menus.ts`): each button has `data-part`; `barParts()` finds the part under the pointer, also a
  disabled one, and hides what `prefs['bars.top' | 'bars.status']` lists. A new button needs a `data-part`, a line in `PARTS` and, if it
  has entries of its own, one in `ofPart()`.
- **Shortcuts in a menu are true**: `keysFor(arg)` of a command says whether its keys would do what this entry does (the chart's own symbol, the
  selected drawing); without it the first key is always shown. An entry that throws when asked is left out, the others stay.
- **Panels**: the head, the tab, the edge and every place of a panel without a menu of its own have `panel.tab`. A feature puts what can be done
  with its panel before that with `ownMenu(id, target, data)` (`panels/own-menu.ts`). The rail around the buttons is `panel.area`.
- **The menu key** is about what is selected (`selectedTarget(fn)` of `chart/target.ts`), else about the chart; in a dialog about the row with
  the focus; with a menu open it closes it. A `menuTarget` that opens something itself (the lists of the drawing tools) answers `'shown'`.
- **Every place has a menu**: `contextmenu-everywhere` asks for one on each kind of element of the page and of the panels, and fails where none
  comes, where one is taller than a window of 700 px, stands over an edge, or says the same twice. Only fields and links are left to the browser;
  titles and buttons of dialogs have none.
- A row inside an open menu can have a menu too: `about` of its `MenuEntry` says what it is about.
- A field with `data-own-menu` shows our menu until it is focused; then the browser's, for paste.
- Fields and links keep the browser's menu. An editor with a `menuTarget` of its own (Pine) shows ours for the mouse only.
- `contextmenu-zh` opens every menu in Chinese and fails on an entry without a Chinese text (names the user gave are listed there).
- **Spec**: `web/e2e/checks.mjs` says for every command id what clicking it has to change. `clickEvery` opens the menu, clicks every
  entry, compares and undoes; an entry without a check fails the spec.

### Watchlist
- **First screen** (`app/features.ts`): `panel.ts`, `rows.ts` (only lines near the visible ones are in the page), `live.ts` (quotes of what
  is on screen, 140 at most, asked for anew only when scrolling rests), `model.ts` (pure: the lines), `service.ts` (reading).
- **Later** (`app/later.ts`): `moves.ts` (pure: moves, where a drop goes); `edits.ts` is the only place that changes lists. Every change is one undo step that keeps the lists before and
  after; undoing does the way back again on what the lists are now, so what another device has changed since stays. `interact.ts` (choosing, keys) and `drag.ts` attach to the list
  through `watchView`; `lists-dialog.ts` loads on opening.
- A symbol is in a list once, so rows are named by their symbol. A first section with the name `''` holds the symbols above the first heading.
- **Two devices**: the server refuses a save that is based on an old state (`tag`, docs/API.md). `core/store.ts` then takes the stored state and
  `core/merge.ts` does on it what was done here: single symbols added, removed, moved, sections likewise. A save that found no connection is
  sent again by itself; until then it is also in `localStorage` (`core/unsaved.ts`), for a page that is closed meanwhile. Recent and favourite lists are `prefs` `watch.recent` and `watch.favorites`.
- **How it looks** is a `Look` (`view.ts`): columns, grid, lines, heads, and `finish` for what is beside the name. `panel.ts` has a plain one;
  `display.ts` brings that of the user (`settings.ts`, `prefs` `watch.view`: columns, widths, group, table or cards, parts of a row).
  Order by a column and groups by currency, type, industry or exchange are `arrange.ts` (pure): they change what is shown, never the list, so rows cannot
  be dragged meanwhile. The order lasts as long as the page and belongs to one list. The heading of such a group is the menu target `watchlist.group`;
  commands about a part of the list take `{section: -1, group}` for it.
- `columns.ts`: heads are dragged to another place or wider. `cols` is in the user's order when `ordered` is stored beside it; without it, as releases
  before wrote it, in that of `COLUMNS`. Those releases read `cols` in their order.
- **Between lists**: while rows are dragged, `shelf.ts` shows the other lists left of the panel; a drop adds (`edits.add`), with Shift it moves
  (`edits.transfer`, one step for both lists). `paste.ts` takes symbols out of any text: Ctrl+V, the menu, and the search with commas.
- Notes belong to `panels/notes`; a row only shows a mark and the hover card the text. `all.ts` is the list of all of them (`note.all`).
- `facts.ts` asks `GET /api/symbol?symbols=` for name, exchange, hours and delay of the rows in the page, in one request; it never makes the
  server ask a source. Volume is only shown where the quote brings it (`vol`).
- **Flags**: `prefs` `watch.flags`, colour → symbols. `watchlists.get('flag:red')` makes a list of them, and `edits` writes a change of such a
  list back as flags; it has no sections, labels or name of its own. The open one is `prefs` `watch.flagList`, so `activeWatchlist` always names
  a real list (the release before knows no other).
- **Files** (`transfer.ts`, `import-dialog.ts`): names are written with the exchange (`ticker` of `/api/symbol`) and read back by the server;
  what it does not know is listed before anything is imported.
- Texts needed for the first picture are in `messages.ts`, all others in `later-messages.ts`, `display-messages.ts`, `import-messages.ts`.

**Symbol details** (`panels/details/`), a panel and, on a desktop, a part below the watchlist (`below.ts`; whether and how high is kept per device).
`view.ts` follows the active chart and is loaded when first shown.
- A block (`block.ts`) gives its `body`, `source` and `date` from what `book.ts` knows of the symbol, or `'wait'`, `'failed'`, or null: then it is not there.
  A new one goes into `BLOCKS` (`settings.ts`) and the list in `blocks.ts`. It is drawn again only when something it has read changes; `tick` writes the live price into it.
- `c.item(el, () => ({label, value, price?, date?, tf?}))` makes an element a value: the menu `details.block` then copies it, sets an alert at its price, goes to its date.
- The figures come from `server/internal/stats` (`/api/stats…`), which reads the bars of the store and keeps nothing.
- One block is a `Room` (`room.ts`), in the panel and in the large view (`large.ts`, command `details.enlarge` `{symbol, block}`). There `c.large` is set and a
  block shows all it has, with its figures as a `sheet()`. The order of the blocks is `order` in `prefs` `details.view` (`orderOf` puts in what is newer);
  `order.ts` drags them by their titles. `oldNote(date)` marks figures older than 15 months.

### Figures of the economy (`server/internal/macro`)

- `Store.Figure(ctx, country, name)` serves `request.economic`: ten monthly figures of the US by the names scripts use, asked for when a script wants them, at
  most every six hours, and kept in `cache/macro/us.json`. Every value has the moment from which it counts, so that a past bar does not know it too early.
- What it has not, `economy.Figures` takes from the tables of all countries (below), by the names scripts use or by our own ids (`script.go`). Their
  offices do not say when a value was out: it counts from the time such figures are usually out, and not later than from when it was read.

### Market pages (`web/src/features/markets`, `server/internal/markets`)
- `commands.ts` is all that `app/later.ts` loads; `page.ts` comes with the first opening. The page is a child of `.shell` over the tools and the
  charts: the panels at the right stay and follow the stock that is chosen. Commands with an argument (`actions.ts`) and the menus (`menus.ts`)
  are registered only while the page is there.
- A tab is a `View` (`el`, `refresh`, `destroy`). The screener is `screener.ts` + `grid.ts` (asks for 100 rows at a time, keeps only the rows near
  the visible ones in the page) + `bar.ts`; the heatmap is one canvas (`heatmap.ts`), laid out by `treemap.ts` and coloured by `scale.ts`.
- What is asked for and shown is one `Screen` (`model.ts`, pure): `prefs` `markets.screen`, a saved one is a document of kind `screener`.
  `markets.heat` has the settings of the heatmap. Both are read with care: another version may have written them.
- Conditions and columns are found in `finder.ts` (a list with a search box; `find-item.ts` ranks): names and aliases of both languages in `find-words.ts`, whole conditions
  as typed (`price > ema50`) in `typed.ts`, both pure. `pins.ts`: screens as buttons (`prefs` `markets.pins`). `autosave.ts`: saves a changed screen by itself when chosen.
- The server filters, sorts and pages (`/api/markets/stocks`). It reads its sources only while somebody asks: `data.ts` asks once a minute, and
  only while the page can be seen.
- The pages show one of three markets: `market.now` (`market.ts`) has its columns, sets, screens and kinds. A view is made anew for another market;
  `screen`, `heat` and `floor` (`state.ts`) then read that market's own `prefs` (`markets.screen.funds`). `mt('key')` takes `key@funds` where there is one.
- On the server ETFs are a second `markets.Store` with the stocks' as its twin: they take turns at the same hosts and a refusal counts for both. Coins
  are a `CoinTable`, the pairs of the exchanges a `PairTable` (`pairs.go`, in memory only), the pools of decentralised exchanges a `PoolTable` (`pools.go`). All answer the same `Query`; `lists` sums a table up for the movers (`movers.ts`).
- A coin without a pair in dollars has the symbol `COIN:<id>`: `hasChart` is false and its menu has nothing that needs a chart.
- **Technical columns** (`technical.go`, figures in `internal/stats/figures.go`, page in `technical*.ts`): RSI to candlestick patterns come out of 640
  daily bars a stock, which `days_read.go` keeps in `cache/markets/days`, one file of 14 KB each (`days.go`), read only when a figure is worked out.
  The past is read once from a `DaySource` (Tencent, `days_web.go`): one stock every 20 s, the largest first, not within 10 s of a chart's request to
  the same host (`provider.UseOf`), and not for a day after any refusal. A stock it does not have, for it went to another exchange, comes from where
  the charts get theirs (`Elsewhere`), from its last break on. Each later day is put on from the table's own quotes, two hours after the
  close, as the volumes of some stocks lack up to a third of the day's before that (`allTraded`; the table is read once more then); a dividend shows in the quote's close before, and scales the days kept. What cannot be so explained, or a day that was missed, marks the
  stock: it has **no** values until its days have been read again. While a session runs the figures are of its bar so far, made of the quote.
  Nothing is read while nobody has looked at the table for 30 days.
- `breadth.go` counts the stocks by index and sector for each of the last 620 sessions out of those files (risers, new highs, share above the averages), in the goroutine that
  reads the days: once after a session, without a lock, kept in `days/breadth.json`. The running day comes from the figures of the table. The page shows a year of it
  (`features/markets/breadth.ts`); scripts read it by `request.economic` through `economy.Figures` (`market_breadth`).
- A new technical column: a field of `stats.Figures`, a line in `technicals` (`technical.go`), its kind, group and ranges in `technical.ts`, two texts;
  `technical.test.ts` fails while one is missing, and `scripts/check-figures.py` should work it out a second time. The bits and codes of the
  patterns (`stats.Patterns`) are stored in saved screens: add at the end, never change one.
- **Columns of company reports** (`fundamental.go`, `sheets.go`, page in `fundamental*.ts`): the last quarter, year and twelve months of each company, as
  `company.Statements.Latest` takes them from the page of its statements, so that table and page cannot differ. They come from one file of the SEC a company
  (`companyfacts`, streamed), not from the frames: those have no fourth quarter and the cash flow of few companies. Read one at a time, a company every 15 s, the
  largest first, only while somebody has looked at the table within 30 days; read again when the frames of the P/E show a newer quarter, after a split, or after
  40 days. A refusal stops it for a day. `cache/markets/sheets` has a file for each stock; 1,500 take 2.6 MB of memory. Opening the statements
  of a company that has been read teaches the table at once (`Store.Filed`).
- A new column of reports: a line in `families` or `valued`, its kind, group and ranges in `fundamental.ts`, two texts; `fundamental.test.ts` compares both sides.
- A condition on a value a stock does not have is not met; the reply counts such stocks (`unknown`) and the page says so.
- **Pine screener** (tab `pine`; `scan*.ts`, server `internal/indicators/scan*.go`): one script worked out for many symbols, `/api/scans`. The server gives
  every column of every symbol (each plot on the last two bars, each shape and alert as "how many bars ago"); conditions, order and columns are the
  page's (`scan-model.ts`, pure), so changing them asks nothing. `scan-state.ts` has the one `scanner` with the last result, which outlives the page, and
  `prefs` `markets.scan`: what is run over what, and per indicator its conditions, order and columns. A result is shown only while it is `current`: of the
  same script, inputs, stocks and interval as are set.
  The panel `scan` (`scan-panel.ts`) shows the same result beside or below the chart; both use one `scanner` and one `scanSetup`.
- The bars of a scan are the 640 days kept for the technical columns, with the day so far; weeks are made of them. So a scan of the largest stocks asks no
  source for anything. Only for symbols of a watchlist that are not in the table are days fetched, 100 at most, a second apart, none any more after three
  failures in a row. Bars within the day and figures of companies are not fetched for a scan: the script gets `na` and the page says so, or the scan
  ends when the script cannot go on without.
- One scan runs at a time, on one thread, with a rest as long as the run after each symbol: a quarter of the two processors. It waits while a strategy
  test runs, uses the engine's memory guard, and ends after 10 minutes of work, or 90 seconds after the last question about it.
- What can be screened by has `scan: true` in `/api/indicators`: no strategies, no libraries, nothing without a plot, shape or alert, nothing of the
  library that needs minutes, company figures or the visible range. `markets.scanWith` (`scan-entry.ts`) is the way in from menus.
- `markets.Facts(ctx, symbol)` gives market value, P/E, sector and industry of one stock to other packages.
- The tab `list` is the open watchlist as tables (`web/src/features/watchtable`, command `markets.list`): `model.ts` has the tables, a column being
  `{id, unit, needs, of(x)}` over what is known of a symbol (a cell of `undefined` is not known yet, `null` is that there is none). `feed.ts` reads it with
  the routes of the details, the visible rows first, then the first 150: three requests at a time for what the server makes itself, one for the strict
  sources. News is asked for the first 30 symbols. `prefs` `watch.wide` has the tab, the order of each table, what the rows stand
  under (`group`) and whether amounts are in dollars.
- P/E has one definition everywhere: price over the diluted earnings a share of the last four quarters (`priceEarnings` in `markets/earnings.go`;
  `panels/details/ratio.ts` divides by the price that is shown). Both numbers come together, from `Facts` or a row. The SEC's frames are read for
  all companies; where they do not fit, as after a split, `Facts` asks the company's own filings (`Config.PerShare`) and the reported quarters
  (`Config.Reported`) and keeps the answer for the table. What stands in is grey (`peFrom`), what is missing says why (`peWhy`).
- Splits: `events.Division` and `company/splits.go`. A figure filed before a split is divided by it; the numbers of shares in later filings tell a
  split from a spin-off.
- Predecessors: `events/predecessors.txt` has companies that file under a new number for the same business, checked by hand with the source of each;
  filings of the old number count until that day (`company/facts.go`, `events/sec.go`). `scripts/sec-predecessors.py` finds candidates by equal totals of assets.
- Statements: `company/page.go` lays the figures of `formulas.go` out by period; the large view of the block "Financials" draws them
  (`panels/details/statements.ts`, rows in `statement-rows.ts`, filings in `filings.ts`). An `Item` with `plots` gets "draw on the chart" in its menu.
- Figures of coins: `company/chain.go` asks DefiLlama and Coin Metrics at once, reads their answers as a stream into one series of days a figure (`Chain`), and keeps 12 coins in
  memory only. `places` says where the sources have a coin; nothing a page sends gets into an address. Scripts read it through `indicators.ChainSource`
  (`request.financial` with ids that begin with `COIN_`), the page through `Service.Network`; the block is `panels/details/chain.ts`.
- The closed US market: no free source has its overnight prices. `panels/details/futures.ts` works out in the page how far the ES or NQ future went since the last regular
  close, from bars of 15 minutes, for the index, its funds and its members; nothing across a change of the contract.
- Segments: `server/internal/segments` reads the XBRL file of one report as a stream (`instance.go`), finds the sets of parts that add up to the whole (`divide.go`, `parts.go`, `fitting.go`)
  and joins the reports into rows with breaks (`series.go`, `history.go`). Rows of two reports are joined only where they tell the same figures for the same period; what cannot
  be shown to be the same stays apart. `company/desk.go` reads the files for whoever looks and does the sums, one after another in one goroutine; an answer has what is there.
  Every part of it has a limit (`reader.go`, `divide.go`): the files are written by any company. The page is `panels/details/segments.ts` with
  its arithmetic in `segments-model.ts`; an `Item` with a `table` gets copy, CSV and picture in its menu (`tables.ts`), and one with a `filing` the way to the report.
  Only with `-sec-contact` / `CHARTWICK_SEC_CONTACT` (`Web.SetContact`), which goes to www.sec.gov in the User-Agent and nowhere else; `panels/details/offer.ts` keeps
  every way to it off the page until the server has said that it has segments.
- `lib:financials` draws any of these figures. The dialog, the search and the favourites offer it once for each (`indicators/offers.ts`) under ids like
  `lib:financials#Item=Net income`; `indicator.add` takes them apart. `figures.ts` must have the options of the script, which a test of the library compares.
- A value that is not known stays empty; the heatmap leaves such a stock out and says how many.

### Start page and overview of the world (`web/src/features/world`)
- The tabs `start` (shown the first time) and `world` of the market pages. `places.ts` has the fixed list of markets: only what `StaticInfo` knows and a
  source of the charts gives; each needs a name in both languages (`messages.ts`; a test looks).
- They ask for nothing of their own: prices come over the socket, earlier ones from `/api/stats` through the `feed` of the watchlist's tables, the lines
  from the bars of the charts. `valuesOf` (`model.ts`, pure) tells every change of a row by one price. A line is asked for after the figures of its
  row, so that one request to the source serves both. A market without a price is left out and named below the table.
- The start page is made of parts of others: `movers-cards.ts`, `passes` and the menus of the calendar (`today.ts`), `mergeNews` of the watchlist's
  table. `prefs` `markets.world` has the group and the order of the overview.
- The panel `calendar` at the right (`today-panel.ts`) shows `today.ts` or `reports.ts`, the reports of the companies in the lists; `prefs` `panel.calendar`.

### Calendars and yields (`web/src/features/calendar`, `web/src/features/yields`; `server/internal/calendar`, `server/internal/yields`)
- Both are tabs of the market pages (`features/markets/tabs.ts`, `CODE` in `page.ts`). `calendar/commands.ts` and `yields/commands.ts` are what
  `app/later.ts` loads: commands, reminders and the two sources of marks. The rest comes with the first opening.
- `calendar/view.ts` holds one `Sheet` at a time (`parts.ts`): `economic.ts`, `companies.ts` (reports and splits of the watchlists; `announced.ts` has the splits to come), `dividends.ts`,
  `listings.ts`, `forecasts.ts`. The last three draw with `company-row.ts` and ask through its `Feed`.
  A sheet has its tools for the bar, its rows, and `table()` for the clipboard and the CSV. Filters are `prefs` `calendar.view` (`state.ts`, read with
  care); `goal.set({part, at})` before `markets.view` says where the page begins.
- The source of the figures has Chinese names only. `names.ts` takes one apart (what it measures, how adjusted, compared with what) and gives the
  English one; a name it does not know stays as it is. `about.ts` explains the main ones in our own words and names the office where that is certain.
- A reminder is an ordinary alert at a time (`remind.ts`, `calendar.remind`): the same entry ticked again takes it back. What is known by its date only
  is reminded of at 9:00 in New York, before the exchange opens.
- **Marks** (`calendar/marks.ts`): sources `economic` and `news` of `chart/events`, off by default (`events.economic`, `events.news`) and asked for only
  when their switch is on (`EventSource.wanted`). An event may have a minute (`at`), which gives it its bar within a day; `join` makes one mark of
  several of a kind on a bar. Economic: the important ones of the symbol's country (both of a currency pair), three months back and four weeks on.
- Server: `internal/fetch` asks one host one thing at a time and rests after a 403 or 429. Its `Rows`, `Zip` and `Object` read tables, archives
  and JSON with limits for lines, cells, files and names, `Rests` is how long an office or one page of it is left alone (economy and yields). `internal/calendar` keeps months, dividends and companies as
  files in `cache/calendar`, reads only when somebody looks, reads a month again when a figure in it is due, and still shows what it has when the source
  refuses (`state`, `next`, `more`). `internal/yields` keeps a file for each year since 1990; those that are over are read once.
- `calendar.Lists` is what only some sources have (`lists.go`): `listings.go` (`listings.json`; `Service.Listed` gives the first day of a share, which the company profile shows), `announced.go`
  (`announced.json`; read on while nobody looks, `keepUp`), `outlook.go` (`forecasts.json`, a history of our own). `web_lists.go` asks and reads them. A text it cannot read is no refusal of the source.
- Policy rates: `economy/banks.go`, a line for each central bank; one that does not answer is in `Table.Missing` and keeps its older figures.
- Yields of six countries (`market.go`): each has its office, first year and terms. `yields/feed.ts` holds one country; the page has one or two of them (`yields.view`).
- A date of the next report that nobody announced is that of the same quarter a year ago plus 52 weeks; it is marked `guessed` and the page says so.

### News (`web/src/features/news`, `server/internal/news`)
- One list (`list.ts`) is the page `news` of the markets and the panel `news` at the right; each has its own flow in `prefs` `news.page` and `news.panel`
  (`state.ts`). A `Flow` (`flow.ts`) is all the filters say; the same names are read by Go (`news.Flow`), for saved ones that an alert is about. The symbol
  `chart` in it stands for the one of the chart: the page puts the real one in before it asks.
- Saved flows are documents `newsflow` (`flows.ts`: `{name, order, flow}`). Everything goes through commands with `on: 'page' | 'panel'`; without `on` they
  mean the page and open it. `commands.ts`, `menus.ts`, `notice.ts` come with `app/later.ts`, the list with the first opening.
- The switch "Tell me about new stories" (`notice.ts`) is an ordinary alert on an event without words: ticked again it is deleted.
- Server: `Service` keeps feeds in memory by market, symbol or filings and language, never on disk. Each host has a lane whose feeds are asked one after the
  other, the latest wanted first. Headlines of a symbol go through `company.Service.News`, so details, marks and news share one answer. `merge` (`same.go`)
  makes one story of several papers' copies. `watch.go` answers the alerts.
- `internal/happening` has the words between the alerts and the news: `alerts.Config.Events` is asked every 15 seconds and must not wait for a source.
  `EventRoom` (`Service.Room`) says before that for which alerts there are feeds: 150 of 300, the rest is for the pages. An alert without room, or whose
  sources are silent, has a problem in the list instead of `active`. Of two stories with one title and paper the later is another after 18 hours
  (`happening.Again`). Google is asked at most 300 times an hour (`company.mostHourly`), by alerts 120 (`news.MostGoogle`).
- **Alerts on companies** (`alerts/figures.go`, `figures_names.go`, `figures_file.go`; page `panels/alerts/company*.ts`): `alerts.Config.Companies` (`app/figures.go`) tells what a stock is worth
  at a price (`markets.Store.Worth`) and its last reports (`calendar.Known`, and the statements for the revenue), and must not wait for a source. A clock of 30 seconds judges
  each stock at most every five minutes. The stocks of such alerts are followed (`markets/follow.go`): their statements are read in the same queue as those of the table, one
  company every 15 s, once a day after a report until it is filed; stocks beyond the table get a batched quote a day for what a P/E needs. A new figure of the screener
  needs a line in `figureNames` too; `app/figures_test.go` compares them. `company-menu.ts` adds the entries to the menus on stocks and figures: what a menu is about says its `column`.

### Economies of the world (`web/src/features/economy`, `server/internal/economy`)
- The second page of the tab "World" (`features/world/switch.ts` has both names), so that the bar of the markets stays as long as it was. Also opened by
  `economy.open {view, id, code, add}` and `economy.country`, which the menus of the calendar and of the yields use.
- Server: `indicators.go` is the list of all figures with office and code. `Store` reads one table at a time, all countries and years in one answer, when
  somebody looks at it, keeps it as `cache/economy/<id>.json`, and still gives the old one while an office rests. A period nobody published is null.
- Page: `state.ts` keeps the choice in the synced preference `economy.view`. `view.ts` holds one part at a time (`room.ts` has the interface): `map-part.ts`,
  `table-part.ts`, `country-part.ts`. `Figures` (`model.ts`) answers what the parts ask: value in a period, rank, best period, steps of the legend.
- **Map**: `scripts/world-map.py` makes `world.json` (12,000 points, 35 kB gzip, a chunk of its own that loads with the first map), `places.ts` and the codes of the
  server from Natural Earth. A border is one line which both countries use. `shapes.ts` projects it to Equal Earth, on which countries are as large as they are;
  `map.ts` draws on a canvas, with a dot for a country too small to see and hatching where there is no figure.
- Colours are the tokens `--ec-*` in `economy.css`: seven steps of one blue, or six of red and blue around zero for the figures in `SIGNED`. They were
  checked for the colour-blind, in dark and light; the list and the tip say the same in words.
- `chart.ts` puts a figure on the chart with the script `world_economy`; a test of the server holds the names of both together.
- `bank-words.ts` has what each of the twelve central banks asks to be said beside its figures. It is shown for the banks whose figures are there, and for no other: `words.ts` on the pages,
  `wordsText` in their pictures, `chart-words.ts` (`BankWordsPlugin`) at the bottom of a pane, drawn, so that the picture of the chart has it: for any script, by `banks` of its result.

### Options (`web/src/features/options`, `server/internal/options`)
- A tab of the market pages like the yields. `view.ts` holds one `Part` at a time (`part.ts`): `chain.ts`, `smile.ts` (volatility by strike and by
  expiry), `payoff.ts` with `legs.ts`. `state.ts` keeps the look and the legs on paper in the browser's storage, not in the synced state.
- `model.ts` is Black, Scholes and Merton: value, greeks, implied volatility, and what several legs make. Its tests compare it with a sum over all
  outcomes, with slopes, with a textbook and with an answer of Deribit. Deribit prices by the forward: `spot` is the forward then and `rate` is 0.
- `basis.ts` suggests the volatility: the VIX for the S&P 500 and its funds, Deribit at the money for bitcoin and ether, else the symbol's own past.
  A leg says where its premium is `from`: `typed` stays, `quote` and `estimate` are made anew with every price. An estimate must be marked wherever it
  is seen: at the leg, at the results, in the picture and in the CSV.
- A leg is valued with the volatility its premium stands for, so that the line of today is at zero at the price of now.
- `internal/options` asks nothing until the preference `options.deribit` is `true`, which only the owner sets, on the page itself. The pages and the details look at it
  before they ask, and the server once more. Then it asks when somebody looks, a coin once a minute at most, and writes nothing to the disk: the source allows personal use, no automated collecting.

### Portfolios (`web/src/features/portfolio`)

- Rules and formulas are in [PORTFOLIO.md](PORTFOLIO.md). The server works everything out (`GET /api/portfolios/{id}/report`); the page only lays the
  prices of now over it (`live.ts`), so there is one place that counts.
- `store.ts` is the only place that writes. A change is a list of small steps (`model.ts`: put, edit, drop, meta, skip), not a new document: when another tab was
  faster (409) the steps are applied again to what is there now. Steps that the server has not yet confirmed are kept in this browser and sent by the next page
  that finds them.
- `commands.ts` with `messages.ts` and `marks-loader.ts` is all that `app/later.ts` loads. The page's own commands and menus are in `actions.ts` and `menus.ts`;
  `useActions()` counts its users, as the page and the trades on the chart both need them.
- `view.ts` draws once per frame and asks nothing; only the tab `upcoming.ts` asks, for the events of what is held, one after the other. Its tabs get a `Scene`; `fill.ts` leaves elements alone whose contents are the same, and nothing is drawn while a
  button is down, so that prices that arrive never take away what is being pressed.

### Fundamentals beside each other (`web/src/features/graphs`)
- A tab of the market pages on the routes that were there: `/api/company/statements` through the book of the details, and weekly bars. `state.ts` keeps the
  choice in the synced preference `graphs.view`. Each company and each figure has a `slot`, its colour or stroke, which it keeps while others come and go.
- `model.ts` is without a page: `gather` makes lines and says what is missing (`Lack`), `scaled` puts them on a scale, `panesOf` on axes. No two units share an
  axis; the price has a pane of its own, but lies among the others in percent and indexed to 100, where all are measured by their first value in the range.
- With one company the colour is the figure. With several the colour is the company and the stroke the figure; `apart` gives each figure a pane.
- Ratios to the price are made as the script `financials` makes them: the close of the week over the newest report filed before it. They are left out where the
  server could not make a P/E of its own a share (`peFrom`, `peWhy: unsure`), as with several classes of shares, and for companies without quarters.

### Large answers (`server/internal/large`)
- The files of the SEC are megabytes and take many times that when they are decoded at once. They are read as streams, value by value
  (`large.Object`), and `large.Turn` lets one at a time be read in the whole server.

### Backup, notifications, devices, keyboard
- **Backup** (`web/src/features/backup`, `server/internal/backup`): the server writes and reads the file, entry by entry, and checks every entry with the
  function its own route uses (`docs.Check`, `state.Store.Check`, `ScriptStore.CheckSaved`, `alerts.Manager.CheckSaved`); there is no second set of rules.
  An import is asked for with the digest of the plan that was shown, so nothing else than that can happen. A new kind of document belongs into
  `kindsOf` in `backup/file.go`, or it is in no backup. After an import the page is loaded anew (`restored.ts`); other tabs get the ordinary messages.
- **Toasts** (`web/src/ui/toast-place.ts`) never cover a dialog, a sheet, a drawer or what has `data-keep-clear`: they take the first free corner. When none is
  free they are at the top, two at most, and what is open gets shorter by `--toast-room`.
  Above a bar with buttons under the charts (`data-lift`) they stand higher instead.
- **What looks wrong** is found by `e2e/specs/tour.mjs`: it opens some forty views on four screens and fails on text that is cut or hard to read, on controls
  that are covered, beyond the edge or too small for a finger. A new view is a line in its `VIEWS`.
- **Notifications** (`web/src/features/notices`): the bell lists the alert log and the messages of this tab. A toast is kept there when it is an error or
  has `keep: true`; answers to a click ("copied") are not. The messages are in `sessionStorage` and go at sign-out.
- **Devices** (`web/src/features/sessions`, `auth.Sessions`): a session has a random `id` for this; its token and the hash of it never leave the server.
  All cookies are read and written in `auth/cookies.go`; `CHARTWICK_INSTANCE` gives an installation its own names. `e2e/specs/instance.mjs` has two in one browser.
- **Two devices at once**: what each side changed since both had the same is kept, part by part (`core/merge-value.ts`; watchlists in `core/merge.ts`,
  layouts in `layout/merge.ts`, drawings by their `mod`); where both changed the same, the one that saves last counts. A 409 is how a page learns
  that it was second: it merges and saves again. What the server had when a change began goes with the write (`base` in `core/docs.ts`), and a layout of
  another device counts as read only when it is on screen: whatever is stored before that runs into the 409. The browser reports each one in its console,
  so specs do not count those of `PUT /api/state?base=`, but fail when a page did not save again after one (`t.settled`).
- **Breaks** (`net/ws.ts`): after each broken connection the page first asks `/api/auth/status`. "Signed out" leads to the sign-in; no answer never does.
  A sleep is seen by the clock, a dead connection by a ping (`net/pulse.ts`). What was under way then is dropped (`dropUnderway`):
  questions are asked once more, stores are kept and sent again, all else may have arrived and is left alone. On `resumed` everything is looked at again (`core/docs-later.ts`; whoever
  reads documents without `docs.list` listens to its `missed`). `app/breaks.ts` puts all this together, after the first picture.
  Bars come over two connections: an answer to `/api/bars` may be older than a live bar that is here already, so the loader applies those once more after it
  (`heard`), and the server sends the newest bar to every chart that subscribes, also when nothing changes, unless it has a newer one from asking (`isNewest`).
  `chart/mend.ts`, which comes with the later part, remembers where a hole begins (`hole`) until it is filled (in its place: the view, the zoom and a drawing in the making stay; only when
  more than 10,500 bars are missing the chart starts over at the times that are in view), asks again by itself when the answer fails, and also when a live bar leaves some out: the server may have heard
  nothing of its source meanwhile. Live bars that an answer does not have stay on the chart; an answer that comes after a date was gone to, or a replay began, is thrown away. For 20 s after a break began and after it ended a question waits 4 s, then 8 s, then as long as it takes (`broken` in `net/api-first.ts`): the browser may still hold connections
  that are dead. What failed because nobody answered is asked for again on `resumed`; whoever keeps an error on screen has to do so (`IndicatorManager`, `CompareFeed.resume`).
- **A page that stays open** for days: a chart lets its oldest bars go once 5,000 came live (`Mender.slim`; they can be scrolled back to). Who counts from
  a bar (a drawing, a fixed range) names its time in `c.holds`; such bars stay until there are 20,000. Whatever shows "today" or an age needs a clock of
  its own (`Room.renew` in the details). After each break the page compares its first script with that of `/` and says when the server has a newer one (`app/newer.ts`).
  `web/e2e/specs/days.mjs` compares such a page with one that is opened at that moment.
- **Bars on the disk**: the file of a run is written whole, so while it is followed live at most every five minutes, and at the end (`writeRest` in `bars/cache.go`).
- **What the server could not take** is sent again by itself: the state (`core/unsaved.ts`), layouts and drawings (`Resender` in `core/docs-later.ts`, `core/kept-docs.ts`, `localStorage`
  `chartwick.unsent.doc.<page>/<kind>/<id>`). The next page sends what a closed one had left. `core/waiting.ts` knows that something waits, `app/kept.ts`
  says so. A new kind of document that is stored without a click belongs into `byItself` of `core/docs.ts`, with its merge in `recoverDocs` of `app/breaks.ts`.
  A page that closes keeps what is still on its way as well. When the request outlives the page (`arrives` in `net/market.ts`) that is noted with the revision or tag it was
  `sent` on: when others have saved after it, it is taken as arrived and not done again; not so drawings, which can always be merged.
  After 30 days nothing of all this is sent any more, nor steps of a portfolio (`unsent.sweep`).
- **Names from before the program was called Chartwick** in the browser's storage are taken over by `core/names.ts`, which `main.ts` imports before all else. What must be there only once (changes not sent yet, the text in the
  editor, the wish to sign out) keeps its old name in such a browser, as a page that was loaded before may still write there: whoever drops the old names has to move these, and to delete `chartwick.taken`.
- **Signing out** is a wish (`app/wish.ts`) that `app/session.ts` carries out before anything else, also after a reload: without an answer the page does not come
  back, and other tabs of the browser come down too (`app/wish-watch.ts`). "Stay signed in" is there for a minute, and only in the page that was asked to sign out. Then `core/unsent.ts` deletes every `chartwick.` in the browser but the names in its `LOOK`; a new one that is only about the look belongs in there.
- **Keyboard** (`web/src/features/keynav`, `Alt+Z`): Tab goes through `AREAS`, arrows through the buttons of a bar. A new bar or dock of the shell is
  added there. While it is on, what opens gets the focus and gives it back (`overlayWatch` in `ui/overlay.ts`).
- **Currency and unit** (`web/src/chart/convert`): a chart in yen is the expression `US:AAPL*FX:USDJPY`, one of gold by the gram `CME:GC/31.1034768`.
  The server works it out like any other, each bar at the rate that belongs to it, and says what currency it is in (`symexpr.Money`). Drawings and alerts
  belong to the expression: they stay with the currency they were made in, which the menu says. Orders and positions are the market's (see paper trading).
  `converted(symbol)` tells market, pairs and rate; `names.of` writes the name ("AAPL · JPY"). A new pair or unit is a line in `model.ts`.
- **Installed as an app** (`web/public/sw.js`, `web/src/features/install`): the service worker answers only when a page cannot be loaded, with a page of
  its own, and shows push messages. It has no cache, and must get none: an old program or old prices would be taken for the present ones.
- **Alerts without an open page** (`server/internal/push`, `web/src/features/push`): Web Push with the standard library. `alerts.Config.Push` gets each
  entry whose alert has the mark; the texts of a message are made on the server, in the language of the device, so that an old worker can show
  whatever comes. A device belongs to a session and ends with it: whoever adds a way to end sessions calls `endPush` or `keepPush` (`routes_push.go`);
  before each message the session is looked at again. Addresses come from browsers: only those of `services` are taken, on the disk as well, and requests
  go through `safehttp`. A click leads to `#alert=<id>` (`app/links.ts`), or by a message to the page that is open.

- **What leaves the server for somebody else** (`server/internal/outgoing`): webhooks, push and mail connect through one `Door`, which `app.New` makes and
  `CHARTWICK_SILENT` shuts; a nil one is shut. `cmd/chartwick/ways_out_test.go` lists every package that can open a connection: a new one that sends takes the door,
  one that only asks a data source is added to the list there.
- **Alerts by e-mail** (`server/internal/mail`): `alerts.Config.Email` gets each entry whose alert has the mark, `server/routes_alerts_mail.go` makes the text. `mail.Open` gives nil without
  settings, and then no route, mark or menu item shows it. The receiver is a setting, never a field of a request. `mail/mailtest` is a mail server for tests, also behind
  `chartwick-fixture -mail`.
- **Where an alert stands** (`alerts/where.go`): `now` of an alert in replies, worked out from the last look, never stored. The list (`format.ts`, `movingLevels`) shows with it
  where a line is and how far the price is from it.
- **After a gap in prices** (`alerts/gap.go`): the quotes after three silent minutes wait until the minute bars in between were judged, else a price that was reached and left
  again would be lost. After 20 s they are judged as they came (`release`), and `runState.Gaps` keeps how each alert stood before the gap, so that `late` can judge the bars when
  they come, also after a restart, without telling again of what the prices told. A version from before leaves `gaps` out. `m.filling` is nil in tests that do not mean it.
  Prices that wait (`alerts/waiting.go`) are in `waiting` of the file of states until they were judged, and `resume` has them wait again after a start.
- **Splits in alerts** (`alerts/split.go`): `jumped` holds the price in `gapBefore`, `divide` asks before each look of `fillGap`, and `carryOut` changes alerts and their states in one edit, for the
- **Any level of a Fibonacci drawing** (`alerts/fib.go`): the prices of a position and these are judged by the same code (`position.go`, `prices`). `fibLevels` is the table of `web/src/drawing/tools/fib.ts`, for a document has only
  what was changed of it; a test compares the two.
- **One notice for many symbols** (`alerts/gather.go`): `finish` hands what fired to `sendOut`, which gathers by alert, only for alerts on a watchlist. `TellGathered` sends what still waits when the server stops, before the mail does.
  The page does the same for itself (`panels/alerts/fired.ts`: one popup, one sound), with the same two numbers.
  regular and the all-day prices together. Both kinds of prices wait for the one `splitQuestion` of a stock, whichever
  asked it. `letGo` stops before a waiting price that `jumped`, and `fillGap` asks before it goes on: prices from before a stop may wait together with the first one of the new shares. `splitsForAlerts` (`app/paper.go`) puts what the exchange has announced before what the events know, as some sources tell of a split at the open only.
  Between midnight in New York and the first price a line may be turned by the page or dragged: `standsAfter` leaves such a one alone, by what `follow` keeps in `Moves` and `Marked`.
  `followSplits` keeps which splits (`Lag`) the alert is ahead of its line: a mark of the page says what is meant and can be taken back; without one, the nearer price tells, for each split by itself.
  On the page an undo brings back what a step had changed in the shares the drawing is in now (`inSharesOf`), as another device may have turned it since.
- **The price that is known** (`hub/charts.go`): when the alerts change, `SyncAlertFeeds` hands it to those that have seen none (`OnKnownQuote`), never to the others: to them it would be an old price come back. A price that is `Outdated` (`knownAt`) is handed to none.
  A bar gives the price of now only if it was not over when the last quote was traded (`quoteAt`) or, where the source does not say that, came (`heardAt`): as a day begins, feeds send the bar of the day before once more.
- **The line an alert waits at** (page `panels/alerts/line-field.ts`): the editor takes over what becomes of a drawing while it is open, and says so. The server follows the stored
  document once more after each save (`asDrawn`), as the page may be behind. `logScale` is the alert's own: a later change of the chart's scale does not move it.
- **Alerts on the footprint** (`alerts/footprint.go`, page `panels/alerts/footprint.ts`): `profile.Footprint` works it out from finer bars; all that names it is in `inputs`, which
  a version from before keeps as they are.
- **Bars that were right stay right** (`bars/trades.go`, `bars/minutes.go` `grow`): of many US shares the source has true opens, highs and lows for the last sessions only
  (`docs/DATA-SOURCES.md`). A bar of the same close and volume with a narrower range does not replace the one that is kept, and the minutes kept put all longer bars
  right that they cover. `Store.MinutesFrom` and `Info.TradesFrom` tell the page from when on all are.
- **Volumes kept** (`merge.go` `shares`): when all volumes of an answer differ from those kept by one factor (a split, an index that was counted in thousands), the older
  ones are multiplied by it, once: the next answer has the same ones. Bit 2 of a file's fifth byte says that its volumes are in the shares of today; 0.10 does not look at it.
- **Bought volume** (`provider/bought.go`, `bars/bought.go`): `Bar.Buy`, `BuyUnknown` (-1) where nobody said. On the disk it is in a file of its own beside the bars,
  `<name>.bin.buy`: the format of `.bin` is as before, so the version before reads and writes it. Where the two do not agree on a bar its share is unknown and is asked for again.
- **Files of alerts** (`alerts/files.go`): `alerts.json` has those the version before knows, `alerts_events.json` and `alerts_figures.json` the others.
  An alert that an edit takes from one to another is written where it goes first; when the program stops between the two it is in both, and the older
  one counts, since nobody was told that the edit was done. When a write fails the list in memory stays the old one and all three are compared with
  what is on disk at the next `Flush`.
- **Comfort of alerts** (`panels/alerts`): quiet times are decided in `alerts/quiet.go` (`hush`, at the one place where an alert fires), so popup, push and
  webhook agree; the page only shows `alerts.quiet` and reckons with the server's clock (`alerts.now()`). Presets are documents (`preset.ts` what is kept and
  how it is put on a draft, `presets.ts` the store). `made.ts` has the notice after an alert is made and the way back. `drawing-bells.ts` lays its bells out
  at each picture, as drawings move while they are dragged; it is asked before the drawings (`HIT.bell`).
  `summary.ts` is the one notice of what fired in a quiet time: `service.ts` asks for it when that ends, when the page is opened and when somebody comes back to it after
  half an hour; up to when it was read is the setting `alertsTold`, so it is not told on another device again. `just-fired.ts` keeps the label of an alert that is over on the chart for some seconds.

## 3a. How to add …
| What | Where | How |
|---|---|---|
| a command | the feature's `commands.ts` | `commands.register({id, title, category, icon, keys, when, checked, run})`. Palette, hotkey and shortcut list follow by themselves; `hidden: true` keeps it out of the palette (when it needs an argument) |
| a chart type | `chart/types/<id>.ts` | a `ChartTypeDef`, listed in `chart/types/more.ts`, with its place in the menus in `ORDER` (`registry.ts`); bars that are not source bars: a `Transform` in `chart/transforms/` that fills `srcFrom/srcTo` |
| a chart plugin | `addPlugins` in `app/later.ts` | `registerChartPlugin(() => new P())`; `attach` must also work on a chart that has its bars; `snapshot()` adds to the cell's saved state. Only what the first picture is wrong without goes into `chart/setup.ts` or `app/features.ts` |
| a drawing tool | `drawing/tools/` | a `ToolDef`; the tool strip fills `leftToolbar` |
| a panel | `panels/<id>/` | `panels.register({id, title, icon, area: 'right'|'bottom', order, create})`; also gives the command `panel.<id>` and its icon or tab. `create` runs on first opening: `import()` large code there. The registration stays in `app/features.ts` (icon and tab are there from the start); `later(create)` waits for `app/later.ts`. `panels.setBadge(id, text)`; `panelEntry(id)` for a menu entry that opens it, always under the same name |
| a menu entry | the feature | see Context menus |
| rows in the object tree | the feature | `objectTree.addSource({id, order, items(c), watch(c, changed)})`; each row names its menu target |
| a dialog of settings | the feature | `settingsDialog` with tabs of `OptionSpec[]`; `editSettings` / `editValue` in `chart/host.ts` make it one undo step |
| texts | the feature's `messages.ts` (see below for what the first screen has) | `defineMessages({en, zh})`, imported by the module that uses them |
| a feature | `registerLater` in `app/later.ts` (or `app/features.ts`, see below) | call its `registerXxx()`; the returned function runs on sign-out and on a change of language, when the shell is built again |
| an e2e spec | `web/e2e/specs/<name>.mjs` | `export default async (t) => { const page = await t.open({viewport, touch, theme, lang}); … }` |

### What is loaded when
1. **First screen:** `index` + `app/boot.ts` with all they import statically: shell, charts, indicators, watchlist. `vite build` **fails above 90 kB gzip**
   (without the chart library; `firstScreenBudget` in `web/vite.config.ts` prints the sum and, when it is too much, the largest modules).
   Where somebody was signed in when the page was last open (`chartwick.signedIn` in `localStorage`), `session.ts` fetches `boot` beside the question whether they still are.
2. **Later:** `app/later.ts`, fetched while the state and the first bars are on their way, and registered as soon as the active chart has painted them:
   every menu and its look, the commands of charts, layouts and indicators, the rarer chart types, drawings, compared symbols, alerts and their lines, Pine commands,
   replay, paper trading, the strategy tester's marks, navigation, events, price labels, export.
   Until then `morePlugins.expected` is true and charts store the parts they do not know yet as they were; `commands.run` keeps a command it does not know,
   and the dispatcher a key, until they are there, so nothing done early is lost; a menu asked for opens when all its entries are there
   (`contextMenus.more`, `menu()` in `app/complete.ts`). `window.__chartwick` appears after it, so specs need not wait for more.
   A tab whose replay was interrupted by a reload loads it before its charts, which would else show what comes after the replay's time.
3. **At first use:** dialogs, panels, tables and pickers with `import()` when they are first opened.

**What goes where.** Ask whether the *first drawing of a chart* is wrong without it:

| | goes to |
|---|---|
| wrong or missing in the first picture (bars, scales, legend, volume, the frame with its buttons, the watchlist) | 1 |
| something the user can do or that lies over the bars: commands, keys, menu entries, tools, marks, lines, a `registerXxx()` | 2, a line in `app/later.ts` |
| something with a window, table or page of its own, and all that only it needs | 3, `import()` in the command's `run` or the panel's `create` |

- **Texts follow their use.** `messages.ts` of a feature in 1 has only what the first picture shows; all others stand in `later-messages.ts`
  (`app`, `chart`, `indicators`) or in the feature's own file. e2e `startup` fails on a key shown as text.
- **Texts come in one language.** `textsApart` (`web/texts-apart.ts`) takes every `export default defineMessages({…})` of a `*messages.ts` in 1 and 2 out of the
  code and writes `texts-first-en.json`, `texts-later-zh.json` and so on; `texts()` (`core/texts.ts`) fetches those of the page's language beside the code, and
  the others when the language changes. The table must be a plain literal. What must be there without a network (`app/card-messages.ts`: the sign-in, the
  card that says what failed), a table that a module reads by name and all texts of 3 stay in the code in both languages. `vite dev` and vitest have them all in the code.
- **Icons** nothing shows at once are in `ui/more-icons.ts`, requests nothing makes at once in `net/api.ts` (1 imports `net/api-first.ts`),
  commands without a key or a button in the first picture in `app/more-commands.ts`. What only forms and lists need of a module of 1 stands beside it
  (`core/time-input.ts`, `indicators/spans-form.ts`, `catalog-groups.ts`, `net/api-auth.ts`): Rollup keeps a module in one piece.
- **What changes something** stands apart from what shows it, as functions that take the object: `layout/edits.ts` (the workspace), `indicators/edits.ts` (the indicators of a chart),
  `chart/edit.ts` (its settings), `app/pin-edits.ts`. Commands and forms call them; the class itself has only what the first picture and live data need.
- **A button in the bars** that runs a command of 2 gets its icon, title and key in `SOON` (`app/topbar.ts`), and is there from the start.
- **A chart type** goes into `chart/types/more.ts`. A stored chart that has it waits for that part (`typesFor`); only the few in `basic.ts` never wait.
- **A static import decides.** One ordinary import from 1 brings the whole module into the first screen; `ui/menu`, `ui/dialog` and `chart/commands` must not be imported there.
- Look at the line "First screen" of every build. More than 1 kB for one feature needs a reason in the commit message; the limit is raised only by who leads the work.
- **Files:** `parts()` in `web/vite.config.ts` makes one file of each step. Without it every module that a dialog shares with step 2 is a file of its own (45 requests).
- `node web/e2e/first-chart.mjs` measures the time to the first chart, and from a right click on it to the menu, with an empty cache. 2026-12-23, median of 6 runs in turn
  with the build before (on a machine with other work): first chart 611 → 583 ms, at 20 Mbit/s 823 → 755, at 4 Mbit/s 1490 → 1419; menu 427 → 199 ms, 571 → 186, 1169 → 306.
  From the click alone the menu can look slower while it has become faster. 2026-12-24 at 4 Mbit/s, median of ten each in turn, before → after: chart 1730 → 1422 ms, click to menu
  460 → 509 ms, menu after the page was opened ("both") 2170 → 1953 ms: the first screen got smaller, so the click comes sooner; `later` grew by 8 kB, 16 ms on that line.
  Fetching `later` as soon as the server says who is signed in was tried: click to menu 451 → 404 ms, but the chart 1538 → 1618 (869 → 937 at 20 Mbit/s) and the menu no sooner; not done.

A request the network drops is sent once more: questions in `net/api.ts` (never a change), parts of the app by `secondTry` in `web/vite.config.ts`. What is stored outlives a page that is closed (`save` in `net/api.ts`)
as long as all of it under way is below 60 kB; a larger document changed less than a second before may lose that change.

A module that is needed in 1 and only wants the type of something in 2 uses `import type` and `c.plugin<P>('id')`: one ordinary import
brings the whole feature into the first screen. A command whose keys belong to a selected object has `keysFirst: true`, since the order of
registration says nothing.

### Nothing stored may keep the page from opening

Layouts, drawings, templates and preferences come from older and newer versions, from files and from damaged disks.

- **Vetting** (`core/left.ts`, `chart/vet.ts`, `layout/model.ts`): every stored value is checked against its shape before anything is made
  of it. A value that cannot be used is left out *alone*, and is written down as a `Left {path, raw, now}`. `null` is nothing; unknown fields
  stay as they are. A new field of the chart or layout state needs a shape there. Options are checked by their `OptionSpec`.
- **What throws** while a chart is made is written down the same way: `ChartController.leave(path, raw, err)`. A new plugin that restores something calls it for its parts;
  a plugin that throws in `attach` is left out as a whole.
- **Nothing is lost:** `storedLayout()` puts each `Left` back into its place whenever the layout is stored, until the user changes that value or
  presses "Remove it" (`layout/left.ts`, command `layout.left`). Entries that are no charts are kept in `LayoutDoc.unread`, drawings in `DrawingsDoc.unread`.
- A chart that cannot be made at all shows a card in its cell; the state stays stored as it was. A feature that fails in `later.ts` leaves the others alone (`startPart`).
- A start that fails shows a page with "Open without the last layout": `/?empty` opens a new layout and leaves the old one as it is.
- Tests: `layout/damaged.test.ts` (listed cases and 250 seeded changes of a full layout, `testing/layouts.ts`), e2e `restore`.

### Changes against the first version of this contract
- `ChartCellState` also has `barSpacing` and `panes` (heights, collapsed, scale of each pane); `IndicatorInstance` has `layer: -1` (behind the bars) and `intervals: {from?, to?}`.
- The layout document also has `sizes` (moved splitters); `charts` may hold more cells than the arrangement shows.
- Open panels and their sizes belong to the device and stay in the browser (`localStorage`). The right side holds one panel or two, one over the other
  (`panels.below`, `setBelow`, `swap`; not on a phone); their commands and the menu of the tabs are in `app/panel-menu.ts`.
- On a phone and a tablet the panel at the side can stand beside the chart instead of over it (`panels.beside`, `setBeside`; the class `beside` on `.shell`).
  Then it is no step for Back. A phone held sideways is `isLow()` (`ui/dom.ts`): the style sheets ask for `(max-height: 500px) and (pointer: coarse)`.
- `ui/keyboard.ts` tells the style sheets what the keyboard on the screen covers: `.keys-up`, `--keys`, `--view-top`, `--view` on the root.
- `leaveTop()` (`app/typed.ts`) closes the topmost thing for Back, a pull and a tap beside it, and asks once when something was typed in a dialog with a main button.
- A switch of the user that should stand in the chart's settings dialog although it is not of one chart goes into `sharedOptions` (`chart/settings.ts`) and gets a spec with the key `shared.<name>`.
- `#layout=<id>` in the address opens that layout.
- Undo entries of one workspace share one stack. A chart that is closed is not destroyed but parked (`layout/parked.ts`): the steps before
  still refer to it, and a step back puts it into the grid again. `UndoEntry.drop` runs when no step can reach it any more; then the
  chart is destroyed. It is not in `workspace.all()` and not stored. When a chart is made anew the stack is emptied.

## 4. Server
- `server/internal/server`: one file per feature, each with `func (s *Server) routesXxx()`; auth middleware is applied in one
  place; a test enumerates all routes and fails if one answers without a session.
- **Docs store** (`internal/docs`, `data/docs/<kind>/<id>.json`): `GET /api/docs/{kind}` · `GET|PUT|DELETE /api/docs/{kind}/{id}`;
  `PUT` body `{rev, data}` → 409 `{doc}` when `rev` is not current; kinds are whitelisted with a size and count limit each;
  total cap; atomic writes; change pushed as `{type:'doc_changed', kind, id, rev, deleted, clientId}`.
  Kinds: `layout`, `drawings`, `drawing_template`, `indicator_template`, `chart_template`, `note`, `screener`, `misc`, `portfolio`.
- **Extras** (`internal/extras`, `-extras` / `CHARTWICK_EXTRAS`, docs/EXTRAS.md): a folder that somebody adds to their own server, read at the start through an `os.Root`, never
  written. Each package reads its part of it, with a limit for size and number, and hands what is wrong with a file to `Folder.Problem`, which logs it once and lets the start go on:
  `logos/added.go` (pictures; `/api/logos` has their names, `ui/logos/which.ts` takes them before its own), `indicators/extra_scripts.go` (`extra:<file name>`), `app/seed.go`
  (the first watchlist and alerts, only where there is no data). A sample for the tests is in `internal/extras/testdata`; e2e `extras`.
- **State v2** (`data/state.json`): `{version:2, activeWatchlist, watchlists, prefs, activeLayout}`. Layouts move to docs kind `layout`:
  `{name, grid, sync:{symbol,interval,crosshair,time,range,drawings}, active, charts: ChartCellState[]}`.
  v1 → v2 runs once at start-up, first copying `state.json` to `state.v1.bak.json`; idempotent; nothing of v1 may be lost
  (watchlists, sections, displays, layout, saved layouts, indicators with inputs and visibility, theme).
- **WebSocket v2**: one socket per tab, many charts. `{type:'sub_chart', chart:'<cell id>', symbol, tf, session}`,
  `{type:'unsub_chart', chart}`, `{type:'sub_indicators', chart, indicators:[…]}`; server → `bar` (routed by symbol+tf+session),
  `indicator_update` with `chart`. Up to 16 charts per tab, 25 indicators per chart. A missing `chart` means `""`.
- **Bars**: any interval `market.ParseInterval` accepts (canonical names: `5s 1m 45m 2h 1D 3D 1W 1M 3M`), `before`, `from`, `to`, `limit`, `session`.
  Intervals the source lacks are grouped on the server from a smaller one.
- **Symbol info** `GET /api/symbol?symbol=`: name, exchange, kind, currency, timezone, session hours, tick size, decimals, source, delay, hasVolume.
- **What happened next** (`internal/outcome`): scores moments such as firings of an alert by the daily bars after them. It is handed the bars, the splits and the time, and imports nothing of
  the server. Rules, formulas and the check in Python: [OUTCOMES.md](OUTCOMES.md). `alerts/past.go` keeps a little of each firing for longer than the log does, `alerts/outcomes.go` fetches the days and works the report out, once at a time. The page (`panels/alerts/report*.ts`) asks again while it is being worked out and draws; the verdicts come from the server.
- Outbound HTTP made on the user's behalf (webhooks) goes through one SSRF-safe client. Market-data clients keep a per-host rate limit and cache.

## 5. Tests
- Front end unit: `vitest` (happy-dom where DOM is needed). Pure code (transforms, geometry, time map, undo) must have unit tests.
- Server: `go test ./...` offline with fake providers.
- **E2E**: `server/cmd/chartwick-fixture` = the same server with a deterministic offline provider (never part of the production binary).
  `web/e2e/run.mjs <spec…>` builds nothing, starts it on a free port with a temp data dir, does the normal setup flow, drives headless
  Chromium with `playwright-core`, writes screenshots to `web/e2e/out/<spec>/`. Every feature adds a spec that really clicks through it.
  Before: `make fixture` (again after server changes) and `npx vite build` in `web`; then
  `node web/e2e/run.mjs [name…]` (`'contextmenu*'` runs all that begin so; no name runs all). `CHARTWICK_STEP=words` runs only the steps
  whose names contain the words. `CHARTWICK_DIST=<folder>` takes the pages from another build, `CHARTWICK_FIXTURE=<file>` the server.
  `CHARTWICK_SHARD=2/10` runs the second of ten shares without those that measure speed (`web/e2e/shares.mjs`), `CHARTWICK_AGAIN=1` runs what failed a
  second time; GitHub does both (`.github/workflows/browser.yml`).
  `CHARTWICK_E2E_MORE=<folder>` adds the specs of another folder, by their names like the others.
  What takes hours lies in `web/e2e/long/` and runs only by its name: `CHARTWICK_MINUTES=60 node web/e2e/run.mjs soak`. A console error fails a spec. In the page, `window.__chartwick` has `commands`, `workspace`, `store`, `panels`, `chart()`.
