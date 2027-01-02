# What Chartwick does

The [README](../README.md) shows it in pictures; this is the longer list. Where a function has a page of its own, it is linked.

## Charts

- 21 types: candles, hollow and volume candles, bars, line, line with markers, step line, area, high-low-close area, baseline, columns, high-low, Heikin Ashi, Renko, line break, Kagi,
  point & figure, range bars, footprint, time price opportunity and session volume profile.
- 1 to 16 charts in a layout, linked by symbol, interval or crosshair. Layouts and drawings of two devices are merged.
- Drawings: lines and channels, Fibonacci and Gann, patterns and Elliott waves, long and short positions, shapes, texts and icons, volume profile and anchored VWAP; also options with up to
  eight legs and the expected move, worked out from a model and not from quotes.
- Comparison of symbols, and formulas made of several symbols.
- Bar replay, with a paper account of its own.
- Menus on a right click, on a long press on a phone. Undo also brings back a closed chart.

## Indicators and scripts

- A library of 239 scripts, 218 indicators and 21 strategies, each checked against an independent calculation in Python: [how, and with what error](INDICATORS.md). One of them, analysts' price
  targets, waits for a source of its data and is not in the catalog yet. Two more indicators come from OpenBar.
- An editor for your own indicators and strategies in Pine Script: [what the engine knows](PINE-SUPPORT.md), [what it does not](ENGINE-GAPS.md).
- A strategy tester with orders, commissions, slippage, margin and a report: [rules and figures](STRATEGY.md).

## Alerts

- The server judges them, also while the page is closed: on prices, drawings, indicators and scripts, fills of a strategy, moves of so many percent, figures and reports of companies,
  filings, news, and what enters or leaves a saved screen.
- They reach you in the page, by push message, by e-mail through a mail server of yours, and by webhook. There are quiet times.
- A report card tells for each alert what the price did in the day, week and month after it fired, and whether that is more than it does anyway. [What is measured](OUTCOMES.md).
- Push messages and mail were tested with stand-ins, not through real services.

## Portfolios and paper trading

- Transactions in several currencies, converted at the rate of their day; time-weighted and money-weighted return, dividends, splits, a benchmark: [rules and formulas](PORTFOLIO.md).
- Paper trading with several accounts. Its trades can be taken over into a portfolio. There is no connection to a broker.

## Markets

- Screener, small charts and heat map of US shares, funds and coins; market breadth and movers.
- Company figures; a news page with titles and links to the stories; calendars of earnings, dividends, splits and economic figures; yields.
- Shares of Hong Kong, China and Japan are found by search. The screener has them only with [a list of your own](EXTRAS.md).
- World economy: 37 figures of countries, as a map, a table and lines, from the World Bank, the OECD, Eurostat and 12 central banks. They can be put on a chart too.
- Option chains of bitcoin and ether, off until you turn them on in the page.

Where all of this comes from, and what each source allows: [DATA-SOURCES.md](DATA-SOURCES.md).

## Your server, your browser

- One program with the page inside, and one folder with your data. It asks for no account and no key.
- One user with a password, two-step sign-in if you want it. The browser is told to talk to your server and to nothing else.
- A phone has a layout of its own; the page can be put on the home screen.
- English and Chinese, light and dark.
- Backup of your settings and lists to a file, and back.
- A folder for things of your own, as pictures, Pine scripts and a first watchlist, which the server reads at the start: [EXTRAS.md](EXTRAS.md).
