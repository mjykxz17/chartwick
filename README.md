# Chartwick

[中文](README.zh-CN.md)

A charting and market-watching web app for one person, on your own server: charts, indicators, alerts, screener and portfolio in the
browser, on a desktop or a phone.

![The page with a chart, indicators and the watchlist](docs/pictures/desktop-dark.png)

- **Your own server, any browser.** One program with everything in one folder. No account and no key; the page talks to your server and to nothing else.
- **Works on a phone**, with a layout of its own; it can be put on the home screen and sends push messages.
- **Alerts are judged while the page is closed**, by the server: on prices, drawings, scripts, figures and reports of companies, news.
- **239 indicators, each checked** against an independent calculation in Python ([how, and with what error](docs/INDICATORS.md)). They are
  Pine Script you can read and change.

> **The data are not part of it.** Your server asks public web addresses, and most of them are not official interfaces: see
> [Data](#data) before you use it. Data can be late, wrong or missing. No financial advice.

## Install

With Docker, from a clone:

```bash
git clone https://github.com/mjykxz17/chartwick.git && cd chartwick
docker compose up -d --build
docker compose exec chartwick cat /data/setup-code   # the page asks for it once, to set your password
```

Then open <http://127.0.0.1:8787>. HTTPS for other devices, updates, backup and a forgotten password: [docs/DOCKER.md](docs/DOCKER.md).

Without Docker you need Go 1.27.3, Node.js 22.12 or newer, and make: `make run`, then `cat data/setup-code` in another shell. It is built
and tested on Linux.

**Not tested:** Safari and the iPhone (the tests run in Chromium), and push messages and mail through real services (the tests have stand-ins for them).

## What it does

**Charts.** 21 types, among them Heikin Ashi, Renko, Kagi, point & figure, footprint and volume profile; 1 to 16 charts in a layout, linked by
symbol, interval or crosshair; drawings, among them options and the expected move; bar replay, comparison of symbols and formulas of them.

![Four charts in a layout, light](docs/pictures/charts-light.png)

**Scripts.** An editor for your own indicators and strategies in Pine Script ([what the engine knows](docs/PINE-SUPPORT.md)), a strategy tester with
orders, commissions and a report ([docs/STRATEGY.md](docs/STRATEGY.md)), and paper trading.

**Portfolios.** Transactions in several currencies, converted at the rate of their day; time-weighted and money-weighted return, dividends,
splits, a benchmark ([rules and formulas](docs/PORTFOLIO.md)).

![A portfolio](docs/pictures/portfolio-dark.png)

**Markets.** Screener, small charts and heat map of US shares, funds and coins; market breadth; company figures; a news page with links to the
stories; calendars of earnings, dividends and economic figures; yields.

**World economy.** 37 figures of countries, as a map, a table and lines, from the World Bank, the OECD, Eurostat and 12 central banks. They can be put on a chart too.

![The map of the world economy](docs/pictures/economy-light.png)

**On a phone**, and in English or Chinese, light or dark:

<img src="docs/pictures/phone-dark.png" width="300" alt="A chart on a phone, dark"> <img src="docs/pictures/phone-light.png" width="300" alt="The watchlist on a phone, light">

The pictures show made-up markets and marks; the map shows figures of the World Bank (World Development Indicators, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)).

## Data

Your own server asks Yahoo Finance, Sina, Eastmoney, Tencent, Naver, crypto exchanges, CoinGecko, the SEC, the World Bank and others;
the list is in [docs/DATA-SOURCES.md](docs/DATA-SOURCES.md).

**Most of these addresses are not official interfaces.** They are not documented, may change or refuse at any time, and their
operators may not allow such use, or not for every purpose. The MIT License covers this program, not the data. **Whoever runs
Chartwick is responsible for keeping to the terms of each provider**, and for the rights to the data in their country. Do not pass the data
on, and do not run it for others.

- Some prices of US shares are up to 15 minutes late; the page says so where it is known. Yahoo refuses many data centres; the server then uses
  its other sources, which have fewer intervals and less history.
- **Shares of Hong Kong, China and Japan** are found by search. The screener has no table of them: the lists we know may not be passed on
  ([more](docs/DATA-SOURCES.md#shares-of-hong-kong-china-and-tokyo)). With a list of your own it has one ([how](docs/EXTRAS.md)).
- **Revenue by segment** of US companies is off until you set `CHARTWICK_SEC_CONTACT` to an address of yours: the SEC wants to know who asks
  for its reports. It is told to `www.sec.gov` only.
- **News** begins with central banks and the filings of US companies. Google News, Yahoo's headlines, CoinDesk, Cointelegraph and FXStreet are asked only
  with `CHARTWICK_NEWS=true`, for the news page, for alerts and for the headlines in the details of a symbol: some of them do not want programs
  ([what they say](docs/DATA-SOURCES.md#news)).
- **Bars of a minute** reach back a few days, as the sources keep no more. With `CHARTWICK_KEEP_MINUTES=true` the server fetches those of your watchlists
  once a day and keeps them on your disk, so that charts grow longer. It is off at first, as it asks the sources while nobody looks.
- **On-chain figures of coins** are off until `CHARTWICK_COIN_METRICS=true` or `CHARTWICK_DEFILLAMA=true`; both sources allow non-commercial use only.
- **Policy rates** come from the central banks themselves, and the page shows the words they ask for. The Swiss National Bank allows non-commercial use only
  ([bank by bank](docs/THIRD-PARTY.md#figures-of-economies-and-yields-fetched-by-a-running-server)).
- Option chains are there for bitcoin and ether only, and off until you turn them on. No level 2 of shares, no connection to a broker.
- Names and events of some sources are Chinese also on the English page.
- **Logos** of companies, funds and coins are trademarks of their owners. None is in this repository. Your server fetches those of shares, funds and coins for its own
  cache, from DuckDuckGo's icon service, Wikimedia Commons, Bitget, Binance and MEXC; `CHARTWICK_LOGOS=false` turns that off, and letters are shown.
- **Things of your own**, as pictures, Pine scripts and a first watchlist, go into a folder that the server reads at the start: [docs/EXTRAS.md](docs/EXTRAS.md).

## Based on OpenBar

The Pine engine and the market data package come from **[OpenBar](https://github.com/margbug01/OpenBar) by margbug01** (MIT), a desktop
program; [docs/UPSTREAM.md](docs/UPSTREAM.md) says what was changed. The server, the page and the library are new.

**Not affiliated with TradingView.** The chart is drawn with TradingView's open-source
[Lightweight Charts](https://github.com/tradingview/lightweight-charts), whose attribution stays on the chart. Pine Script is a
trademark of TradingView, Inc.; the engine here is an independent one that runs scripts written in that language.

## Documents

[Docker](docs/DOCKER.md) · [A server with Caddy](deploy/README.md) · [Architecture](docs/ARCHITECTURE.md) · [API](docs/API.md) ·
[Indicators](docs/INDICATORS.md) · [Extras](docs/EXTRAS.md) · [Pine Script](docs/PINE-SUPPORT.md) · [Strategies](docs/STRATEGY.md) · [Portfolios](docs/PORTFOLIO.md) ·
[Data sources](docs/DATA-SOURCES.md) · [Third-party work](docs/THIRD-PARTY.md) · [Changes](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) ·
[Security](SECURITY.md)

## License

MIT, see [LICENSE](LICENSE): Copyright (c) 2026 margbug01, Copyright (c) 2026 Aiden Ma. Exceptions, above all
`sectors.txt`, `countries.txt` and `nasdaq100.txt` in `server/internal/markets` (from Wikipedia, CC BY-SA 4.0), are in [NOTICE](NOTICE).
