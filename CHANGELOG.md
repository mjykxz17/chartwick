# Changes

The newest version is at the top. Dates are year-month-day.

## Not released yet

A report card for your alerts, and repairs that others found, each taken from a pull request in whole or in part.

### Added

- Alerts: a third tab, "Report card". It shows for each alert what the price did in the day, week and month after it fired, and compares that with what the same symbol does anyway: an alert stands out, is no different so far, or has fired too seldom to say. A click opens every firing as a dot and in a table. It begins with what the log still has;
  from now on 10,000 firings are kept for it in `data/alerts_past.json`. What you delete from the log is gone there too ([details](docs/OUTCOMES.md)).

### Repaired

- Panels: the edge of the one at the right could be held only by the few pixels at its very top, now along its whole height. The edge of the one at the bottom lies on its border, no longer three pixels above it. Found by BBQ4ever ([pull request 9](https://github.com/mjykxz17/chartwick/pull/9)).
- Visual order: "Bring to front" on the bars and "Send to back" on an indicator did nothing to scripts that draw only boxes, lines, labels, marks or a background and no curve. They now lie where the order says, and nothing comes to the front any more because the pointer is on it. Found by BBQ4ever ([pull request 12](https://github.com/mjykxz17/chartwick/pull/12)).
- Price scale: one that was dragged jumped back to the prices in view when an indicator was added or taken away. Found by JasonleeQAQ ([pull request 1](https://github.com/mjykxz17/chartwick/pull/1)).
- Pine Script: a variable may have the name a library is imported as, `for e in …` beside `import … as e` for example. Found by BBQ4ever ([issue 6](https://github.com/mjykxz17/chartwick/issues/6), [pull request 7](https://github.com/mjykxz17/chartwick/pull/7)).
- **Pine Script: `(-x)[1]` behind an `and`, `or` or `? :` is now `-x` of the bar before**, no longer of the last bar on which the script got that far. This holds outside of blocks and for expressions of variables and operators; scripts that have one can give other values than before. JasonleeQAQ tried it in the original
  ([pull request 1](https://github.com/mjykxz17/chartwick/pull/1), [details](docs/ENGINE-GAPS.md)).
- `make test` failed from 27 December 2026 on: a test of the sign-in went by the real date, and since 1 January one of the graphs did. Found by BBQ4ever ([pull request 8](https://github.com/mjykxz17/chartwick/pull/8)). Two more would have failed from 6 January 2027 and in 2028; a browser test of a company's dividends had the same fault.

### Changed

- A new icon: five price candles that form a W. It is in the browser tab, in a tab with a colour too, on the home screen, in push messages and on the page that says that the server cannot be reached. A phone that has Chartwick on its home screen can keep the old one until it is added again.

## 0.12.1 - 2026-12-26

Four repairs. Nothing in how your data are stored has changed.

### Repaired

- Strategy tester: closed while a report was on its way, it stayed at "Loading…" when it was opened again, until the next price or a press on "Test again". After a change of its inputs it showed the figures of before for some seconds.
- Script editor: what a run warned of (highs and lows that are too small, for example) could go away again when the script had been put on the chart right after typing.
- Script editor: what the conversion to version 6 had to say went away after a second or two.
- Graphs: with several companies on one page, one of them could now and then be missing for a minute, as if its source did not answer.

### Known

- Drawings: on slow processors a chart with option drawings moves a little less smoothly than one with long positions. That was so in 0.12.0 too.

## 0.12.0 - 2026-12-26

Two lines of development have been joined in this version, so its number is higher than both. That is why there is no 0.5 to 0.11 here.

### New

- Indices whose sources have one price a minute (the S&P 500, the VIX and six more while Yahoo does not answer, shares and indices of Hong Kong while Eastmoney does not): the chart says that highs within the day are too low and lows too high, and a script that uses them warns of it. The same for futures from Sina, whose prices within the day are smoothed and are no trades
- Better highs and lows for these eight indices: while one is followed, by a chart, a watchlist or an alert, the prices seen every 5 seconds go into its bars, and the chart says from which day on. With `CHARTWICK_KEEP_MINUTES=true` those on your watchlists are followed with no page open. `CHARTWICK_INDEX_RANGES=false` turns it off ([more, and its known limits](docs/DATA-SOURCES.md#indices-within-the-day-one-price-a-minute))
- Screener, heat map and movers of Hong Kong, China and Japan for who has a list of their shares, and names of your own for the search: both are read from the folder of extras ([docs/EXTRAS.md](docs/EXTRAS.md))
- A folder of extras for a server of your own: pictures of symbols, scripts for everybody who signs in, share lists, names for the search, and the lists and alerts a new server begins with. It is off until `CHARTWICK_EXTRAS` names it ([docs/EXTRAS.md](docs/EXTRAS.md))
- Panels, sizes and other settings that lie only in the browser can be saved to a file and read by another one: "Back up and restore", "This browser"
- A second copy beside the first, to try something: `CHARTWICK_INSTANCE` gives it a sign-in of its own, `CHARTWICK_SILENT=true` keeps it from sending anything ([deploy/README.md](deploy/README.md))
- The compose files hand on all settings, those for mail too

### Changed

- An alert at the close of a bar waits longer where Tencent stands in for New York's indices: its last price changed after the next bar had begun.
- The version is in `server/VERSION` alone; `make VERSION=…` has no effect any more.
- After a new password, and after signing out everywhere, no browser counts as a known device any more but the one in use.
- Pages on another port of the same host, and pages of other sites, get no answer from `/api/` where the browser says that it is them.

### Repaired

- **Two devices that changed the same layout at about the same time could lose one of the changes**, most easily in the first second of a page. Now both are kept, and the page stays at the place one looks at.
- A change made just before autosave was turned off is stored; before, it waited for "Save".
- The buttons to buy and sell could lie over a row of the legend after an indicator had changed its pane.
- Holidays of New York's exchange before 1998 follow the rules of their year: 332 days since 1928 were wrong, and `time_close` of a daily bar could be a day late.
- The Docker build could stop at a test that read a file outside of its folder, or in the install script of a package.
- Found by, or in part taken from, pull requests [2](https://github.com/mjykxz17/chartwick/pull/2), [3](https://github.com/mjykxz17/chartwick/pull/3) and [4](https://github.com/mjykxz17/chartwick/pull/4): a test that failed behind a proxy, autosave, the buttons to buy and sell, the holidays, the two devices, and the browser tests that GitHub now runs at every push.
- Six companies of Tokyo were in the lists with a code that does not exist (`18130` for `1813`), and had neither a price nor a logo.

### Known, and not tested

- After opening another layout and loading the page again within about 0.3 seconds, while another tab is saving, the layout from before can be the one that opens. Neither of the two is lost.
- All tests of the page ran in Chromium on Linux. Not tested: Safari and the iPhone, icons on a home screen, and push messages and mail through real services (the tests have stand-ins for them).

## 0.4.0 - 2026-12-24

### New

- Closed charts come back: undo after closing a chart or choosing a smaller layout brings it back with its drawings. Undo covers symbols, intervals, links between charts and replaced templates too
- Alerts on a move of so many percent either way, on any level of a Fibonacci drawing, on anchored VWAP, on what enters or leaves a saved screen; one message for many that fire at once, and one for what fired in a quiet time
- Stock splits: prices of alerts are converted, and the chart offers to convert drawings
- Portfolios: transactions out of paper trading, what comes soon (earnings, dividends), groups and more columns
- Paper trading: pairs of orders of which one cancels the other, dividends, the order drawn on the chart before it is sent
- Replay has an account of its own and goes one bar back; options are drawn with up to eight legs
- Screener beside the chart; calendars of announced splits, new listings and price targets; policy rates of 12 central banks, each asked itself
- Search by Chinese name, pinyin and ISIN; gold, silver, platinum and palladium against the dollar, EUR/CNY and EUR/CNH, and Bitget's pairs in every search
- 10 more indicators, 239 in all; Pine Script tables and small charts below the chart, types and comments in the editor
- Two devices at the same time: layouts and drawings are merged, and what was changed without a connection is sent later
- Phone: menus on a long press, one cross while drawing, Back closes a menu or takes back a point before it leaves the page

### Changed

- **Figures of strategies follow the published definitions**: drawdown, Sharpe, Sortino and the percentage of each trade can differ from 0.3.0.
- **The long and short tools count the value of a point of a future.** Who had set the quantity to 20 for that sets it back to 1.
- An indicator called inside `if` counts only the bars on which it was called.
- Volumes before a split are counted in the shares of today, those of indices in shares.
- The page asks for the layout and the bars at once when it starts, so that the first chart is there sooner.

### Repaired

- Opens, highs and lows of shares between 5 minutes and 4 hours could be a little off, as one source writes closes for them; now they are made of its shorter bars where it has them.
- Futures of the CME could open their day at the close of the day before.
- An alert could fire at the turn of a day for a price of the day before (currencies, coins, shares outside the US).
- After a lost connection the last bar could keep an older price, and bars could be missing in between.
- A chart that stays open for days no longer grows without end.
- Found by JasonleeQAQ ([pull request 1](https://github.com/mjykxz17/chartwick/pull/1)): requests of more than 1,000 bars that Bitget refuses, searches in Chinese that Yahoo refuses, minutes of currencies from Sina, a chart that was empty after a reload with a scale set by hand,
  a countdown that could not be read on light candles. The metals, Bitget in every search and the early requests are ideas and in part code of the same pull request.

## 0.3.0 - 2026-12-24

### New

- News page: by market, watchlist, symbol and words, with flows you can save, and marks on the time axis. At first only central banks and filings of US companies; the papers with `CHARTWICK_NEWS=true`
- Alerts on figures of companies, reports, filings, news and the levels of volume and market profiles; quiet times and presets
- Drawings of options and of the expected move, worked out from a model, not from quotes
- Market breadth and six more indicators; on-chain figures of coins, off until turned on
- Screener: conditions such as "crosses above" an average, small charts, settings of the display, names found in English and Chinese
- Bars of seconds for coins of Binance, futures without the jumps between contracts, settings of an indicator beside the chart, tables of scripts below it
- Bars of a minute can be kept day by day, with `CHARTWICK_KEEP_MINUTES=true`; the chart says how far back a source goes
- Menus on a right click where there were none; deleted portfolios and scripts can be brought back for 30 days
- Pine Script: errors name the missing or wrong argument, `calc_on_every_history_tick`, `calc_bars_count`, collections in `varip`

### Changed

- **Headlines about a symbol are off until `CHARTWICK_NEWS=true`**: in its details, as marks on the chart, in the overview and in the table of a watchlist. Before, the server asked Google News for them whenever somebody looked, and Google does not want programs there. Without the switch it does not ask Google News at all; the filings of US companies stay.

### Repaired

- A finished day that Yahoo sends without prices is taken from another source; before, the close of the day before stood in its place.
- The change of the day in the legend after a change of the symbol could be that of the symbol before.
- A script with very long chains of objects could end the whole program; there is a limit now. Only a signed-in person can run scripts.
- A backup says what it lacks; what could not be saved is sent once more before the page closes.

## 0.2.0 - 2026-12-24

### New

- Portfolios: transactions in several currencies converted at the rate of their day, returns, dividends, splits, a benchmark
- World economy: 37 figures of countries as a map, a table and lines, and an indicator that puts them on a chart
- Prices of shares of Hong Kong, China and Japan over the API; the page finds the shares by search, and has no table of them
- Pairs and pools of coins, sorting by the change in four hours; option chains of bitcoin and ether, off until turned on
- Revenue and profit by segment of US companies, off until `CHARTWICK_SEC_CONTACT` is set
- Prices outside the regular hours in the screener, conditions that compare two columns, countries of companies
- Two-step sign-in
- Docker: `docker compose up -d --build` from a clone ([docs/DOCKER.md](docs/DOCKER.md))

### Repaired

These are in 0.1.0; please update.

- What was typed in a note, or changed in a layout or a drawing, while the change before was being sent could be lost at sign-out and at a change of language.
- After a list of notes that could not be read, a new note could replace the stored one.
- The first question to the stock screener after a start could take ten seconds.
- Limits for a signed-in page: large requests, long searches in alerts, inputs of live indicators, answers of sources, redirects.

## 0.1.0 - 2026-12-23

First public version.

- Charts, drawings, layouts of 1 to 16 charts, bar replay, comparison of symbols
- A library of 221 indicators in Pine Script, each checked against an independent calculation in Python, and an editor for your own
- Strategy tester and paper trading
- Alerts that the server judges while the page is closed, push messages and webhooks
- Screener, heat map, calendars, yields, company figures and headlines
- English and Chinese, light and dark, desktop and phone
