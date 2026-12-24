# Pine Script support

What the engine in `upstream/work/pine` runs, held against the public v6 language reference. "Yes" means there is a test whose expected values come
from the definition, not from the engine. "Partly" says what differs. The tester panel is not covered here. How a host connects data: `upstream/work/pine/README.md`.

## Language

| Area | State | Differences |
|---|---|---|
| Versions 1–6 by `//@version` | yes | Scripts of versions 1 to 5 run as pasted, see “Older versions” below. Without a version line a script is of version 1; one with `indicator(`, `ta.`, `request.` … may use old and new names side by side |
| Types int float bool string color, qualifiers | partly | Qualifiers are read; a series value where a simple one is asked for is an error only where the engine needs a fixed one. An argument of a wrong type is a warning with line and column, and the script runs. A name that a function does not have, one argument too many, a missing one and a word that is no constant of the parameter are errors |
| v6: bool never na, lazy `and`/`or`, `5 / 2 = 2.5`, dynamic requests | yes | Lenient: a number as a condition and `na(bool)` are accepted |
| History `x[n]`, `var`, `varip` | partly | Expressions of built-in variables keep a bar-by-bar history behind a skipped operand; a value that a user function computes there has the last computed one, as documented. A `varip` array, matrix, map or object and a `varip` field of a type keep what they hold through the updates of a bar; a drawing made on the bar goes back with it, and a varip variable that held one is na |
| if, switch, for (`by`, bound read each time in v6), for…in, while, break, continue, once | yes | |
| Functions, tuples, overloads, default arguments, methods on every type | yes | |
| type (UDT), enum, `copy`, history of objects | yes | |
| array, matrix, map of every element type | yes | As documented an element cannot itself be a collection; put it in a type |
| Triple-quoted strings, line wrapping | yes | |
| library, import, export | yes | `import <anyone>/<Name>/<version>` finds the libraries saved on this server by the name in `library()`, each of the last 50 saved versions by its number; rings and missing versions are errors at the import line. At most 50 libraries, 10 deep, 1 MB of source together. Published community libraries are not reachable, but for `TradingView/ta/<any>`: under that name are functions of our own (`upstream/work/pine/libs/ta.pine`), written from the published formulas. One that is not among them is named in the error. `vStop`, `vStop2`, `stc`, `szo`, `rwi`, `frama`, `ft` and `t3Alt` are described only in outline: ours may give other numbers than the original, and a warning says so |
| Errors | yes | Line and column at compile time and run time, several compile errors in one pass, warnings list. A name nearly right is answered with the one that is meant (“Unknown cloze: is it close?”), a missing argument by its name, and signs of other languages (`&&`, `{ }`, `return`, `x++`) with how Pine writes it |
| Limits | partly | Ours: steps and array elements per run (work on long arrays and texts counts by length), 16M numbers kept by the bar, expressions 1,000 deep, regular expressions of 4,000 instructions, 40 requests, 100,000 bars a request, 500,000 in all. The documented 64 plots and 500 ms a loop are not enforced |

## Functions and variables

| Namespace | State | Differences |
|---|---|---|
| `math.*` | yes | `random` is repeatable with a seed; its numbers are not those of other platforms |
| `str.*` | yes | Regular expressions are Go's (no look-around, no back references). na in a concatenation is empty text. `str.tostring(x)` has up to ten decimals. A letter that means nothing in the pattern of `str.format_time` stops the script with that letter; text goes in single quotes. `str.tonumber` does not read `1e5` (na), `str.tostring` knows no pattern with `E0` |
| `array.*` `matrix.*` `map.*` | yes | `percentrank` divides by n − 1. An index that is na: `get` and `remove` give na, `set` does nothing, `insert` appends; `fill` and `slice` take it for the begin or the end, and stop the script for an index below 0 or past the end. An eigenvalue that is not real is na |
| `color.*` | yes | |
| `ta.*` | yes | `rci` gives ties their mean rank. `percentrank(x, n)` compares with the n values before the bar, itself not among them, so its first value is on bar n. `bbw` is in percent, `kcw` a ratio. `hma` rounds both its lengths down, as Hull's formula does. `mfi` is 100 where every value of the window rose. Anchored `vwap` with bands included |
| `time`, `time_close`, `timestamp`, `year` … `weekofyear`, `time_tradingday` | yes | Time zones by IANA name or `UTC±h`. `time_close` is the end of the session where the hours are known: 16:00 for a day of a US stock, 13:00 on a short one. Holidays and short days are known of New York's stock exchanges alone |
| `timeframe.*` `session.*` `barstate.*` | yes | `session.*` needs `SymbolInfo.Hours`. Tick timeframes do not exist here |
| `syminfo.*` | partly | Known: ticker, type, currencies, description, time zone, tick, session. Of US stocks also the company's name, sector and industry (GICS words, others than the reference uses) and `shares_outstanding_total`, out of the table of stocks: the filed number, or one of three digits. Employees, holders, floating shares, recommendations and targets are na: no free source |
| `chart.*` | partly | The visible range comes from the page; scripts that read it run again shortly after the view has moved. Elsewhere (alerts, lists) it is the first and the last bar |
| `input.*` | yes | All 13 kinds with options, groups, `active`, `confirm` |
| `log.*` `runtime.error` | yes | The newest 500 entries with bar, time and line, in the editor and in the panel “Script output”; filtered by level, words and line of the source |
| `alert()` `alertcondition()` order alerts | yes | `Machine.AlertEvents`; placeholders as documented, also `{{strategy.*}}` |
| `plot*` `hline` `fill` `bgcolor` `barcolor` | partly | All styles, `linestyle`, `trackprice`, `join`, `offset`, `show_last`, `display`, `force_overlay`, per-plot `format`/`precision` are shown. `editable` is read and ignored |
| `label` `line` `box` `table` `linefill` `polyline` `chart.point` | partly | All of it is shown, with tooltips. A box or table text that does not fit is cut at the edge. Of several tables at one position the newest is shown. Tables can stand below the chart instead, as text |
| `indicator()` | partly | Every argument is known. `calc_bars_count` runs the script on that many of the newest bars, so `bar_index` starts at the first of them. `max_bars_back` and `dynamic_requests` are read and have no effect: history reaches back as far as there are bars, and requests may always change. `timeframe`, `timeframe_gaps` and the choice in the settings are applied by the server: the script runs on those bars and its plots are put on the chart's. Drawings are placed by their time |
| `bid` `ask` | na | No tick data |
| `tile.*` (December 2026) | no | “OpenBar has no tiles (tile.*) yet: table.new draws a table on the chart”, with the line. The public pages could not be read when this was judged (23 December 2026), and names or defaults that are guessed would give a script something else than it asks for |

## Requests

| Function | State | Differences |
|---|---|---|
| `request.security` | yes | Other symbols, higher, same and lower timeframes, gaps, lookahead, tuples, objects, arrays, user functions, nested requests, `currency` when the host has rates. Bars that are complete get confirmed values, the newest one while it goes on the bar going on: see “What is known when”. Not possible: drawings, `plot()` results. `calc_bars_count` is read and has no effect: all bars are worked out |
| `request.security_lower_tf` | yes | Of the newest 100,000 smaller bars (the server gives 20,000) |
| `ticker.*` | yes | Heikin-Ashi, Renko, line break, Kagi and point & figure are built from the bars at hand, so bricks can differ from a chart with a longer history |
| `request.dividends` `splits` `earnings` `currency_rate` | yes | Events are those of `/api/events` (US stocks), dividends and splits from their day on, earnings from the day after; `dividends.net` is na, `earnings.standardized` is the actual figure. Rates are the daily closes of the pair, known from the end of the day on |
| `request.financial` | yes, US stocks | Figures of the SEC's company facts as first filed, from the day after the filing on; `FQ`, `FY` and `TTM`. Ids and limits are in `docs/ENGINE-GAPS.md`; others are na |
| `request.financial` of a coin | own ids | `COIN_FEES`, `COIN_REVENUE`, `COIN_TVL`, `COIN_SUPPLY`, `COIN_ADDRESSES` (with a balance), `COIN_ACTIVE_ADDRESSES`, `COIN_TRANSACTIONS`, `COIN_HASH_RATE` (TH/s), `COIN_MVRV`, with the period `"D"`: the figure of a day (UTC), from six hours after its end on. In US dollars where it is money; na where no source has it. The ids are ours |
| `request.economic` | ten figures of the US, nine of all countries | `CPI`, `CCPI`, `IRYY`, `IRMM`, `CIR`, `PPI`, `UR`, `LPR`, `UP`, `NFP` for `"US"`, by month for 20 years, from the Bureau of Labor Statistics. A value counts from the day on which such a figure is out in every usual month (jobs the 11th, consumer prices the 16th, producer prices the 20th of the next month), or from when the server first saw it, if that was earlier; it is the figure as revised since. For all countries, by ISO code with two letters: `GDP`, `GDPYY`, `IRYY`, `UR`, `INTR`, `POP`, `IPYY`, `RSYY`, `CAG` from the tables of the page "Economies of the world" (`EU` is the euro area here), counted from July after the year, two months after the quarter, one month after the month, or from when they were read. Other figures are na |
| `request.seed` | partly | Only when the host knows the symbol |
| `request.quandl` `request.footprint` | no | na with a warning. The types `footprint` and `volume_row` and their methods exist, so that a script with them runs |

## What is known when

A test on the past is worth something only when no bar has a value that nobody knew as it closed. This is when values
count, and how each line was checked. “At closing” means: `TestAClosedBarIsHistory`
(`server/internal/indicators/known_test.go`) runs a script on 14 charts (US stock 1h, 4h, extended 1h, 1D, 1W; future 1h
regular, 4h, 1D; coin 4h, 1D; currency 1D; Hong Kong 1h, 1D; index 1D) as the market was when a bar had just closed, again
in bar replay, and again days later, and compares the values. `TestTheLibraryIsHistory` does the same with all plots of all
indicators of the library and the orders of its strategies.

| What | Known from | Checked by |
|---|---|---|
| A bar | the end of its session, not the next opening: a stock's day at 16:00 New York, or 13:00 where the exchanges close early, a future's at 17:00, a currency's or a coin's at midnight of its clock; a week with its Friday, or with the Thursday before a Friday that is a holiday in New York. The last hour of a stock's day is half an hour | at closing; `TestAStocksDayEndsAtItsClose`, `TestAStocksShortDayEndsAtItsClose`, `TestBarEndsAroundHolidays` |
| `request.security`, longer bars of the same symbol | the close of the last bar in them. The newest bar shows the one going on until it is complete itself, then what it shows in history | at closing; `TestAClosedBarKeepsItsValues` |
| `request.security`, other symbols | the end of their bar, when that is no later than the end of the chart's: beside a day of a US stock are the same day of Tokyo, and the day before of a coin or a future, whose day ends later. For their price at 16:00 ask for shorter bars, `"60"`. One allowance: a day that ends up to 15 minutes later counts as the same (the VIX, 16:15) | at closing; `TestDaysOfOtherMarkets`, `TestAFuturesWeek` |
| `request.security_lower_tf` | bars that were completed since the chart's bar before closed, up to its own close; those of a night belong to the day after it | at closing; `TestAStocksDayEndsAtItsClose` |
| Days, weeks and months joined (`"3D"`, `"2W"`, `"3M"`) | counted as the sources count them: 3 days are three trading days where the market rests at the weekend | `TestLongerPeriods` |
| A script on a longer timeframe (`timeframe=`, or the interval in its settings) | a complete longer bar shows on the last chart bar in it. The newest chart bar shows the one going on, also once it is complete itself, unless `timeframe_gaps` or “Wait for timeframe closes” is set. A strategy cannot have a longer timeframe | `TestLongerTimeframe`, `TestALongBarThatEndsAfterTheChartsLast` |
| `lookahead_on` | shows a longer bar's value from its first bar on, as in the reference: with `[1]` or `open` that is honest. In a strategy anything else gets a warning at the place. `security` of versions 1 and 2 looks ahead by itself, and is warned of too | `TestLookaheadIsToldOf` |
| Dividends, splits | 0:00 of their day (ex-date), which is known long before | `TestValuesByDay`, `TestScriptsReadEventsAndRates` |
| Earnings | the day after: no source tells the hour, and most come after the close | `TestScriptsReadEventsAndRates` |
| Statements | the day after the filing, with the figures as first filed | `TestScriptsReadStatements` |
| Economic figures | the day on which such a figure is out in every usual month. The figures are as revised since: that much is known too early | `server/internal/macro` tests |
| Currency rates, `currency=` | the end of their day | at closing |
| Positioning reports (COT) | their release on Friday afternoon, not the Tuesday they are of; on Monday where a holiday from Tuesday to Friday holds them up | `TestReleased` |
| Orders of a strategy | placed at the close, filled at the next opening; at the close itself only with `process_orders_on_close` | eight strategies against a second broker in Python (`docs/STRATEGY.md`, “The check”); in replay against a market with another future (`TestReplayKeepsStrategiesFromTheFuture`); all strategies of the library at closing |
| Alerts at the close of a bar | when the bar has its last prices: see “How long a close takes”. When the source changes before the bar is complete the later of the two counts | `TestAnAlertAtAnEarlyClose`, `TestACloseIsJudgedOnItsLastPrices`, `TestABarOfALateSourceIsNotOverByTheClock`, `TestTheCloseFromTwoSources`, `TestLateIsTheSourceInUse` |
| Prices adjusted for dividends | not at the time: older prices are lower by the dividends paid since. Gains then count the dividends, and rules on ratios of prices see no difference; rules on a price in dollars, or on price against earnings, do. The tester says so and how to switch it off. Splits are always adjusted for | the note “adjusted” of the tester |
| `syminfo.*` (shares, sector, industry), `timenow` | not at all: they are of today on every bar | — |

### How long a close takes

An alert “once per bar close”, `alert.freq_once_per_bar_close`, `barstate.isconfirmed` and the orders of a strategy wait until the newest bar has its
last prices. That is when the next bar has begun, or after the wait of the third column when none has: at the end of a session, or where nothing is
traded. Some sources change a bar although the next one has begun: then alerts wait as long as the last column says in any case. On bars of a day and
longer the wait is a minute at the least.

| Source of the bars | Last change after the end of the bar, measured | Wait without a next bar | Wait with one |
|---|---|---|---|
| Binance, Bybit, Bitget, MEXC, Hyperliquid | none: they say when a bar is over | 5 s | none |
| Bitstamp | 5 s | 10 s | 6 s |
| Eastmoney: Hong Kong, Shanghai, Shenzhen | 22 s; in Hong Kong four closes in ten changed after the next bar had begun, by 0.12 % at the most | 30 s | 25 s |
| Naver: Korea | 34 s | 45 s | 35 s |
| Yahoo, after its delay (American futures 10 minutes, Tokyo and Korea 20, currencies none) | prices 18 s, volumes 78 s | 90 s | none; the volume may still grow for five seconds |
| Sina: American futures | 117 s; its bars come in bursts, some with the next one and up to six minutes late | 150 s | none |

Measured on bars of a minute on 23 December 2026, 11 to 58 closes of each symbol (`TestLiveLateness`, `-tags network`). American stocks were not
traded at the time: for them the waits are those of the same source.

### What an alert on a script says, and when

| In the script | The alert fires |
|---|---|
| `alert(m)`, `alert.freq_once_per_bar` in an indicator | when the call is first reached in a bar, while the bar goes on. By its close the reason may be gone |
| `alert.freq_once_per_bar_close`, or a call under `barstate.isconfirmed` | at the close, on the last prices |
| `alert.freq_all` | when the call is first reached, and again as prices change, every 12 seconds at most |
| any `alert()` in a strategy | at the close, for that is when a strategy is calculated; with `calc_on_every_tick = true` as in an indicator |
| `alertcondition()` | as the alert's own trigger says: once, once per bar, once per bar close, once per minute |
| an order of a strategy | when it is filled: at the first price of the next bar, at the close with `process_orders_on_close`, and a stop or limit order when the price is there |

- An alert that is set up while a bar goes on is of that bar: what holds then fires at once. Bars that were over before are not told of.
- Each call in the script counts by itself, in a loop each time round.
- `barstate.isrealtime` is true for an alert on the bar that goes on and, at its close, still on that bar: `barstate.isrealtime and
  barstate.isconfirmed` fires. On the chart all complete bars are history.
- A message written in the alert takes the place of the script's. The text of `alert()` is sent as it is: placeholders in it are not filled in.
- `{{ticker}}` and `{{exchange}}` are the names other programs take: `AAPL` and `NASDAQ`, `NQ1!` and `CME_MINI`, `700` and `HKEX`, `BTCUSDT` and
  `BINANCE`. A sum of symbols has no exchange. `{{strategy.order.comment}}` is the order's id where the script gives no comment.
- Different here: a script is run when the source has new prices, every second or two, not on every trade; what holds for an instant between two looks
  is missed. With `calc_on_every_tick` an order placed within a bar fills at the next bar's first price, not at the next trade.

Checked by `TestWhenAScriptIsHeard`, `TestAnAlertBeginsWithinABar`, `TestTickerAndExchange`, `TestAnOrdersComment` (`server/internal/alerts`),
`TestAStrategyIsHeardAtTheClose` and `TestBarsSeenLive` (`upstream/work/pine`). How it should be is what is generally known of the language; the
official pages were not read for it.

Holidays and short days are known of the New York stock exchanges: for US stocks and funds, the S&P 500, the Dow Jones, the
Nasdaq Composite and the VIX. On a short day the regular session ends at 13:00, the after-hours at 17:00 and the VIX at 13:15.
They are worked out from today's standing rules (`upstream/work/market/uscalendar.go`), which for 2026 to 2028 give the days the
NYSE has announced. Closures for a single occasion are not among them, and in the past, when the rules were others, a day may end
at 13:00 here that did not. A bar of a day that the rules call a holiday ends at 16:00.

Not known here: holidays and short days of all other markets, American futures and the dollar index among them. There a week that
ends on a Thursday counts as complete from its Friday's close on when it is the newest, and with the Thursday later; on a short
day what other markets did until the usual close is taken as known. Positioning reports that a closed government held up for weeks are dated as if they had come in time.

## Strategies

| Area | State | Differences |
|---|---|---|
| Declaration defaults | yes | As documented: capital 1,000,000, one contract, FIFO, margin 100 % in v6 and 0 before |
| entry, order, exit, close, close_all, cancel, cancel_all | yes | Market, limit, stop, stop-limit, trailing; pyramiding; `qty_percent`; exits share out the position in the order of the calls |
| Path of the price in a bar | yes | Open → nearer of high and low (low when equally near) → the other → close. An exit sees only the path after its entry |
| OCA groups, `close_entries_rule`, `strategy.risk.*` | yes | |
| `process_orders_on_close` `calc_on_order_fills` `use_bar_magnifier` slippage, `backtest_fill_limits_assumption`, commissions | yes | The magnifier needs smaller bars from the host. Order prices are not rounded to the tick |
| Margin calls | yes | Four times what is missing, checked at the four points of a bar. An entry the account cannot pay is refused (`Rejected`) |
| `currency`, `convert_to_*` | yes | The server converts with the daily closes of the currency pair, the last one before a bar; dollar coins count as dollars. Without a rate the account stays in the symbol's currency, with a note in the tester |
| `calc_on_order_fills` in history | yes | After an order has filled at the open, the nearer or the farther end of the bar the script runs again there, with the prices of the whole bar, and its market orders fill at that same point |
| `calc_on_every_history_tick` | yes | The script runs at the open, the nearer end, the farther end and the close of every bar (with the magnifier at the end of each smaller bar), whether orders filled or not. Each run sees the high, low, close and volume of the whole bar, as measured on the platform: that is a look into the future. The property is in the tester's settings |
| `fill_orders_on_standard_ohlc` | no effect | Strategies always trade on the real bars here |
| `calc_on_every_tick` | yes | The newest bar is run on every update either way; without it, what is ordered at the close (`process_orders_on_close`) fills only once the bar is complete |
| `strategy.*` variables, `closedtrades.*`, `opentrades.*` | yes | Trades beyond 9,000 are kept, not trimmed |
| Statistics | yes | Sharpe and Sortino from monthly returns, 2 % a year risk-free by default; formulas in `stratstats.go` |

## Older versions

`upstream/work/pine/oldcalls.go` says an old call in today's words before it is compiled; tests: `oldversions_test.go`, a pair of scripts for each change.

| Of version | What still means what it did |
|---|---|
| 1 and 2 | `x = nz(x[1]) + 1` and a variable used above its definition; `security` looks ahead unless told otherwise |
| 1 to 3 | Bare names: `red`, `line`, `circles`, `dashed`, `tickerid`, `period`, `n`, `isintraday`, `sunday`, `integer` …; `color(red, 50)`; the plainer colours of that time (`red` is #FF0000) |
| 1 to 4 | Functions without `ta.`, `math.`, `str.`, `request.` (`max(a, b)` is `math.max`); `study` and its `resolution`; arguments in the order and by the names of that time; `input(type = …)`; `iff`, `offset`, `tostring`; `rsi(up, down)` with two series; `strategy.entry(id, true)`; numbers as conditions |
| 1 to 5 | `transp` (fills and backgrounds without one are 90 % transparent up to version 4); `when`; `and` and `or` always work out both sides; a bool can be na; the bound of a `for` is read once; `timeframe.period` is `D`, not `1D`; margin 0 %; `5 / 2` is 2 in version 5. For versions before 5 we have no sure source and leave it at 2.5 |
| 6 | The colours `red`, `teal` and `yellow` changed: #F23645, #089981, #FDD835 |

## More lenient than the reference

These run here and are refused there, so a script written here may need a change elsewhere: numbers where a bool is asked for and the other way round in
version 6; `when` and `transp` in version 6; `point.field[1]`; a length that changes from bar to bar in `ta.ema` and the like; a field of an object that is na (it is
na); a script that draws nothing; `strategy.*` variables in an indicator, and orders there (skipped with a warning); negative array indices before version 6. An unknown function or variable is an error with its name, line and column.

Every message of the engine is there in English and in Chinese; the page shows the one of its language.

## The editor

CodeMirror 6 with our own highlighter (`web/src/features/pine/lang/tokens.ts`). Suggestions, parameter hints, help and the reference panel read one
table, `GET /api/pine/reference`, generated from the engine's own function list with descriptions in English and Chinese in our words. While one types the
server compiles the text (`POST /api/pine/compile`; half a second after the last key) and the editor marks all errors and warnings.
The formatter changes spaces and tabs only. The converter renames what is certain from version 1–5 to 6 and lists what a person has to decide
(`when`, `transp` with a computed colour, a bool that is na).

## Not checked against another implementation

There is no reference engine to compare with. Where the public documentation leaves something open (ties of high and low, rejected entries, ranks of
ties) the choice above is ours.

## What changed for scripts, by version

### 0.5.0 (compared with 0.4.0 as it ran on 23 December 2026)

The scripts of the library give the values they gave before. A script of one's own changes where it uses one of these:

| Name | Before | Now | Who notices it |
|---|---|---|---|
| `ta.bbw` | a ratio, 0.04 | in percent, 4 | everyone who uses it: a threshold has to be 100 times as large |
| `ta.hma` | the root of the length to the nearest whole number | rounded down | who uses a length of 3, 7, 8, 13 to 15, 21 to 24, 31 to 35, 43 to 48 and so on (the root's fraction is 0.5 or more): the line follows a little sooner and starts a bar earlier. Not 9, 16, 20, 50, 55, 100 or 200 |
| `ta.percentrank` | compared with length − 1 values before the bar | with as many as the length says | everyone who uses it: slightly other values, the first one a bar later |
| `ta.mfi` | na where nothing in the window fell | 100 | who uses it with short lengths, or in long rises |
| `alert()` in a strategy | also while a bar went on | at the close, unless `calc_on_every_tick = true` | who has an alert on such a strategy: it comes later, and not for what is gone by the close |
| `barstate.isrealtime` in an alert | false at a bar's close | true at the close of a bar that was followed as it traded | who asks for it together with `barstate.isconfirmed`: that never fired |
| `alert.freq_once_per_bar_close`, `barstate.isconfirmed` in an alert | 5 seconds after the bar's end and the source's delay | when the source has the last prices: see “How long a close takes” | who has alerts at the close: some come up to two and a half minutes after the end, on the right prices |
| `{{exchange}}`, `{{ticker}}` | OpenBar's own: `US` and `AAPL`, `CME` and `NQ`, `HKEX` and `00700` | `NASDAQ` and `AAPL`, `CME_MINI` and `NQ1!`, `HKEX` and `700` | who has a program that reads the messages |
| `{{strategy.order.comment}}` | empty without a comment | the order's id then | the same |

### After 0.6.0 (compared with 0.6.0)

| Name | Before | Now | Who notices it |
|---|---|---|---|
| `str.tostring(x)` without a pattern | up to eight decimals | up to ten | who shows a number with more than eight: labels, tables and messages of alerts are longer. `format.mintick` or a pattern keeps it short |
| `str.tostring(x, "#.0;(#.0)")` | the second pattern was not read | it is the one for numbers below 0 | who has such a pattern |
| `str.format` | halves rounded up | to the even neighbour, as `{0,number}` does there | 0.125 with `#.##` is 0.12 |
| `calc_on_order_fills = true` in history | the script ran again only at the next point of the bar | at the point where the order filled | who tests such a strategy: orders placed after a fill come one point sooner |
| `varip` arrays, maps, matrices, objects, and `varip` fields | went back at each update of a bar | keep what they hold | who counts ticks or volume within a bar |
| `table.cell` and the like outside the table | nothing drawn | stops the script, with the column and the row | who has a table smaller than what goes in |
| An argument that a function does not have, a word that is no constant (`style = "foo"`), a method that a drawing does not have, a line that ends in an operator and goes on without indentation | a warning, or nothing | an error with line and column | who has a mistake there: the script does not run until it is repaired |
| Arrays at their edges | an index that is na stopped the script; `every` of an empty array was true; `fill` and `slice` counted negative indices from the end; `binary_search_leftmost` of a value below all was −1; a percentage above 100 was taken for 100; `sort` put na last in either order | na is let pass, see `array.*` above; false; the script stops; 0; the script stops; na is the largest number, so first in descending order, and the smallest text | who relied on it. Scripts from elsewhere behave as they did there |
| `{0, number, #.##}` in `str.format` | the space before the pattern was dropped | it is written, and a small negative number is `-0` | who writes the placeholder with spaces: the text has two |
| How much a script holds | no limit on objects: a chain of 2.4 million ended the program | 500,000 arrays, matrices, maps, points and objects at a time, 128 MB in all without their texts; past that the script ends with an error (ours, the platform's limit is not known to us) | nobody we know of |
| `calc_bars_count` | read and ignored | the script runs on that many bars | who has it: values before them are gone |
