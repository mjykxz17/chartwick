# Work of others

Chartwick is under the MIT License. What it is built on, with versions as of `go.sum` and `web/package-lock.json`:

## In this repository

| What | Where | Licence |
|---|---|---|
| [OpenBar](https://github.com/margbug01/OpenBar) 0.20.0, changed | `upstream/`, see [UPSTREAM.md](UPSTREAM.md) | MIT, Copyright (c) 2026 margbug01 |
| Wikipedia, [lists of the S&P 500](https://en.wikipedia.org/wiki/List_of_S%26P_500_companies), 400 and 600 companies, changed | `server/internal/markets/sectors.txt`, made by `scripts/us-sectors.py` | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), which the file keeps |
| Wikipedia, the same lists and [that of the Nasdaq-100](https://en.wikipedia.org/wiki/List_of_NASDAQ-100_companies), changed | `server/internal/markets/countries.txt` (partly from Wikidata) and `nasdaq100.txt`, made by `scripts/us-countries.py` | CC BY-SA 4.0, which the files keep |
| [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/) 5.1.2, countries at 1:50m, made smaller | `web/src/features/economy/world.json` and `places.ts`, `server/internal/economy/countries.txt`, made by `scripts/world-map.py` | public domain |
| [Wikidata](https://www.wikidata.org) | `server/internal/company/articles.txt`, `server/internal/logos/marks.txt`, the codes in `server/internal/markets/abroad.txt`, some numbers in `server/internal/events/ciks.txt` | CC0 1.0 |
| US Securities and Exchange Commission, Treasury | the other numbers in `ciks.txt`; answers in `testdata` of `company`, `events`, `markets` and `yields` | public domain |
| [circle-flags](https://github.com/HatScripts/circle-flags) 2.8.3 | `web/src/ui/logos/flags/` | MIT, Copyright (c) 2026 HatScripts |

The bars, quotes and answers of all other sources in the tests are made up, and so are the markets in `docs/pictures`; `economy-light.png` there shows figures of the World Bank, World Development Indicators, CC BY 4.0. The badges of indices, futures and raw materials are
drawings of this project.

## In the program, fetched by a build

| Package | Version | Licence |
|---|---|---|
| [lightweight-charts](https://github.com/tradingview/lightweight-charts) | 5.4.0 | Apache-2.0, Copyright (c) 2025 TradingView, Inc.; see `NOTICE` |
| [CodeMirror](https://github.com/codemirror/dev): `@codemirror/autocomplete`, `commands`, `language`, `lint`, `search`, `state`, `streamparser`, `view` | 6.20.4, 6.11.2, 6.13.1, 6.9.8, 6.7.3, 6.7.6, 6.0.0, 6.44.3 | MIT |
| [Lezer](https://github.com/lezer-parser): `@lezer/common`, `highlight`, `lr` | 1.5.7, 1.2.5, 1.4.14 | MIT |
| `@marijn/find-cluster-break`, `crelt`, `style-mod`, `w3c-keyname` (of CodeMirror), `fancy-canvas` (of lightweight-charts) | 1.0.4, 1.0.7, 4.1.5, 2.2.8, 2.1.0 | MIT |
| [lucide-static](https://github.com/lucide-icons/lucide), the icons imported in `web/src/ui/icons.ts` and `web/src/drawing/symbols.ts` | 1.94.0 | ISC, Copyright (c) 2026 Lucide Icons and Contributors; the icons that come from Feather MIT, Copyright (c) 2013-present Cole Bemis |
| [github.com/andybalholm/brotli](https://github.com/andybalholm/brotli) | 1.3.0 | MIT |
| [github.com/coder/websocket](https://github.com/coder/websocket) | 1.8.15 | ISC |
| [golang.org/x/crypto](https://pkg.go.dev/golang.org/x/crypto), [image](https://pkg.go.dev/golang.org/x/image), [sys](https://pkg.go.dev/golang.org/x/sys), [text](https://pkg.go.dev/golang.org/x/text) | 0.57.0, 0.46.0, 0.49.0, 0.43.0 | BSD-3-Clause |
| [Go](https://go.dev), its standard library and time zones | 1.27.3 | BSD-3-Clause |

Whoever passes on a built program has to pass on the texts of these licences with it.

## To build and test

[vite](https://github.com/vitejs/vite) (MIT), [vitest](https://github.com/vitest-dev/vitest) (MIT),
[happy-dom](https://github.com/capricorn86/happy-dom) (MIT), [typescript](https://github.com/microsoft/TypeScript) (Apache-2.0),
[playwright-core](https://github.com/microsoft/playwright) (Apache-2.0), and what they need: `web/package-lock.json` names each with its
licence (MIT, ISC, Apache-2.0, BSD-2-Clause, BSD-3-Clause). `server/go.sum` also has
[github.com/xyproto/randomstring](https://github.com/xyproto/randomstring) (BSD-3-Clause), which only brotli's own tests use.

## Figures of economies and yields, fetched by a running server

None of them is in this repository. The page names the office below each picture. Terms as read on 2026-12-23; who runs the program keeps to them.

| Office | Terms |
|---|---|
| [World Bank](https://data.worldbank.org), World Development Indicators | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| [Eurostat](https://ec.europa.eu/eurostat/help/copyright-notice) | CC BY 4.0; for non-commercial use only where the figures are of countries outside the EU, EFTA and the candidates |
| [OECD](https://www.oecd.org/en/about/terms-conditions.html), Key short-term economic indicators | not checked: the page of the terms refused to be read |
| Policy rates: | the page shows the words each bank asks for, in `web/src/features/economy/bank-words.ts`; read on 2026-12-24 |
| [Federal Reserve Bank of New York](https://www.newyorkfed.org/privacy/termsofuse) | free, by programs too; its notice is shown |
| Bank of Japan, [Time-Series Data Search](https://www.stat-search.boj.or.jp/) | a sentence that the page shows. **It asks who releases a service that uses its interface to the public to tell it by e-mail**; this project offers no service, who does so with it should write |
| [Swiss National Bank](https://www.snb.ch/en/srv/disclaimer_copyright) | **non-commercial use only** |
| Sveriges Riksbank, [Norges Bank](https://www.norges-bank.no/en/disclaimer/), [Czech National Bank](https://www.cnb.cz/en/privacy-statement-and-disclaimer/disclaimer-copyright/) | free; the bank is named, the figures are not changed |
| [Hong Kong Monetary Authority](https://www.hkma.gov.hk/eng/other-information/terms-and-conditions-of-use/) | free; it is named as the owner, and its terms hold for who uses the figures |
| Banco Central do Brasil | [ODbL](https://opendatacommons.org/licenses/odbl/1-0/) |
| Narodowy Bank Polski | not checked: the page of the terms refused to be read |
| European Central Bank, Bank of England, Bank of Canada | as for the yields below |
| European Central Bank, yield curves | free; the ECB is named, and changes are stated |
| Deutsche Bundesbank, yields | not checked: they point to terms for ESCB statistics that were not read |
| [Bank of England](https://www.bankofengland.co.uk/legal), yield curves | Open Government Licence for its database; otherwise personal, non-commercial use |
| Ministry of Finance, Japan, yields | not checked: the page of the terms was not found |
| [Bank of Canada](https://www.bankofcanada.ca/terms/), yields | free; the bank is named, and its limits of requests are kept |

The page draws from them: values are shown as they came, changes and indexed lines are worked out here.

## Figures of coins, fetched by a running server

Both are off until they are turned on, none is in this repository, and none is written to disk. The page names the source below them. Terms as read on 2026-12-23.

- [Coin Metrics](https://coinmetrics.io), Community Data: [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/) (`CHARTWICK_COIN_METRICS=true`)
- [DefiLlama](https://defillama.com/terms), public API: personal and non-commercial use, no mirror and no republishing (`CHARTWICK_DEFILLAMA=true`)

## Logos, fetched by a running server

Names and logos are trademarks of their owners. None of a company, a fund or a coin is in this repository, but for the badges and flags named above.
The server fetches those of shares, funds and coins for its own cache, one at a time with a pause, and rests after a refusal;
`-logos=false` or `CHARTWICK_LOGOS=false` turns it off.

- **DuckDuckGo's icon service**, `https://icons.duckduckgo.com/ip3/<website>.ico`: the icon a company's own website has. Its robots.txt does not
  disallow `/ip3/`; its [terms](https://duckduckgo.com/terms) say nothing about automated access to icons (read on 2026-12-23).
- **Wikimedia Commons**: only files in the public domain or under CC0, which stands beside the file in `marks.txt` and `known.go`, within the
  [rate limits](https://www.mediawiki.org/wiki/Wikimedia_APIs/Rate_limits) for a client that names nobody to turn to.
- **Bitget, Binance, MEXC**: the pictures of coins, from the exchange a pair is on where it can be read, else from Binance or MEXC; MEXC's also for shares and
  funds that have none otherwise. Bitget's are named in the page of a pair. The lists are read once a week, a picture when it is looked at.
- **static.alibabagroup.com**: two addresses that the company's own page names as its picture and its icon.
