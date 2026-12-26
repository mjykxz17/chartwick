# Pine Script support

What the engine in `upstream/work/pine` runs, held against the public v6 language reference. "Yes" means there is a test whose expected values come
from the definition, not from the engine. "Partly" says what differs. The tester panel is not covered here. How a host connects data: `upstream/work/pine/README.md`.

## Language

| Area | State | Differences |
|---|---|---|
| Versions 1–6 by `//@version` | yes | Scripts of versions 1 to 5 run as pasted, see “Older versions” below. Without a version line a script is of version 1; one with `indicator(`, `ta.`, `request.` … may use old and new names side by side |
| Types int float bool string color, qualifiers | partly | Qualifiers are read; a series value where a simple one is asked for is an error only where the engine needs a fixed one. An argument of a wrong type is a warning with line and column, and the script runs. A name that a function does not have, one argument too many, a missing one and a word that is no constant of the parameter are errors |
| v6: bool never na, lazy `and`/`or`, `5 / 2 = 2.5`, dynamic requests | yes | Lenient: a number as a condition and `na(bool)` are accepted |
| History `x[n]`, `var`, `varip` | partly | In an `if`, a loop or behind `? :` a variable declared there, a parameter of a function called there and an expression have a past of the bars on which the script came by, as the manual describes it: `x[1]` is what it was the last time, however many bars ago. Built-in variables and expressions made of them only keep the past of every bar. So do expressions of variables and operators outside of blocks, also behind an operand that is passed over. A condition known before the first bar, as a setting, is no such place. A `varip` array, matrix, map or object and a `varip` field of a type keep what they hold through the updates of a bar; a drawing made on the bar goes back with it, and a varip variable that held one is na |
| if, switch, for (`by`, bound read each time in v6), for…in, while, break, continue, once | yes | |
| Functions, tuples, overloads, default arguments, methods on every type | yes | |
| type (UDT), enum, `copy`, history of objects | yes | |
| array, matrix, map of every element type | yes | As documented an element cannot itself be a collection; put it in a type |
| Triple-quoted strings, line wrapping | yes | |
| library, import, export | yes | `import <anyone>/<Name>/<version>` finds the libraries saved on this server by the name in `library()`, each of the last 50 saved versions by its number; rings and missing versions are errors at the import line. At most 50 libraries, 10 deep, 1 MB of source together. Published community libraries are not reachable, but for `TradingView/ta/<any>`: under that name are functions of our own (`upstream/work/pine/libs/ta.pine`), written from the published formulas. One that is not among them is named in the error. `vStop`, `vStop2`, `stc`, `szo`, `rwi`, `frama`, `ft` and `t3Alt` are described only in outline: ours may give other numbers than the original, and a warning says so |
| Errors | yes | Line and column at compile time and run time, several compile errors in one pass, warnings list. A name nearly right is answered with the one that is meant (“Unknown cloze: is it close?”), a missing argument by its name, and signs of other languages (`&&`, `{ }`, `return`, `x++`) with how Pine writes it |
| Limits | partly | Ours: steps and array elements per run (work on long arrays and texts counts by length), 16M numbers kept by the bar, expressions 1,000 deep, regular expressions of 4,000 instructions, 40 requests, 100,000 bars a request, 500,000 in all. The documented 64 plots and 500 ms a loop are not enforced |
| Comparisons | yes | Two numbers no more than 0.0000000001 apart are equal, at any size, and neither is the larger: `0.1 + 0.2 == 0.3`. (The manual says they are rounded to nine digits after the point; those who measured it found this distance.) With na none of `==` `!=` `<` `>` `<=` `>=` holds, so `x != x[1]` is false on the first bar; `x == na` written so is `na(x)`, with a warning |
| Warnings of what does not compile elsewhere, or gives something else than one thinks | yes | `x = na` without a type; two members of an enum with one title; `const` changed; a function that changes its parameter or a variable outside of it; a number as a condition in version 6; `ta.*` and functions that look back, called where they do not run once on every bar (in `if`, loops, `? :`, behind `and` and `or`). The script runs here all the same |

## Functions and variables

| Namespace | State | Differences |
|---|---|---|
| `math.*` | yes | `random` is repeatable with a seed; its numbers are not those of other platforms |
| `str.*` | yes | Regular expressions are Go's (no look-around, no back references). na in a concatenation is empty text. `str.tostring(x)` has up to ten decimals. A letter that means nothing in the pattern of `str.format_time` stops the script with that letter; text goes in single quotes. `str.tonumber` does not read `1e5` (na), `str.tostring` knows no pattern with `E0` |
| `array.*` `matrix.*` `map.*` | yes | `percentrank` divides by n − 1. An index that is na: `get` and `remove` give na, `set` does nothing, `insert` appends; `fill` and `slice` take it for the begin or the end, and stop the script for an index below 0 or past the end. An eigenvalue that is not real is na |
| `color.*` | yes | |
| `ta.*` | yes | A value that is na is left out: `ta.sma(x, 20)` is of the last 20 values of x that are numbers, and na on a bar where x is. Where the original goes by bars it does here (`linreg`, `alma`, `swma`, `dev`, `cci`, `correlation`, the percentiles: na while an na is in the window; `wma`: the value before counts again). `highest`, `lowest`, their `…bars`, `median`, `mode` and `cog` hold on such a bar. In an `if` or a loop a call knows only the values of the bars on which it ran, with a warning. `rising(x, n)` is n steps up in a row. `cross` remembers on which side it last was, and `crossover` and `crossunder` pass over na. Of equal values `pivothigh` and `pivotlow` take the newest; where a source begins there may be fewer before one. `rci` is the correlation of the ranks, equal values sharing theirs. `percentrank(x, n)` compares with the n values before the bar, itself not among them, so its first value is on bar n. `bbw` is in percent, `kcw` a ratio. `kc` and `kcw` begin with the second bar's true range. `hma` rounds both its lengths down, as Hull's formula does. `mfi` is 100 where nothing in the window fell. Anchored `vwap` with bands included |
| `time`, `time_close`, `timestamp`, `year` … `weekofyear`, `time_tradingday` | yes | Time zones by IANA name or `UTC±h`. `time_close` is the end of the session where the hours are known: 16:00 for a day of a US stock, 13:00 on a short day. After that `session.ispostmarket` holds. Holidays and short days are known for US stocks and indices, the VIX and the CME's futures only |
| `timeframe.*` `session.*` `barstate.*` | yes | `session.*` needs `SymbolInfo.Hours`. Tick timeframes do not exist here |
| `syminfo.*` | partly | Known: ticker, type, currencies, description, time zone, tick, session. Of US stocks also the company's name, sector and industry (GICS words, others than the reference uses) and `shares_outstanding_total`, out of the table of stocks: the filed number, or one of three digits. Employees, holders, floating shares, recommendations and targets are na: no free source |
| `chart.*` | partly | The visible range comes from the page; scripts that read it run again shortly after the view has moved. Elsewhere (alerts, lists) it is the first and the last bar |
| `input.*` | yes | All 13 kinds with options, groups, `active`, `confirm`. Those of one `inline` share a line: a warning tells when several of them have a title, for its later fields then stand behind names of other lengths. The first field of every row stands in one column; one with `title = ""` has no name before it and is called “Lengths 2” where a name is needed (tooltip, optimizer); of several tooltips the last is shown |
| `log.*` `runtime.error` | yes | The newest 500 entries with bar, time and line, in the editor and in the panel “Script output”; filtered by level, words and line of the source |
| `alert()` `alertcondition()` order alerts | yes | `Machine.AlertEvents`; placeholders as documented, also `{{strategy.*}}` |
| `plot*` `hline` `fill` `bgcolor` `barcolor` | partly | All styles, `linestyle`, `trackprice`, `join`, `offset`, `show_last`, `display`, `force_overlay`, per-plot `format`/`precision` are shown. `editable` is read and ignored |
| `label` `line` `box` `table` `linefill` `polyline` `chart.point` | partly | All of it is shown, with tooltips. A box or table text that does not fit is cut at the edge. Of several tables at one position the newest is shown. Tables can stand below the chart instead, as text |
| `indicator()` | partly | Every argument is known. `calc_bars_count` runs the script on that many of the newest bars, so `bar_index` starts at the first of them. `max_bars_back` and `dynamic_requests` are read and have no effect: history reaches back as far as there are bars, and requests may always change. `timeframe`, `timeframe_gaps` and the choice in the settings are applied by the server: the script runs on those bars and its plots are put on the chart's. Drawings are placed by their time |
| `bid` `ask` `aggressor_side` | na | No tick data. `aggressor.buy` and `aggressor.sell` exist |
| `tile.*` (December 2026) | yes | `tile.table` with `header_cell`, `cell` and `clear`, `tile.chart` with `plot`, `push_x`, `set_y`, `length`, `clear` and `reset`, `tile.format.*`; written after the manual's page “Tiles”. They stand in the panel “Script output” below the chart, not on it, and show what they hold on the newest bar |

## Requests

| Function | State | Differences |
|---|---|---|
| `request.security` | yes | Other symbols, higher, same and lower timeframes, gaps, lookahead, tuples, objects, arrays, user functions, nested requests, `currency` when the host has rates. Bars that are complete get confirmed values, the newest one while it goes on the bar going on: see “What is known when”. Not possible: drawings, `plot()` results. `calc_bars_count` is read and has no effect: all bars are worked out |
| `request.security_lower_tf` | yes | Of the newest 100,000 smaller bars (the server gives 20,000) |
| `ticker.*` | yes | Heikin-Ashi, Renko, line break, Kagi and point & figure are built from the bars at hand, so bricks can differ from a chart with a longer history |
| `request.dividends` `splits` `earnings` `currency_rate` | yes | Events are those of `/api/events` (US stocks), dividends and splits from their day on, earnings from the day after; `dividends.net` is na, `earnings.standardized` is the actual figure. Rates are the daily closes of the pair, known from the end of the day on |
| `request.financial` | yes, US stocks | Figures of the SEC's company facts as first filed, from the day after the filing on; `FQ`, `FY` and `TTM`. Ids and limits are in `docs/ENGINE-GAPS.md`; others are na |
| `request.financial` of a coin | own ids | `COIN_FEES`, `COIN_REVENUE`, `COIN_TVL`, `COIN_SUPPLY`, `COIN_ADDRESSES` (with a balance), `COIN_ACTIVE_ADDRESSES`, `COIN_TRANSACTIONS`, `COIN_HASH_RATE` (TH/s), `COIN_MVRV`, with the period `"D"`: the figure of a day (UTC), from six hours after its end on. In US dollars where it is money; na where no source has it. The ids are ours |
| `request.economic` | 25 fields of the US, twelve of all countries | For `"US"`, by month for 20 years, from the Bureau of Labor Statistics: `CPI` `CCPI` `IRYY` `IRMM` `CIR` `CPIT`, `PPI` `CPPI` `PPIMM` `PPIYY`, `IPRI` `EP`, `UR` `YUR` `LFPR` (also `LPR`) `UP` `EMR` `EMP`, `NFP` `NPP` `MP` `GPA` `AWH`, `JO`. A value counts from the minute of its release, 8:30 or 10:00 in New York, by the bureau's own calendar back to 2006, with the days the shutdowns of 2013 and 2025 moved; it is the figure as revised since. For all countries, by ISO code with two letters: `GDP`, `GDPYY`, `FYGDPG`, `IRYY`, `UR`, `LFPR`, `INTR`, `INBR`, `POP`, `IPYY`, `RSYY`, `CAG` from the tables of the page "Economies of the world" (`EU` is the euro area here), counted from July after the year, two months after the quarter, one month after the month, or from when they were read. Other figures are na: names whose meaning differs from what we have (`AHE`, `GDPPC`, `GBP` and others) are left out on purpose |
| `request.seed` | partly | Only when the host knows the symbol. In the original it reads a repository of files that somebody keeps elsewhere; OpenBar has no place for a reader's own series, so there is nothing it could read here |
| `request.footprint` | yes, estimated | From bars of a minute (of an hour on charts of more than an hour whose bars do not end on the minutes at hand): each bar's volume is spread evenly over the rows it touched. What of it was bought is what the source says (pairs and perpetuals of Binance). Everywhere else it is an estimate: all of it when the bar closed above its open, else above the close before it, else as the bar before. Elsewhere scripts get the estimate for coins too, so their figures there are others. The same numbers as on the footprint chart and in its alerts (`testdata/footprint.json`). All methods of `footprint` and `volume_row`. An imbalance is strictly more than the percentage. na where no smaller bars reach; before version 6 na with a warning |
| `request.quandl` | no | na with a warning |

## What is known when

A test on the past is worth something only when no bar has a value that nobody knew as it closed. This is when values
count, and how each line was checked. “At closing” means: `TestAClosedBarIsHistory`
(`server/internal/indicators/known_test.go`) runs a script on 14 charts (US stock 1h, 4h, extended 1h, 1D, 1W; future 1h
regular, 4h, 1D; coin 4h, 1D; currency 1D; Hong Kong 1h, 1D; index 1D) as the market was when a bar had just closed, again
in bar replay, and again days later, and compares the values. `TestTheLibraryIsHistory` does the same with all plots of all
indicators of the library and the orders of its strategies.

| What | Known from | Checked by |
|---|---|---|
| A bar | the end of its session, not the next opening: a stock's day at 16:00 New York, a future's at 17:00, a currency's or a coin's at midnight of its clock; a week with its Friday. The last hour of a stock's day is half an hour | at closing; `TestAStocksDayEndsAtItsClose` |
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
| Alerts at the close of a bar | when the bar has its last prices: see “How long a close takes”. When the source changes before the bar is complete the later of the two counts | `TestACloseIsJudgedOnItsLastPrices`, `TestABarOfALateSourceIsNotOverByTheClock`, `TestTheCloseFromTwoSources`, `TestLateIsTheSourceInUse` |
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
| Tencent: indices of New York | 23 s; 55 closes in 58 changed after the next bar had begun, by 0.022 % at the most (24 December, two indices) | 45 s | 35 s |
| Tencent: Hong Kong while Eastmoney does not answer | not measured | 30 s | 25 s |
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

Holidays and short days are known for US stocks and indices, the VIX and the futures of the CME: a week that ends on a Thursday
is complete at its close, and a day that ends at 13:00 then. Of the futures the minute is not known, so their short days count as
over an hour late at most. They are not known for other exchanges: there such a week counts as complete from its Friday's close
on when it is the newest. Positioning reports that a closed government held up for weeks are dated as if they had come in time.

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
| Statistics | yes | Every definition with its source: [STRATEGY.md](STRATEGY.md#figures). Sharpe and Sortino are of what the trades of each month made, 2 % a year risk-free by default. Ours alone: these two by days in tests under 60 days, and drawdown and run-up at bar closes, whose peak has open profit in it |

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
What the script itself names is told of as well, under the pointer, in the hints and in the suggestions: `half(float x, float y = 1) → [float, bool]`, the types from the
last check that found no error (of a function, from its calls; one never called has none), and what the comment above it says by `//@function`, `//@param`, `//@returns`, `//@variable`,
`//@type`, `//@field`. The types are without `const`, `input`, `simple` or `series`.
Behind `import` the saved libraries are suggested as `me/Name/version as Name`, and behind that name what they export, with parameters and comments. These come from the newest version of the library, also
when the script imports an older one; what is compiled is the version that is written.
A strategy that is run from the editor leaves the editor in its place; the button in the line below the text opens its report. A saved version can be restored, or opened as a new script beside the present one.
Brackets and quotes close by themselves (not in a comment, in a text only the quotes) and go round what is selected. Enter within `x = a + b` puts brackets round the whole expression, in which
lines may be broken anywhere; not where it stands in brackets already, or begins with `if`, `for`, `while`, `switch`. Behind the last bracket the next line stands where the statement began.
The formatter changes spaces and tabs only, and nothing in a text of three quotes. The converter renames what is certain from version 1–5 to 6 and lists what a person has to decide
(`when`, `transp` with a computed colour, a bool that is na).

## Not checked against another implementation

There is no reference engine to compare with. Where the public documentation leaves something open the choice above follows what the authors of
PyneCore 6.18.1 (Apache-2.0) measured on the platform and wrote into its source, or is ours (rejected entries). On 24 December 2026 about 60 functions of `ta.*`
were compared bar by bar with a calculation of our own in Python, written from the definitions and those notes, on 400 bars of three sources: prices, prices with many equal
ones, and prices with gaps.

## What changed for scripts, by version

### 0.2.0 (compared with 0.1.0)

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

### 0.3.0 (compared with 0.2.0)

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

### 0.4.0 (compared with 0.3.0)

Nothing changes for a script that gives `ta.*` prices without gaps, but for the rows that say so.

| Name | Before | Now | Who notices it |
|---|---|---|---|
| `ta.*` and `math.sum` of a source that is na on some bars, as in `ta.sma(up ? close : na, 10)` | na while one was in the window; `ta.ema`, `ta.rma`, `ta.rsi` began anew after each | of the last values that are numbers | who has such a source: lines that were mostly holes are there now |
| `ta.*`, and `x[1]` of a parameter or variable of a function, in an `if`, a loop or behind `? :` | `ta.*` read from the source's own past where it could; `x[1]` was na when the bar before had been passed over | both know only the bars on which they ran, as elsewhere, and a warning says so | who calls such a function there: other values. Worked out at the top level it is as before |
| `ta.rising`, `ta.falling` | above each of the last n values | n steps in the same direction, one after the other | everyone who uses them with a length above 1: true less often (about one bar in nine, with 2) |
| `ta.cross` | also true when a line left the other one on the side it came from | only when it changes sides | who compares prices that are often equal |
| `ta.pivothigh`, `ta.pivotlow` | none where a bar before had the same price | the newest of equal ones (equal: but for rounding) | who marks pivots: a few more, also in the library's scripts that stand on them (zigzag, fractals, divergences, chart patterns, Elliott waves, trend lines) |
| `ta.rci` | a formula for ranks that differ, also where values are equal | the correlation of the ranks | the same values unless some in the window are equal |
| `ta.kc`, `ta.kcw` | began with the first bar's range | with the second's | the first bars after the beginning only, some 30 with a length of 5 |
| `ta.mfi` of a window in which nothing changed | na | 100 | hardly anyone |
| `==` `!=` `<` `>` `<=` `>=` | to the last bit | equal up to 0.0000000001 apart | who compares sums: `0.1 + 0.2 == 0.3` holds now |
| `x != y` where one of them is na | true | false | `trend != trend[1]` is no longer true on the first bar |
| `request.economic` of the US | from the 11th, 16th or 20th of the next month on | from the minute of the release | who tested with it: some values had been known up to weeks too early (2008 to 2010, 2013, 2015, from autumn 2025) |
| `strategy.max_drawdown`, `_percent`, `strategy.risk.max_drawdown` | the peak was the highest equity, with open profit | the most the capital with all closed trades has been | nearly every strategy: a smaller drawdown |
| `strategy.max_runup`, `_percent` | from the lowest equity, in percent of it | from the least at an entry, in percent of the upper end | nearly every strategy |
| `strategy.netprofit`, `grossloss`, `avg_trade`, `avg_losing_trade`, `openprofit` while a position is open | its entry's commission was in `openprofit` | it is a loss already, and not in `openprofit`; `strategy.equity` is the same | who pays a commission |
| `profit_percent`, `max_runup`, `max_drawdown` of a trade, `avg_*_percent` | without the commission of the entry | with it: percent of what the entry cost, and the excursions less that fee | who pays a commission |
| Sharpe, Sortino in the report | months of the equity; Sortino by the deviation below 0 | months of the closed trades; below the risk-free rate | everyone: other values, Sortino mostly lower |
| a width, border or place that is na or infinite, `input.float(na)` | the whole answer failed | a width is 1, an object without a price is left out, the setting begins empty | who had such a script: it runs now |
| `x[n]` with n above 2 billion | an error | na | hardly anyone |
| `request.footprint` | na | what was bought where the source tells, else an estimate from smaller bars | who has a script with it |

After going back to the version before, a script with `tile.*` stays saved and says that it does not know the name, and `request.footprint` is na again.
A comparison that comes out differently now can also change a colour: `close > x ? color.green : color.red` on a bar where the two are the same but for rounding is red now, always, and was one or the other by chance.

### 0.12.0 (compared with 0.4.0)

There is no 0.5 to 0.11, see the [change log](../CHANGELOG.md).

| Name | Before | Now | Who notices it |
|---|---|---|---|
| `high`, `low` and what is made of them, on bars within a day of one price a minute | nothing was said | a warning with the line; for some indices the bars themselves have better highs and lows from the day the chart names on ([which](DATA-SOURCES.md#indices-within-the-day-one-price-a-minute)) | who runs a script on an index: ATR, Supertrend and `hl2` can differ from before on new bars |
| `time_close` of daily bars in New York before 1998 | a day late on some days | at the close of the day | who tests on very old bars |
