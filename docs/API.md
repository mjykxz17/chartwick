# Chartwick server API

Everything the Go server answers. The code is in `server/internal/server/routes_*.go` (one file per feature) and
`server/internal/hub` (WebSocket). Times are Unix **seconds** unless said otherwise. Numbers are JSON numbers; a value that
does not exist is `null`.

Contents: [Common rules](#common-rules) · [Session](#session) · [Bars](#bars) · [Symbols](#symbols) · [State](#state) ·
[Documents](#documents) · [Indicators](#indicators) · [Run result](#run-result) · [Strategy tester](#strategy-tester) · [Scripts](#scripts) · [Alerts](#alerts) · [Push](#push) ·
[Paper trading](#paper-trading) · [Backup](#backup) · [WebSocket](#websocket) · [Fixture server](#fixture-server) · [Adding a route](#adding-a-route)

## Common rules

- Every path but `/`, `/api/health`, `/api/auth/status`, `/api/setup` and `/api/login` needs the session cookie: **401**
  `{"error":"authentication required"}` without it. Unknown `/api/…` paths are 401 without a session too.
- `POST`, `PUT`, `DELETE` and the WebSocket upgrade need an `Origin` (or `Referer`) of this site: **403** `{"error":"origin not allowed"}`.
  With `-public-origin` set, other `Host` headers get 403 `host not allowed`.
- Errors are `{"error":"<English text>"}`. **400** the request is wrong, **404** no such thing, **409** a conflict, **413** too large
  or, in JSON, more than 200,000 objects, lists and commas (10,000 for a script's inputs), **429** two large requests or two backups are worked on
  already and none was done within 10 s, **502** `{"error":"upstream error"}` the data source failed (details only in the log), **503** the feature is not available.
- JSON replies are compressed with brotli or gzip when the browser accepts it.
- A request body may be 2,000,000 bytes at most (the front proxy has the same limit); most routes allow less, as noted.
- `X-Client-Id: <any text, 64 characters at most>` on a `PUT`/`DELETE` of state or documents comes back as `clientId` in the pushed
  message, so a tab can ignore the echo of its own change.

## Session

| Request | Body | Reply |
|---|---|---|
| `GET /api/health` | | `{"ok":true}` |
| `GET /api/auth/status` | | `{"needsSetup":false,"authenticated":true}` |
| `POST /api/setup` | `{"code","password"}` | `{"ok":true}` and the cookie. 403 wrong code, 400 weak password, 409 already set up, 429 |
| `POST /api/login` | `{"password","code"}` | `{"ok":true}` and the cookie. 401 wrong password, 409 not set up, 429 too many attempts, 500 when the sign-in could not be stored, with `"disk":"full"` or `"readonly"` when that is why; `code` only with the [two-step sign-in](#two-step-sign-in) |
| `POST /api/logout` | | `{"ok":true}`; ends the session of every session cookie that came along, and closes their WebSockets |
| `POST /api/logout-all` | | `{"ok":true}`; ends every session, and no device but this one is a known one any more |
| `POST /api/logout-others` | | `{"ended":2}`; ends every session but this one, closes their WebSockets and takes their push away |
| `GET /api/sessions` | | `{"sessions":[{"id","createdAt","lastUsedAt","expiresAt","agent","address","current":true,"online":true}]}` |
| `DELETE /api/sessions/{id}` | | `{"ok":true}`; ends this session and closes its WebSockets. 404 |
| `POST /api/password` | `{"currentPassword","newPassword","code"}` | `{"ok":true}` and a new cookie; every other session ends. 401, 400, 429; `code` only with the [two-step sign-in](#two-step-sign-in). 500 with `"changed":true`: the new password counts, but the server could not store the new session, and all of them are over |

The list has the session that asks first, then the others by their last use. An `id` is random and only names a session: the token and its hash never
leave the server. After five wrong passwords within 15 minutes, at `/api/password` and under `/api/2fa` together, a session gets 429 there until some are
that old; other sessions and the login are not touched by it. `agent` is the browser's `User-Agent` (300 characters at most) and `address` the IP address, both of the last use and noted at most
every 5 minutes, as is `lastUsedAt`; `online` is whether a page is open. A device that is signed out stays a known one (it still needs the password).

After five wrong passwords within 15 minutes from one address `POST /api/login` answers 429 there. That does not hold for a browser with the cookie of a known
device, which every sign-in sets anew: its cookie has a count of its own, 10 wrong ones within 15 minutes and 30 within a day, also after a restart
(`<data>/device-tries.json`). Nobody without that cookie can use those up. A device that has none left waits, or signs in as a new one with its cookies for the site deleted.
A new password and `POST /api/logout-all` make every such cookie worthless but the new one this browser gets with the answer.

### Cookies

| | `Secure` | without |
|---|---|---|
| Session | `__Host-chartwick_session` | `chartwick_session` |
| Known device | `__Host-chartwick_device` | `chartwick_device` |

All are `HttpOnly`, `SameSite=Strict`, `Path=/`, without `Domain`.

- **An instance.** Browsers keep cookies by host name, whatever the port, so two installations on two ports of one host would sign each other out.
  `CHARTWICK_INSTANCE=<name>` (or `-instance`; 1 to 16 of `a-z0-9`, anything else ends the start) puts `_<name>` behind these names. Such an installation reads, sets
  and deletes no other cookie, and the one without a name none of its. `sessions.json` says whose it is: with another name, or none, all sessions in it end at the
  start, so those in a copy of a data directory do not go on there. The password and the two-step sign-in are those of the copy.
- **Another port is another origin** but the same *site*: `SameSite` does not keep its pages out. The check of `Origin` does (403), and so does `Sec-Fetch-Site`: with
  `same-site` or `cross-site` everything under `/api/` but `/api/health` answers 403, `GET` too. Browsers send that header only over HTTPS and to localhost; without it there is the check of `Origin` alone.
- Without `Secure` another page under the same host name can put a second cookie of the same name beside these. The first eight of a name are looked at, and one that is valid counts.

### Two-step sign-in

Off until it is turned on; then a new sign-in needs a code of an authenticator app (RFC 6238: HMAC-SHA-1, 6 digits, 30 s) after the password.
Sessions that exist stay as they are.

| Request | Body | Reply |
|---|---|---|
| `GET /api/2fa` | | `{"enabled":true,"since":1766000000,"recovery":10}`; `recovery` is how many recovery codes are left |
| `POST /api/2fa/start` | `{"password"}` | `{"secret":"<base32>","uri":"otpauth://totp/…"}`. Nothing changes yet; the secret is kept in memory for 10 minutes, for this session |
| `POST /api/2fa/confirm` | `{"code"}` | `{"recovery":["abcd-efgh-ijkl-mnop", …]}`: it is on. The ten codes are told only here |
| `POST /api/2fa/recovery` | `{"password","code"}` | `{"recovery":[…]}`: ten new ones, the old ones are worth nothing |
| `POST /api/2fa/off` | `{"password","code"}` | `{"ok":true}` |

- Without a session 401. 403 wrong password or code, 409 on or off already or the setup is over, 429 too many attempts.
- `POST /api/login` and `/api/password` with the right password but without a right code answer 401 `{"error","need":"code"}`, 429 with `need` after too
  many codes. A wrong password is answered as before, so nobody learns without it whether there is a second step.
- `code` is one of the app (the one before and after count too, each only once) or a recovery code, which counts once.
- After 10 wrong codes within an hour, 20 within a day or 60 within 30 days no more codes of the app are taken until some of them are that old, also
  after a restart; the log says so, as somebody has the right password then. Known devices are counted apart from new ones. Recovery codes are always
  taken.
- `<data>/second-factor.json` (0600) has the secret and the SHA-256 of the recovery codes. When it cannot be read nobody can sign in (503).
- The way out at the server: `./chartwick.sh 2fa-off` (`chartwick -data <data> -second-factor-off`, then a restart), or that file removed and a restart. The
  password, the setup code and the sessions stay as they are. `reset-auth` turns it off too. See `deploy/README.zh-CN.md`.

Bodies up to 16 KB. The setup code is in `<data>/setup-code`. A password has at least 12 characters. A session lasts 30 days.

## Bars

`GET /api/bars?symbol=US:AAPL&tf=2h`

| Parameter | |
|---|---|
| `symbol` | required; OpenBar's id, or a common alias (`CME_MINI:NQ1!`, `NASDAQ:AAPL`) |
| `tf` | any size `market.ParseInterval` takes: seconds, minutes, hours, days, weeks, months. Default `1D` |
| `session` | `rth` or `eth`; default the symbol's own (below) |
| `adj` | `splits` leaves the dividends in the older prices; default is without them. Only for symbols whose `/api/symbol` says `dividends`, for others it is ignored. `back` moves the older prices of a continuous contract by the gaps between its months, for the rolls `/api/events` knows (about ten months). Bars shorter than a day go over where they themselves jump, and only once the evening of that day is over; only for symbols whose `/api/symbol` says `rolls`. Anything else is a 400 |
| `limit` | bars wanted, default 500, more than 20,000 is taken as 20,000 |
| `before` | only bars that open before this time: older pages while scrolling back |
| `from`, `to` | only bars that open in this range, both ends included |
| `brief=1` | for a small chart in a list, with a `limit` (520 at most) and without the three above: the bars are kept in memory for half an hour and not among the files of the charts. What is not kept is asked of the source one after another, with a pause of 0.3 s and 40 in a minute for all pages together; **429** with `Retry-After` and `{"error":…,"retryMs":4200}` when it would take more than a second |

```json
{"symbol":"US:TEST","tf":"2h","session":"rth",
 "t":[1797345000,1797352200],"o":[59.91,60.12],"h":[60.44,61.07],"l":[59.8,60.03],"c":[60.12,60.51],"v":[2480955,856899],
 "more":true}
```

- `b`, beside `v`, is how much of the volume was bought by those who took the price of the other side. Only for pairs and perpetuals of Binance, whose
  source tells it, and left out elsewhere; `null` for a bar of which it is not known.
- `t` are the bars' opens. `symbol` and `tf` come back in their canonical spelling: `5s 1m 3m 45m 2h 4h 1D 3D 1W 1M 3M 12M`
  (`60m` → `1h`, `D` → `1D`; `m` is minutes, `M` months). Live messages use the same spelling.
- `adj` comes back when it was asked for and does something. Prices are always adjusted for splits.
- `more`: there may be older bars. `newer` (left out when false): there are newer bars than these, so the page is showing an old
  window and must not append live bars to it.
- With `to` or `before` the reply has the **last** `limit` bars up to there; with `from`, the **first** `limit` bars from there.
  Go to a date: `to=<date + some bars>&limit=1000`; then older pages with `before=<t[0]>`, newer ones with `from=<last t + 1>`.
  `before` cannot be combined with `from`/`to`.
- An old window is fetched alone, not everything from it to today. How far back a source goes for minutes is its own limit: an
  empty `t` with `"more":false` is a valid answer.
- Sizes the source lacks are grouped on the server from a smaller one, from the open of the session: 2h and 4h bars of US stocks
  open at 09:30, 11:30, … New York.
- `collected` of the symbol: the source has its minutes for a few days only, and the server keeps them for good while it is on a watchlist.
- Sizes in seconds exist for Binance spot pairs and Chinese futures only (`hasSeconds` of the symbol); elsewhere 400 `this market has no bars of that timeframe`.
  Any number from 1 to 59 will do; they are grouped from bars of one second, so the server reads 30,000 of those at most to answer one question, whoever asks (chart, indicator, script, alert, strategy):
  6,000 bars of 5s, 1,000 of 30s, and what it has kept besides. `more` goes on from there.
- The source in use at the moment may have none as short as asked for: 400 `{"error":"no 1m bars, the finest are 5m","finest":"5m"}`. So it is with
  currencies while Yahoo does not answer (futures have 1m, about the last 1,000 of them); `finest` is a `tf` that works. The same reply, with `1m`, comes for
  seconds of a market that never has them (`hasSeconds: false` of `/api/symbol`).
- **Sessions.** US stocks have `rth` (their default) and `eth` (04:00–20:00). CME futures have `eth` (their default, the whole
  electronic day) and `rth`. Everything else has one, called `rth`. Days and longer have no session of their own. The reply's
  `session` is what the bars really are: asking for one that does not exist gives the usual one, and so does a stand-in source
  that has regular hours only.
- 400: `invalid or missing symbol`, `invalid timeframe`, `invalid session`, `invalid limit`, `invalid from timestamp`,
  `from is after to`, `before cannot be used with from or to`.

## Symbols

`GET /api/search?q=nvid&limit=30` → `{"query":"nvid","results":[{"symbol":"US:NVDA","code":"NVDA","name":"NVIDIA Corporation","nameZh":"英伟达","kind":"stock","exchange":"Nasdaq"}]}`
(limit 50 at most; `kind` as below, and `fund` for those that `/api/symbol` calls a stock with `"fund":true`; `nameZh` where a Chinese name is known; no `exchange` for an expression).
`q` is a code, words of a name in English or Chinese, pinyin or its initials, an ISIN or a CUSIP (those are Yahoo's to answer). Chinese text goes to no source. `kind=`, `exchange=` and `source=` limit it to those, before the limit cuts the list; expressions
are not found then. The pairs of a crypto exchange other than Binance, Bitstamp and Bitget are found only with `exchange=` or `source=` of it: the first such search asks it for them.

`GET /api/search/places` → `{"exchanges":[{"name":"NYSE","kind":"stock"}],"sources":[{"name":"Yahoo Finance","kind":""}]}`: what `exchange` and `source` may be.
`kind` is `""` where their symbols are of several; a source that is an exchange itself is among the exchanges only.

`GET /api/symbol?symbol=US:AAPL`

```json
{"symbol":"US:AAPL","code":"AAPL","name":"Apple Inc.","exchange":"Nasdaq","kind":"stock","currency":"USD",
 "timezone":"America/New_York",
 "hours":{"regular":[["09:30","16:00"]],"extended":[["04:00","09:30"],["16:00","20:00"]],"weekend":false,"allDay":false},
 "tick":0.01,"decimals":2,"source":"Yahoo Finance","delay":"unknown","hasVolume":true,"hasSeconds":false,"ticker":"NASDAQ:AAPL",
 "sessions":["rth","eth"],"defaultSession":"rth","dividends":true}
```

- `kind`: `stock` (funds too), `future`, `index`, `fx`, `crypto`. `currency` is `""` where there is none or it is not known.
- `hours`: times of day in `timezone` on a usual day. `calendar` says which holidays and short days change them: `us` (New York's shares, funds, SPX, Dow,
  Nasdaq), `vix`, `cme-index`, `cme-goods` (metals, oil); it is left out where they are not known. The rules are in `chart/sessions.ts` and
  `market/uscalendar.go`. A close earlier than its open is on the next day (a CME future's
  `extended` is `18:00`–`17:00`, the whole electronic session, which includes the regular hours). `""` or an empty list: not known.
- `tick`, `decimals`: `null` when not known. For stocks and coins a single lookup may ask the source for them.
- `delay`: minutes, `"realtime"` or `"unknown"`. It says only what the source or its documentation supports; US stocks are
  `"unknown"`.
- `point`: what one point of price of a contract is worth, `50` for ES (left out where it is 1).
- `dividends`: its bars can be had with `adj=splits` (left out otherwise).
- `rolls`: its bars can be had with `adj=back` (left out otherwise).
- `months`: the continuous contracts of the same future, front month first (`["CME:NQ","CME:NQ2!"]`): NQ, ES, YM, GC, SI and CL. Left out for the others, whose
  second month no source has.
- `ticker`: the symbol with the exchange it is listed on, as lists for other programs write it; it is read back as the same symbol.
  `unlisted: true`: no exchange known here has it (left out otherwise).
- `GET /api/symbol?symbols=a,b,c` (200 at most) → `{"symbols":[…]}` in the order asked for. It never asks a source, so `tick` may be
  `null`. US stocks also have `sector` and `industry` where they are known, as in the lists of the markets. A bad one is `{"symbol":"…","error":"…"}` in its place.
- `GET /api/symbol?symbol=TVC:SPX&tf=5m`: `source` and `delay` are those of the bars of that interval as they come just now. While a source
  is down and another stands in, they change: ask again now and then. `"missing":"today"` is there while the running session has no bar.
  `tradesFrom` (Unix ms) is there when the source makes the longer bars of this symbol of the closes of their minutes: opens, highs and lows of bars before
  it may be slightly off, closes and volumes are right.
  `"onePrice":true` is there for bars within a day that are made of one price a minute: closes are right, highs too low and lows too high. `rangesFrom` (Unix ms) beside it is the
  day from which on they have the prices seen every few seconds too, left out where there is no such day. `"smoothed":true`: prices within the day are the source's own and no
  trades. [DATA-SOURCES.md](DATA-SOURCES.md#indices-within-the-day-one-price-a-minute) says which these are; `CHARTWICK_INDEX_RANGES=false` puts no prices in between.

### Expressions

Wherever a symbol goes (bars, `sub_chart`, `sub_quotes`, alerts, watchlists, documents) arithmetic over symbols goes too:
`US:AAPL/US:MSFT`, `2*US:AAPL-US:MSFT`, `1/BITSTAMP:BTCUSD`, `(US:AAPL+US:MSFT)/2`. Send it percent-encoded (`+`).

- Numbers, `+ - * / ^`, a sign and brackets; 6 different symbols, 240 characters, 16 levels at most. `^` goes first and from the
  right. Spaces are allowed; replies have the one canonical form without them.
- A hyphen right before one or two letters belongs to a US ticker (`US:BRK-B`), and any in an NSE one (`NSE:BAJAJ-AUTO`). Write
  `US:A - B` with spaces, or `US:A-US:B`.
- There is a bar only where every symbol has one: at the same opening time, or, where sessions start at other minutes, the last bar that
  opened before it; for days and longer by the calendar date, week or month in each symbol's own zone. The bar has the time of the
  symbol that is open the least, which also gives `timezone` and `hours`.
- Open, high, low and close are the expression of the symbols' opens, highs, lows and closes. The highest and lowest of those four become
  high and low. Volume is 0. A bar with a division by zero is left out.
- `/api/symbol` gives `"kind":"spread"`; `currency` and `tick` only where symbols of one currency are added and subtracted; extended hours
  only when all symbols are US stocks, or all CME futures.
- `/api/search?q=aapl/ms` looks up codes without an exchange and completes the last one.

## Events

`GET /api/events?symbol=US:AAPL` → earnings, dividends and splits, oldest first; of a future with `months` the days of its rolls

```json
{"symbol":"US:AAPL","status":"ok","sources":["Nasdaq","Yahoo Finance"],"asOf":1797897600,"events":[
 {"kind":"split","date":"2020-08-31","ratio":"4:1"},
 {"kind":"earnings","date":"2026-11-02","period":"Sep 2026","eps":2.05,"forecast":1.98,"surprise":3.54},
 {"kind":"dividend","date":"2026-11-12","amount":0.27,"currency":"USD","declared":"2026-11-02","record":"2026-11-12","paid":"2026-11-16"},
 {"kind":"earnings","date":"2027-02-04","forecast":2.94,"expected":true}]}
```

- `status`: `ok`; `none` for a market that has no such events (only US stocks, funds and futures with `months` do); `unavailable` when the source refuses and
  nothing is known from before. All three are 200.
- `{"kind":"roll","date":"2026-12-14","from":"NQZ2026","to":"NQH2027","gap":272.5}`: from that day the continuous contract is of the next month; `gap` is the new
  one's close minus the old one's on the day before. The bars are adjusted for it only with `adj=back`. A roll whose day is not certain is left out.
- `date` of a dividend is its ex-date; with `confirmed` a second source had the same amount for that day, and an answer without that source does not change it. `expected` marks a date the source only estimates. `surprise` is in percent.
- `filedAt` of earnings (Unix seconds) is when the release was filed with the SEC. Before 9:30 in New York the results were out before the open; after 16:00 they mostly came after the close,
  but the company may have told them earlier that day. It is there only where the SEC was asked, which is when Nasdaq does not answer, and never for a date to come.
- `source` on an event (`"SEC"`, `"Sina"`) says that the first choice did not answer: earnings then have no forecast, for the last quarter
  of a year `yearEps` in place of `eps`, dividends the other days only where a second source has them, and no `amount` where the sources do not agree. `lacks` lists what
  the sources in use have nothing of: `estimates` (with the dates to come), `earnings`, `dividends`, `splits`.
- Asked for at most twice a day per symbol (after a refusal every 10 minutes), one request a second per host. The first request for a
  symbol waits for the source, some seconds; later ones get what is stored while it is renewed. The source tells of four quarters only;
  earlier ones collect with time. Figures a share are in the shares of today.

## Figures of a symbol

Worked out from its bars; the definitions are in [INDICATORS.md](INDICATORS.md), "Technical rating" and "Figures from daily bars".
All of them name the `source` of the bars and give `asOf`, when they were worked out. A figure that the history is too short for is
`null` or left out of its list. 400 for a bad symbol or `tf`, 502 when the source of the bars refuses.

`GET /api/stats?symbol=US:AAPL`

```json
{"symbol":"US:AAPL","source":"Yahoo Finance","asOf":1797897600,"since":"1980-12-12",
 "day":{"date":"2026-12-21","open":271.1,"high":274.3,"low":270.2,"close":273.4,"volume":41200000,"before":270.9,"over":true},
 "low52":{"price":169.2,"date":"2026-04-08"},"high52":{"price":288.6,"date":"2026-12-03"},"volume10":45100000,"volume30":47800000,
 "spans":[{"id":"1W","base":268.1,"date":"2026-12-14"},{"id":"All","base":0.128,"date":"1980-12-12"}],
 "beta":[{"years":1,"value":1.21,"every":"day","count":250}],
 "volatility":{"day":0.015,"week":0.018,"month":0.02,"year":0.28}}
```

- `day` is the last bar, `before` the close before it, `over` whether its session has ended. `spans`: `1W 1M 3M 6M YTD 1Y 5Y All`, the price
  a change is measured from, so that a page can tell it by the price of now. `low52` and `high52` are prices as they were paid, with the dividends left in; the others
  are of the usual days, without them.
- `beta` is against the S&P 500 (`"ownMarket":true` for that itself, which has none), over 1, 3 and 5 years; `every` is `day` or `week`, the
  length of the returns. `volatility` is in fractions.

`GET /api/stats/seasons?symbol=US:AAPL` → `{"symbol","source","asOf","years":[…],"months":[…],"running":"2026-12"}`, at most 30 years, the newest first

- A year: `{"year":2025,"months":[12 of percent or null],"total":percent or null,"days":[[2,-0.4],…]}`; a day is its number in a leap year and
  the change since the last close of the year before, in percent.
- `months`: 12 of `{"mean":percent or null,"up":share of the years it rose in,"years":count}`. The month that is `running` is not in them.

`GET /api/stats/rating?symbol=US:AAPL&tf=1h` → the technical rating of the last bar

```json
{"symbol":"US:AAPL","tf":"1h","source":"Yahoo Finance","time":1797897600,"bars":1500,"close":273.4,
 "rating":0.42,"averages":0.73,"oscillators":0.1,"votes":{"averages":[{"id":"sma10","value":272.1,"vote":1}],"oscillators":[]}}
```

## Company, coin and news

What is known of a symbol beside its price. All four answer 200 with `{"symbol","status","asOf","data"}`: `status` is `ok`, `none` where there is
nothing of the kind for the symbol, or `unavailable` when the source refuses and nothing is known from before (then `data` is absent). `asOf` is
when the source was asked, in Unix seconds. 400 for a bad symbol. A field that no source gives is absent or `null`. All texts are plain text
from outside: never put them into a page as HTML.

`GET /api/company/profile?symbol=US:AAPL` → who a company is; US stocks only, funds have none

```json
{"symbol":"US:AAPL","status":"ok","asOf":1797897600,"data":{"name":"Apple Inc.","nameZh":"苹果公司","shortZh":"苹果","industry":"Electronic Computers",
 "industryZh":"电脑硬件、储存设备及电脑周边","about":"Apple Inc. is…","aboutUrl":"https://en.wikipedia.org/wiki/Apple_Inc.","aboutZh":"苹果公司…","aboutZhBy":"Eastmoney","website":"https://www.apple.com",
 "employees":167000,"founded":"1977-01-03","address":"One Apple Park Way, …","chair":"Timothy D. Cook","isin":"US0378331005","sources":["Eastmoney","SEC","Wikipedia"]}}
```

- `about` is the begin of the article at `aboutUrl` (Wikipedia, CC BY-SA 4.0: name and link it). There is one only for a company whose SEC number is
  in `server/internal/company/articles.txt` and whose filings name the symbol; an article is never looked for by name. `aboutZhBy` says who wrote
  `aboutZh`: `Eastmoney`, or `Wikipedia` with the article at `aboutZhUrl`. `receipt` is `true` for a depositary receipt,
  whose figures a share are of another share. Kept for 30 days, a part of it for one.
- `listing` is the first day of the share at the exchange it is at now, `{"date":"1980-12-12","exchange":"NASDAQ","price":22}`, from the list of
  `GET /api/calendar/listings`; left out until that is read, and for a share that is not in it.

`GET /api/company/financials?symbol=US:AAPL` → `{"name","currency","years":[…],"quarters":[…],"eps12","filed","source":"SEC"}`, the newest last, at most 10 and 20

- A period: `{"end":"2026-09-26","revenue","operating","income","eps","cash","assets","liabilities","equity"}`, each a number in `currency` or
  `null`. `"derived":true` marks a quarter that is a year less its first nine months: companies do not report the last one, and there is no `eps` of it.
- `eps` is diluted and in the shares of today: what was filed (`epsFiled`) before a split is divided by it, what a later filing restated is not.
  `splits` (`[{"date","ratio":"4:1"}]`) are those that did something; a spin-off, which the sources put among the splits, is none.
  `"splitsUnknown":true`: no source told of splits, the figures are as they were filed.
- `eps12`, the diluted earnings a share of the last twelve months, is `{"value","date","filed"}`, in US dollars only.
- Companies that file 20-F have years only, in the currency of their reports. Kept for a day.

`GET /api/company/statements?symbol=US:AAPL&period=FQ|FY|TTM` → `{"currency","period","quarterly","ends":[…],"filed":[…],"rows":{"TOTAL_REVENUE":[…],…},"splits","splitsUnknown","source":"SEC"}` (the newest 200 periods at most)

- One column for each period, the newest last; `filed` is the day of its first filing. A row has a number or `null` for each, and is left out when it
  would have none. The ids are those of `request.financial` (docs/ENGINE-GAPS.md); percentages are 48.8, money that went out is negative.
- Here the figures are the newest ones filed, a script gets them as first filed. Figures a share are in the shares of today, as above.
- Where `ends` is empty `why` says what is missing: `yearly` (the company files years only), `few` (not enough has been filed, as after a listing), `gap` (a quarter
  between is missing, so no four in a row make a year). `quarterly` is `false` for a company that files years only; `FQ` and `TTM` are empty then.
- A company that files under a new number since it was made anew has the figures of the old number before that day (`server/internal/events/predecessors.txt`). `period` left out means `FQ`. Kept for a day.

`GET /api/company/filings?symbol=US:AAPL` → `data` is at most 300 of `{"form","filed","of","title","items":["2.02"],"url","at"?}`, the newest first

- From the SEC's list, without the reports of insiders and funds. `items` are the numbers of an 8-K, `of` the day the report is about, `at` when the SEC took it (Unix seconds). `url` is always
  under `https://www.sec.gov/Archives/`; open it without a referrer. Kept for 3 hours.

`GET /api/company/segments?symbol=US:AAPL[&all=1]` → `{"currency","left","refused","unread","single","filings":[{"form","of","filed","url"}],"views":[…],"source":"SEC"}`: revenue and profit by part

- Read out of the reports themselves (their XBRL files): the newest 10-K and the newest 10-Q, with `all` five and nine. They are read one file after another, and only
  as long as somebody asks: while `left` is above 0 ask again every second or two, and the answer grows. Reports that were read are kept on disk.
- A view is `{"axis":"segment|product|region","measure":"revenue|operating|pretax","period":"FQ|FY","ends":[…],"total":[…],"rows":[{"id","name","kind","values":[…]}],"rest":[…],"breaks":[…],"from":[…],"derived":[…]}`,
  the newest period last. `total` is the whole company in the same report. `rest` is the whole less all rows, there only where they do not add up. `kind` `other`
  marks eliminations and what belongs to no part. Names are the company's own words, plain text.
- `breaks` are `{"at","gone","new"}`: between period `at` and the one before it the company was divided anew. A row before it is not joined to one after it, also where the name
  is the same: the earlier one has the id with `#2`. `from` is the place in `filings` a period is from, `-1` where no report divides it (its column is empty).
  `derived` marks fourth quarters worked out as the year less its first nine months.
- `single`: the company says it is one segment. `refused`: the SEC does not give its files to this server now, `views` are what was read before. `unread`: so
  many reports have no figures that can be read. `status` is `none` for a fund, a coin and a company without 10-K and 10-Q.
- `status` is `off`, for every symbol, on a server without `CHARTWICK_SEC_CONTACT`: it asks for no reports, and the page shows nothing of segments. Without a
  symbol the answer is only `{"status":"ok"}` or `{"status":"off"}`.

`GET /api/company/coin?symbol=BITSTAMP:BTCUSD` → `{"name","code","rank","price","cap","diluted","volume","supply","maxSupply","high","highDate","low","lowDate","updated","source":"CoinGecko"}`

- Of the 250 largest coins, over all exchanges, in US dollars. Of coins that share a code it is the largest. Kept for 10 minutes.

`GET /api/company/chain?symbol=BITSTAMP:BTCUSD` → `{"code","protocol","figures":[{"id","date","value","sum","change","days":[…]}],"sources":["Coin Metrics","DefiLlama"]}`: what a coin's network was used for, by the day

- `id`: `fees revenue tvl` in US dollars (DefiLlama), `supply addresses active transactions hashrate mvrv` (Coin Metrics); `hashrate` in TH/s, `mvrv` a ratio. What
  no source has is missing. `protocol`: the figures of DefiLlama are of the protocol the coin belongs to (UNI: Uniswap), on all its networks.
- `days` are the last 365 at most, one after another up to `date` (UTC), `null` for a day that is not known. The day that is not over is left out. `sum` is of the last 30
  days, for fees, revenue and transactions; `change` is in percent, those 30 days to the 30 before, for all else the value to that of 30 days ago.
- `addresses` have a balance. They are not holders: one person has many, an exchange has one for many.
- A fixed list of some 45 coins; `none` for all others, without asking anybody. Kept for 6 hours, only in memory (DefiLlama allows no copies of its data).
- In scripts: `request.financial(syminfo.tickerid, "COIN_FEES", "D")`, docs/PINE-SUPPORT.md.

`GET /api/news?symbol=US:AAPL&lang=en|zh` → `data` is at most 30 of `{"title","url","paper","time","source"}`, the newest first

- Titles and links only, of the last seven days, from the RSS of Google News; if that has nothing, Yahoo Finance for US stocks. `url` is always `https:`; open it
  without a referrer. Kept for 10 minutes in memory. `none` where there are no words to look for.

`GET /api/news/stories?symbol=|watchlist=&market=crypto,economy&what=news|filings|both&lang=en,zh&paper=…&paper=…&without=…&words=&not=&limit=60`
→ `{"stories":[…],"total","papers":[{"name","n"}],"asOf","waiting","silent"?,"left"?,"symbols"?,"asked"?}`, the newest first

- A story: `{"id","kind":"news|filing","title","url","paper"?,"time","source","lang"?,"symbols"?,"markets"?,"more"?:[{"title","paper","url","time"}]}`, a filing
  also `form`, `items`, `of`, and `dayOnly` when only its day is known. `more` are the other papers that have the same story: the same title, or three quarters
  of its words and the one it begins with, within two days and in the same language; the paper that had it first is the story. Titles and links only, nothing of the text.
- All parameters may be left out. `symbol` and `watchlist` (an id, also `flag:red`) exclude each other (400); an unknown list is 404. `market`: `stocks`,
  `crypto`, `currencies`, `commodities`, `economy`; with a list it chooses among its symbols by their kind. `lang` is `en` when left out. `paper` and
  `without` come once for each name (60 at most), only these or none of these. `words` and `not` are lists with commas, 300 bytes at most: one of the
  first must be in the title, none of the second may be; Latin words count as whole words. `limit` 1–400.
- News is of the last 7 days, filings of 60. Filings without a symbol or a list are those of the US stocks in all watchlists: there is no list of all
  companies' that may be asked for. Of a list the first 30 symbols are asked about (`asked` of `symbols`).
- The server asks only while somebody looks or an alert waits: a market or a symbol every 10 minutes at most, the symbols of a list and filings every 30.
  `waiting` counts what is being asked, for the first time or again: ask again after some seconds, until then what was known is shown. Without anything to show the reply takes up to 6 seconds. `silent` names the
  sources that did not answer last time; what was known stays. `left` is how many questions there was no room for (300 are kept, 150 of them for alerts).

`GET /api/logo/{symbol}` (`/api/logo/US%3AAAPL`) → a PNG of 96 × 96, opaque, made to be cut to a circle: the logo of a listed company, or of the house that runs a fund

- `ETag` and `private, max-age=604800`. 204 without a body where there is none: with `max-age=86400` when that is known, with `no-store` when it is still
  being fetched after 8 seconds or a source rests, so ask another time. Everything but shares and funds is 204 at once. A malformed symbol is 400.
- A picture of the folder of extras (docs/EXTRAS.md) goes before all others and is there for any symbol, and for a coin by its short name (`/api/logo/BTC`). It may be an SVG: that is
  sent with a policy under which nothing in it runs or loads, and only as an image; a request whose `Sec-Fetch-Dest` is something else gets 403.
- Where they come from and how to turn them off: docs/THIRD-PARTY.md.

`GET /api/logos` → `{"pictures":{"BTC":"9f2c…","US:AAPL":"01ab…"}}`: what the folder of extras has pictures of, a coin by its short name or a symbol, each with a tag that changes with the
picture. The page asks for them as `/api/logo/BTC?v=9f2c…`, so that a new one is seen at once.

## Markets

The table of US stocks (`server/internal/markets`): the 1,500 largest by market value and the stocks of the watchlists. It is read while someone
asks for it, a price being up to 5 minutes old during the regular hours. Sources and their limits: `docs/DATA-SOURCES.md`.

`GET /api/markets/facts?symbol=US:AAPL` → what is known of one US stock or fund, in the table or not; **404** when nothing is

```json
{"symbol":"US:AAPL","name":"Apple Inc.","sector":"tech","industry":"Technology Hardware, Storage & Peripherals","index":"500","ndx":true,"country":"US",
 "cap":4970878175262,"pe":38.03,"eps":8.98,"epsEnd":"2026-09-26","avgVolume":53228997,"yearHigh":360.83,"yearLow":242.35,"at":1797965260,"earningsAt":1797940000}
```

- What is not known is left out. `sector` is an id: `communication discretionary energy financials health industrials materials realestate staples
  tech utilities`; `industry` is in English; `index` is `500`, `400` or `600`, the S&P index the company is in.
- `pe` is the price over `eps`, the diluted earnings a share of the last four quarters filed, in the shares of today; `epsEnd` is the day the last
  of them ended. The last quarter of a fiscal year is not filed by itself: the four are the newest year, with the quarters since and without the same
  ones of the year before. `eps` counts only where another reading (the quote's ratio, the net income, the reported quarters) bears it out.
- Without such an `eps`, `peFrom` says what stands in: `income`, the market value over the net income of the four quarters to `epsEnd` (Visa and
  Berkshire file earnings by class of share), or `quote`, the quote source's own (TSMC). There is no `eps` beside it.
- `peWhy` says why there is no `pe`: `loss` (then `eps` may be there, below 0), `few` (fewer than four quarters known), `unfiled` (no US filings),
  `unsure` (the sources contradict each other), `reading` (the filings are not in yet).
- `capFrom` is missing where the number of shares filed with the SEC, or a second source's, bears `cap` out. `"quote"`: only the quote source has it;
  `"filing"`: the quote source is wrong, this is the price times the shares filed; `"unsure"`: the sources contradict each other and `cap` is left out.
- `at` and `earningsAt`: Unix seconds, when the prices and the filings were read.

`GET /api/markets/stocks?sort=cap&dir=desc&offset=0&limit=100` → a page of the table

```json
{"state":"ok","total":212,"count":1504,"asOf":1797965260,"earningsAt":1797940000,"sources":["Sina","SEC"],
 "rows":[{"symbol":"US:AAPL","name":"Apple Inc.","venue":"NASDAQ","sector":"tech","industry":"Technology Hardware, Storage & Peripherals","index":"500","ndx":true,"country":"US",
  "price":342.06,"pct":0.01,"chg":0.05,"gap":0.88,"open":345.03,"high":345.62,"low":340.72,"range":1.43,"volume":15922122,"avgVolume":53228997,
  "relVolume":0.3,"turnover":5451407104,"cap":4970878175262,"pe":38.03,"eps":8.98,"epsEnd":"2026-09-26","yearHigh":360.83,"yearLow":242.35,"fromHigh":-5.2,"fromLow":41.14,"at":1797965220}]}
```

- `count` is how many stocks the table has, `total` how many meet the conditions, `asOf` when the oldest of the prices was read (Unix seconds).
- `state`: `ok`; `reading` while the table is filled for the first time, some three minutes, with what is there already; `unavailable` when a source
  refused: the rows are then the last ones known, and `next` is when it is asked again. `filingsNext` and `countsNext` say the same of the SEC and of
  the second source of share numbers, without which the rest goes on.
- A number that is not known is left out. `pct`, `gap`, `range`, `fromHigh`, `fromLow` are percent, `relVolume` is the volume so far in average whole days.
- `sort` is a column of the reply (`symbol`, `name`, `sector`, `industry` or a number); a row without it comes last, either way. Up to three `then=<column>:asc|desc` order the rows that are equal so far. `limit` is 2,000 at most.
- Conditions, all of which must be met: `q` (beginning of the symbol, part of the name), `sector=tech,health` (`other` for unknown), `index=500,400,ndx` (S&P 500, 400, 600 and the Nasdaq-100), `country=US,CA` (of the headquarters, ISO 3166;
  `other` for unknown; stocks and their lists only; `sort=country` too),
  `list=<id of a watchlist>`, and up to 40 of `f=<column>:<from>:<to>`, either end left out for none, or `f=<column>:<op>:<right>` (below). `classes=one` leaves one class of shares of each company.
- `pct60m` and `pct240m` are the moves over the last 60 and 240 minutes of regular trading, of stocks and funds, from the prices this table has read itself: left out where nobody had it read at that time.
- `cols=rsi,perfM` adds the technical columns that are named (160 columns of both kinds at most), as `"tech":{"rsi":61.2,"perfM":4.8}` in each row; they can be used in `sort`
  and `f` without being asked for. They are `rating ratingAvg ratingOsc rsi stoch cci adx momentum ao macd macdSignal macdHist candles`,
  `sma20 sma50 sma200 ema20 ema50 ema200 smaCross bollPos bollWidth keltPos atr atrPct`,
  `perfW perfM perf3M perf6M perfYtd perfY volatW volatM volatY newHigh newLow beta`; docs/INDICATORS.md says what each one is.
- `f=<column>:<op>:<right>`, for every table and for the lists: `gt lt ge le` with a number; `eq` with one is equal at the decimals written (`rsi:eq:50` is 49.5 to
  under 50.5, `rsi:eq:50.0` 49.95 to under 50.05); `out:30,70` is below the one or above the other. For stocks only the right side may be another column of the same
  unit, `f=price:gt:ema.50` (`eq` is then equal at two decimals): prices `price open high low yearHigh yearLow extPrice sma.N ema.N`; 0 to 100 `rsi rsi.N stoch`;
  `macd macdSignal`; shares `volume avgVolume extVolume`; percent `pct extPct gap range perfW perfM perf3M perf6M perfYtd perfY`.
- `f=price:gt:sma.50:5` is more than 5% above the other column, `lt` more than 5% below it: a percentage above 0 and up to 1000 (below 100 for `lt`), not for the units percent and MACD, which go below 0.
- `f=ema.20:up:ema.50`, `f=rsi:down:30:3`: the left side crossed above (`up`) or below (`down`) a number or a column on one of the last 1 to 10 daily bars (1 if left
  out), the one that runs among them with its price so far: above it now, at or below it on the bar before. For `price sma.N ema.N rsi rsi.N macd macdSignal`, of stocks.
- `sma.N ema.N` (2 to 200) and `rsi.N` (2 to 100) are lines over N daily bars, in `cols`, `sort` and `f`, at most 8 different ones in a question; the value is in `tech`
  under the same name. `sma.50` is the average itself, in dollars; `sma50` is how far the price is from it, in percent. Anything else is refused with 400.
- `candles` has a bit for each pattern of `stats.Patterns` that ends on the last day. As a condition it takes the codes of the patterns: 1 to 99 are bullish,
  -99 to -1 bearish, 100 and more neither; `f=candles:1:99` is any bullish one. Sorted, it is the bullish less the bearish ones.
- With technical columns in `cols`, `sort` or `f` the reply has `"technical":{"stocks":1493,"day":"2026-12-22","live":true,"left":12,"until":1797999999}`: how many
  stocks have values, of which day, whether that day still runs, how many histories are still to be read and until about when; `next` instead of
  `until` while the source of the days is left alone after a refusal.
  Values are of the newest prices, or for a moment of those of the round before (15 minutes at most). Just after a start they may still be worked out: an answer
  waits 5 s at most, and the stocks without values are in `left` then, too.
- `cols=roe.t,cash.q,ps` adds columns of what the companies report, as `"fund":{"roe.t":118,"cash.q":7.0e10,"ps":10.4}`; they work in `sort` and `f` too. Stocks only.
  Those of a statement end in their period: `.q` the last quarter, `.y` the last fiscal year, `.t` the last twelve months.
  `q y t`: `grossM operM ebitdaM netM fcfM revenueG incomeG epsG ebitdaG fcfG revenue gross oper ebitda income research epsD cashOper capex fcf paidOut buyback`;
  `y t`: `roe roa roic debtEbitda cover payout`; `q y`: `cash assets owed debt netDebt equity book current quick debtEquity`.
  Without a period: `ps pb ptb pfcf ev evEbitda peg earnYield buyYield divShare divYield divYears exDays`. They are the last column of `/api/company/statements`.
- With them a row has `ends` (`{"t":"2026-09-26"}`, the end of each period), `ex` (the next ex-date) and, where figures are missing, `fundWhy`: `reading` (not read yet),
  `none` (files nothing that can be read), `old` (the last period ended more than 15 months ago), `currency` (amounts are not in dollars and are left out; ratios are there).
  The reply has `"fundamentals":{"stocks":1290,"left":12,"until":1797999999}`, `next` instead of `until` while a source rests after a refusal.
- `unknown` is how many stocks were left out only because a value that a condition is about is not known.
- `symbols=US:AAPL,US:MSFT`, 100 at most, takes only these.
- `venue=NASDAQ,NYSE` takes only what is listed there (`NASDAQ NYSE AMEX`, of funds also `ARCA CBOE`), `industry=Copper&industry=Gold` only these industries;
  each has a parameter of its own, for their names have commas.
- `cols` also takes `volumeW volumeM turnoverW turnoverM`: what was traded in the last 5 and 21 sessions, the one that runs among them.
- `extPrice extChg extPct extVolume` in `cols`, `sort` or `f`, of stocks and funds: the last trade before the open or after the close. Each row that has one then has
  `"ext":{"price":341.58,"chg":0.04,"pct":0.01,"volume":48310,"at":1798030440}`, against the last regular close (`price`), `volume` that of these hours alone; the reply has
  `"extended":{"session":"pre","asOf":1798030500}`. `session` is `pre` from 4:00 in New York to the open, `post` from the close until the next 4:00, weekends included, and `""` during the
  regular hours, when no row has `ext`; `reading` is there while those of this session are read for the first time. They are read every 10 minutes at most, and only while somebody asks for
  such a column. A stock that did not trade in these hours has none, nor has one whose price is apart from its close as by a split.
- **400** for an unknown column, condition or list.

`GET /api/markets/stocks?market=hk` → the stocks of another country, asked for and answered as those of the US are: `hk` (Hong Kong, 742 companies), `cn` (Shanghai and
Shenzhen, 540) or `jp` (Tokyo, 1,964); `us` or nothing is the US. `/api/markets/lists?market=hk` has their tops, breadth and sectors, for the lists and the heatmap.

```json
{"state":"ok","total":742,"count":742,"asOf":1798012800,"priceAt":1798012798,"sources":["Tencent"],"market":"hk","currency":"HKD",
 "hours":{"tz":"Asia/Hong_Kong","sessions":[["09:30","12:00"],["13:00","16:00"]]},
 "rows":[{"symbol":"HKEX:00700","name":"TENCENT","nameZh":"腾讯控股","venue":"HKEX",
  "price":360.6,"pct":4.64,"chg":16,"gap":2.03,"open":351.6,"high":368,"low":350.2,"range":5.17,"volume":39753549,"relVolume":2.31,"turnover":14334497268,
  "cap":3278052580000,"pe":11.92,"yearHigh":633.7,"yearLow":333,"fromHigh":-43.1,"fromLow":8.29,"at":1798013294,
  "pct5":5.32,"pct10":3.74,"pct20":6.88,"pct60":-18.01,"pctYtd":-39.26,"yield":1.47}]}
```

- `asOf` is when the source was asked, `priceAt` when the newest trade in the table was: this is how old the prices are. `late` is there while a market trades whose source is late by rule, in minutes (Tokyo: 20).
  `relVolume` is the volume a minute since the open against the average minute of the last five days; it is left out for trades of the first 15 minutes of a day.
- Amounts are in `currency`, also `cap` and `turnover`, and the sums of the groups; no table mixes two currencies. `symbol` is that of the chart (`HKEX:00700`, `SSE:600519`, `SZSE:300750`, `TSE:7203`).
- `name` is English for Hong Kong (the exchange's short name) and Tokyo, and Chinese for `cn`; `nameZh` is there for `hk` and `cn`. `q` looks in both, and finds `700` for `00700`.
- `pct5 pct10 pct20 pct60` are over sessions, not weeks and months; they are left out for a stock that has not been listed for so long.
  `pctYtd` is since the last close of the year before, or since the price of issue for a stock listed this year; `pctY` over a year, of `cn` only; dividends and splits are taken out.
  `yield` is the dividends of a year in percent. `pe` is by the last four quarters, `"peWhy":"loss"` stands for one below 0. `relVolume` is here the volume a minute against that of the five days
  before, not an average of whole days.
- Tokyo has only prices, `volume`, `cap` and the ends of the year: no `turnover`, `pe`, `yield`, `relVolume` or changes over sessions, so its `active` and `unusual` tops are empty.
- The shares are the companies that Wikidata has with their code and website, so large ones can be missing, and there are no sectors, industries or indices (**400** for `index=`). The page has no
  table of them. Where the owner of the server has listed a market's shares ([EXTRAS.md](EXTRAS.md)), the table has those instead, with what the list says of them: `sector`, `industry`, and `index`,
  the ids of the indices they are in with commas between; `index=` takes these ids, and the page has the market.
- `GET /api/markets/abroad` → `{"markets":[{"market":"hk","count":50,"source":"…","date":"2026-01-31","covers":"the 50 largest","coversZh":"…","indices":[{"id":"top","name":"Top 50"}],"industries":["Banks"],"sectors":true}]}`,
  the markets that are listed in this way, which are those that the page offers.
- The technical columns (without `beta`), lines and
  crossings are those of the 200 largest of each market, whose days are read one by one, 300 a day at most (`technical` says how many there are). There is no `avgVolume`, none of the companies'
  reports and no price outside the hours: **400** for those, for `country`, for `cols`, and for these columns in the tables of the US, funds and coins.
- Read every 5 minutes while the market trades and somebody looks, and once half an hour after its close.

The technical columns of the funds are there for the 300 largest (`technical.stocks` says how many so far): their days are read one by one, 20 seconds apart, only while those of
the stocks have all been read, about 1 hour 40 minutes in all the first time.

`GET /api/markets/line?symbol=US:AAPL` → `{"closes":[271.4,272.1],"from":"2026-09-23","to":"2026-12-23"}`, the closes of up to 63 days out of what the
server has kept for the technical columns; no source is asked. **404** for what has no such days.

`GET /api/markets/charts?symbols=US:AAPL,US:MSFT&days=63` → `{"charts":{"US:AAPL":{"c":[271.4,272.1],"from":"2026-09-23","to":"2026-12-23"}}}`, the same for up
to 60 stocks and funds and 5 to 504 days at once. `candles=1` adds `o`, `h` and `l`; `tf=1W` puts the days of a week into one bar. What has no such days is left out.
`days=ytd` begins with the last close of the year before; `volume=1` adds `v`; `lines=sma.50,ema.200` (4 at most, `sma` and `ema` of 2 to 200 days) adds `"lines":{"sma.50":[…]}`, averages over days
also where the bars are weeks, each ending at the last bar. The 200 largest stocks of Hong Kong, China and Tokyo are there too.

`GET /api/markets/funds?sort=cap` → the 1,500 largest exchange-traded funds, asked for and answered as the stocks are; the columns of what companies report are refused (400), here and for the coins. `sector` is the kind of fund, told by
its name alone: `equity bonds commodities coins options leveraged` (`options` are income from options and buffers). `cap` is the price times the fund's
shares. There is no `pe`, `industry` or `index`; `capFrom` is `unsure` where the size was left out because it cannot be right. Both tables are read from the same hosts, one after the other, and a refusal stops both.

`GET /api/markets/coins?sort=rank&dir=asc` → the 1,000 largest coins (CoinGecko), read again after 10 minutes. `pct4h` is there for those of the 300 largest that Binance trades for
dollars, from its own prices of the last four hours, read in the same round; `diluted` is the market value with all coins that will ever be

```json
{"symbol":"BTCUSDT","code":"BTC","name":"Bitcoin","sector":"coin","price":45425,"pct":1.57,"high":45853,"low":44651,"range":2.69,"turnover":23327736538,
 "cap":914088004842,"rank":1,"pct1h":0.32,"pct7d":0.2,"pct30d":-25.21,"pct1y":-49.08,"diluted":914088004842,"supply":20124390.6,"maxSupply":21000000,
 "top":126080,"fromTop":-63.97,"at":1798057253}
```

- `symbol` is the pair in dollars that is traded most on the exchanges a chart can show and whose price fits; `COIN:<id>` where there is none, and then there
  is no chart. `code` is what the coin is called.
- `sector` is `stable` for what is priced as a dollar, else `coin`. `pct` is of 24 hours, `turnover` in dollars. The coins' own columns can be sorted and
  filtered by as the others.
- `age` is for how many days the coin has had a price at CoinPaprika, whose list is read once a day and matched by code, price and name; left out where no
  coin fits. `index` is `defi` for the 250 largest coins of CoinGecko's category of that name, read once a day too.

`GET /api/markets/pairs?sort=turnover&venue=Binance,Bybit&sector=perp&industry=USDT` → every pair of coins and every perpetual of the exchanges whose charts
are here (Binance, Bybit, MEXC, Bitget, Hyperliquid, Bitstamp), read again after a minute while somebody asks; about 11,000 rows

```json
{"symbol":"BYBIT:BTCUSDT.P","code":"BTCUSDT","quote":"USDT","name":"Bybit","venue":"Bybit","sector":"perp","industry":"USDT","price":47092.4,"pct":5.27,
 "high":49583.5,"low":44600.1,"range":11.17,"turnover":7106795315,"at":1798005300}
```

- `price`, `high` and `low` are in the `quote` currency, which is told by the end of the code and left out where it is none that is known. `turnover` is in
  dollars: a coin that stands for a dollar counts as one, the others by the exchanges' own pairs with a dollar coin.
- Left out because the exchange does not say: `high`, `low` and `range` at Hyperliquid, `pct` of MEXC's perpetuals (it has the change since midnight in
  UTC+8), `turnover` of Bitget's tokens of US stocks (it gives that of the stock).
- `without` in the reply names the exchanges whose pairs, or some of them, are missing, and `next` when one is asked again. What an exchange said more than ten minutes ago is not shown.

`GET /api/markets/pools?sort=turnover` → pools of decentralised exchanges (GeckoTerminal): the 40 traded most on each of eight networks and the 40 sought most
on all, read again after ten minutes. A round takes about four minutes; the first is answered as it comes, with the state `reading`

```json
{"symbol":"POOL:eth:0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640","code":"WETH/USDC 0.05%","name":"Uniswap V3","sector":"eth","price":1518.56,"pct":3.67,
 "pct1h":-0.46,"pct6h":-1.74,"turnover":34713592,"cap":3299983651,"diluted":3307812487,"age":1819,"liquidity":56810608,"trades":7201,"buys":3412,"sells":3789,"buyers":1316,"sellers":1606}
```

- There is no chart of a pool. `sector` is the network: `eth solana bsc base arbitrum polygon_pos sui-network ton`, or `other`. `price`, `cap` and `diluted`
  are of the first coin, in dollars; `liquidity` is what both coins in the pool are worth; `age` is the days since it was opened.
- Both tables take the conditions of the stocks; neither is a `market` of the lists below.

`GET /api/markets/lists?market=stocks&n=10` → the ends of a table, `market` being `stocks`, `funds` or `coins`; conditions as above narrow what is counted

```json
{"state":"ok","total":1204,"count":1504,"asOf":1797965260,"sources":["Sina","SEC"],"rows":null,
 "tops":[{"id":"gainers","rows":[]},{"id":"losers","rows":[]}],
 "breadth":{"up":801,"down":390,"same":13,"high":22,"low":5},
 "groups":[{"id":"tech","count":212,"cap":28000000000000,"turnover":310000000000,"pct":0.8,"up":150,"down":61,"pe":33.1,"best":"MU","worst":"INTC"}]}
```

- `tops` of stocks and funds: `gainers losers active unusual gapUp gapDown volatile nearHigh nearLow oversold overbought` (the last two of stocks only, by the RSI);
  of coins: `gainers losers active weekUp weekDown volatile newest` (90 days at most).
  `n` is 100 at most. With `cols=extPct` those of stocks and funds have `extGainers extLosers extActive` (by volume) too, and the reply has `extended`.
- `breadth.high` and `low` are within half a percent of the end of their 52 weeks. `groups[].pct` is the change of the market values together, `pe` that of the
  companies that have one, together, `divYield` the dividends of a year in percent of the market values; it is there once the payments of half of the group (by value) are read,
  which asking for a column of company reports starts. Of two classes of shares of one company one is counted.
- With `by=industry` the `groups` of stocks are their industries, each with its `sector`.

`GET /api/markets/breadth?group=500` → how many of the US stocks go which way, by index and sector, and one of these groups over the last year. `group` is `all` (or
nothing), `500`, `ndx`, `400`, `600` or a sector

```json
{"state":"ok","day":"2026-12-23","live":true,"left":12,"until":1798040000,
 "groups":[{"id":"500","count":503,"up":301,"down":197,"same":5,"year":498,"high":21,"low":4,"above20":58.3,"above50":61.2,"above200":66.9}],
 "course":{"group":"500","days":["2025-12-22"],"up":[280],"down":[215],"high":[12],"low":[3],"above20":[55.1],"above50":[52.4],"above200":[63.0]}}
```

- `day` is that of `groups`; `live` says that its session is not over: only the stocks that have been traded on it are counted. `course` ends with the same day.
- `above20` and the others are the percentage of the stocks above their average of so many days, of those that have one; null when less than half do.
  `high` and `low` are highest highs and lowest lows of 252 sessions, `year` how many stocks have so many. They are not the `breadth` of the lists above, which is of prices near the ends.
- The course is worked out of the kept days once, two hours after each session (`days/breadth.json`), and from 100 stocks on while histories are still being read (`left`). It is of the stocks
  and members of today, also for the past. Before it is there `course` is left out.
- Scripts have it as `request.economic("US", "breadth-500-line")`: a group, and `line` (running sum of risers less fallers), `ratio`, `net`, `volume` (running sum of the shares
  of the risers less those of the fallers), `above20`, `above50`, `above200`, `highs` or `lows`. A value counts from the end of its session, so that the bar of a day has that of the day; the series go back 620 sessions.

### Pine screener

An indicator worked out for many symbols. `POST /api/scans` begins one → **202** with the scan, **400** for a script that does not compile or has nothing to
screen by, **404** for an unknown indicator, **429** while three are open.

```json
{"id":"lib:rsi","inputs":{"in_0":9},"tf":"1D","first":500}
```

- `id` or `source`, and `inputs`, as for `/api/indicators/run`. `tf` is `1D` or `1W`. `first`: that many of the largest stocks, 2,000 at most; or `list`: the id
  of a watchlist or `flag:<colour>`.

`GET /api/scans/{id}?since=<seq>&from=<n>` → the scan with its rows from the `n`th on, as soon as `seq` is above `since`, after 15 seconds at the latest.
`DELETE /api/scans/{id}` stops it; the rows that are done can still be read. A scan nobody asks about for 90 seconds stops, too.

```json
{"id":"s1","state":"running","done":120,"total":500,"seq":7,"at":1797974648,"title":"RSI","precision":2,
 "columns":[{"key":"p0","kind":"number","title":"RSI"},{"key":"a0","kind":"signal","title":"Oversold"}],
 "from":100,"rows":[{"symbol":"US:AAPL","name":"Apple Inc.","t":1797897600,"bars":640,"price":263.72,"prev":260.0,"pct":1.43,"volume":51000000,
  "v":[67.75,12],"w":[61.2,null]}],"noBars":7}
```

- `state`: `queued`, `running`, `done`, `failed`, `cancelled`; `waits` while a strategy test goes first. `total` is 0 until the stocks are known; `at` is when
  the first of them was begun.
- `columns`: `p` a plot, `s` a shape, `a` an alert condition, with its place in the script. `v` are the values on the last bar and `w` on the one before; of a
  `signal`, `v` is how many bars ago it was there last, `null` for never within the bars. `format` and `precision` as the script says.
- `pct` is of the last day, whatever `tf` is; `prev` the close of the bar before.
- `noBars`: symbols without daily bars; `failed`: on which the script stopped, `failedAs` the first message (`failedAsZh` in Chinese, as `detailZh` is `detail`). `notes`: `events`, `intraday`, `symbols`: data the
  script asked for and did not get.
- After 10 requests of the script that failed, only what has been there before is asked for in this scan.
- `error` of a scan that failed: `no_symbols`, `script` (`detail` has the message; the first 20 all failed), `intraday`, `symbols`, `time_up`.

`GET /api/scans/columns?id=lib:rsi` → `{"columns":[…]}` without running anything. `/api/indicators` has `scan: true` on what can be used here.

## Calendars

What is announced by date (`server/internal/calendar`). A source is asked only while somebody looks, and what it gave is kept on the disk. All replies have
`state` (`ok`, or `unavailable` when the source did not answer: what is shown is from before, and `next` is when it is asked again), `asOf` (when it was read)
and `more` (newer ones are being read: ask again in some seconds). Times are Unix seconds.

`GET /api/calendar/economic?from=1797811200&to=1798416000&level=2&country=US,EU` → figures about the economy, the oldest first; 130 days at most

```json
{"state":"ok","asOf":1797990000,"source":"wallstreetcn","events":[
 {"id":"1614528","at":1798032600,"country":"US","key":"US111033","title":"11月PCE物价指数同比","name":"PCE物价指数同比","period":"month","of":"2026-11-01",
  "level":3,"topic":"prices","unit":"%","forecast":"3.7","previous":"3.8"}]}
```

- Texts and figures are the source's own, in Chinese; the front end has the English names. `country` is an ISO 3166 code, `EU` for the euro area, `""` for unknown.
- `level` is 1 to 3; as a condition it is the least. `topic`: `rates energy housing jobs consumer prices business trade growth money other`.
- `period` is `week`, `month` or `quarter`, `of` the day it begins, of a week the last one. `stage` is `first`, `second` or `final` where a figure comes out
  more than once. `actual`, `forecast`, `previous` and `revised` (what became of `previous`) are left out when they are not known.
- A month is read whole, again after 6 hours, and what came out since then after a minute, then more and more rarely. When the source refuses and nothing is
  known of a month, `source` is `ForexFactory`: this week only, in English, without `actual` and `key`.

`GET /api/calendar/economic/history?key=US111033` → `{"state":…,"key":"US111033","values":[{"at":…,"of":"2025-12-01","actual":"2.9","previous":"2.8"}],"missing":3}`,
the figures of a series over the last twelve months. `missing` is how many months are still to be read, one for each time it is asked for.

`GET /api/calendar/dividends?from=2026-12-21&to=2026-12-27` → US dividends by their ex-date: all that are announced, and up to a month back

```json
{"state":"ok","asOf":1797990000,"list":[{"symbol":"US:MSFT","name":"微软","ex":"2026-12-24","record":"2026-12-24","paid":"2027-01-08","declared":"2026-12-02",
 "amount":0.91,"currency":"USD","yearly":4,"company":"Microsoft Corporation","price":512.3,"cap":3800000000000}]}
```

- The first reading takes about 12 s. Until it is through the reply has what has come so far, the days in order, with `"more":true`: ask
  again after a few seconds. It comes as soon as there is something of the day `from` or later.
- `yearly` is how many of its kind there are in a year, left out for unknown; `special` marks one outside the usual. A date the source has wrong is left out.
- `company`, `price` and `cap` are of the table of stocks, for those that are in it.

`GET /api/calendar/companies?list=<id>` → results and splits of the US stocks in a watchlist, without `list` in all of them; 400 of them at most

```json
{"state":"ok","asOf":1797900000,"more":true,"total":80,"left":12,"names":{"US:AAPL":{"name":"Apple Inc.","price":342.06,"cap":4970878175262}},
 "companies":[{"symbol":"US:AAPL","asOf":1797990000,"reports":[{"kind":"earnings","date":"2026-10-29","period":"Sep 2026","eps":2.1}],
  "next":{"date":"2027-01-28","guessed":true},"splits":[{"kind":"split","date":"2020-08-31","ratio":"4:1"}]}]}
```

- They are read one after the other, `left` is how many nothing is known of yet; each is read again after 3 days.
- `next.guessed`: nobody has announced that date, it is a year after the report of the same quarter. Reports and splits are events as in `GET /api/events`.

`GET /api/calendar/splits` → splits that Nasdaq has announced for shares and funds listed there, by their day; those at other exchanges are not known

```json
{"state":"ok","asOf":1797990000,"since":1797900000,"names":{},"list":[{"symbol":"US:PULM","name":"Pulmatrix, Inc.","date":"2026-12-28","ratio":"1:8","to":"US:MTXL",
 "notice":"ECA2026-983","link":"https://www.nasdaqtrader.com/TraderNews.aspx?id=ECA2026-983"}]}
```

- `ratio` is new shares for old ones, left out when the text is not clear; `to` is the code from that day on, where it changes. `since` is when the first were read.
- Once somebody has looked, the feed is read every 4 hours also while nobody does: it has only the last twenty. Splits are kept for 400 days.

`GET /api/calendar/listings?from=2026-12-01&to=2026-12-31` → shares by their first day at the exchange they are at, the newest first; three years and 1,500 of them at most, `cut` when there are more

```json
{"state":"ok","asOf":1797990000,"names":{},"list":[{"symbol":"US:LIS","name":"LIS Technologies Inc","date":"2026-12-16","exchange":"NASDAQ","price":6,"shares":3100000,"first":17.1667}]}
```

- `price` is what a share was sold at, `shares` how many, `first` the change on the first day in percent; missing for one that only moved there. `kind` is `unit` or `receipt`. `shell` marks
  a company that is there to buy another one, by its name and a price of $10. Funds, and listings to come, are not known.

`GET /api/calendar/forecasts?list=<id>` → what analysts expect of the US shares in a watchlist, without `list` in all of them; 400 of them at most

```json
{"state":"ok","asOf":1797990000,"more":true,"total":80,"left":12,"names":{},"list":[{"symbol":"US:JPM","asOf":1797990000,
 "points":[{"date":"2026-12-17","low":312,"mean":370.44,"high":425,"currency":"USD","rating":3.64}]}]}
```

- `points` are what was read, the oldest first: the source has only today's. `rating` is from 1 (strong sell) to 5 (strong buy). A share that nobody follows is counted in `total` and not listed.
- `names` has what the table of stocks knows, as with the companies. All three reply 400 for a wrong date or list.

`GET /api/yields/countries` → `{"countries":[{"code":"JP","terms":["1Y","2Y"],"first":1990,"source":"Ministry of Finance Japan","link":"https://…"}]}`, whose yields
there are: `US EA DE GB JP CA`; `EA` is the euro area, its states with the best rating. `first` is the first year that is shown.

`GET /api/yields?country=US&date=2026-11-23&date=2025-12-23` → the curve of a country's government bonds today and on up to five other days; without `country`
that of the US Treasury

```json
{"state":"ok","asOf":1797990000,"country":"US","latest":"2026-12-22","terms":["1M","1.5M","2M","3M","4M","6M","1Y","2Y","3Y","5Y","7Y","10Y","20Y","30Y"],
 "curves":[{"asked":"2026-12-23","date":"2026-12-22","values":[4.34,4.41,4.45,4.45,4.55,4.65,4.74,4.85,4.85,4.86,4.92,5.02,5.44,5.41]}]}
```

- `date` is the last working day that is not after `asked`; a value is `null` where no such bill or bond was issued. A day that is not known is left out.

`GET /api/yields/spread?country=US&a=10Y&b=2Y` → `{"state":…,"country":"US","of":["10Y","2Y"],"dates":["1990-01-02"],"a":[7.94],"b":[7.87],"missing":30}`, both yields on
every day since the country's `first` year that has both. `missing` is how many years are still to be read, one or several for each time it is asked for. 400 for a
term the country does not have.

## Economies of the world

Figures of all countries (`server/internal/economy`): by the year from the World Bank, by the month or quarter from the OECD, Eurostat and the central banks. An indicator is read
when somebody looks, those by the year again after a week, the others after a day, and kept on the disk. Countries are ISO 3166 codes with two letters, `XK` is Kosovo;
groups of them are `1W` (the world), `EU`, `EA` (the euro area), `G7`, `G20` and `OECD`.

`GET /api/economy` → `{"indicators":[{"id":"gdp","topic":"output","step":"year","unit":"usd","source":"World Bank","code":"NY.GDP.MKTP.CD","state":"ok","asOf":0,"link":"https://…"}],"groups":["1W","EU"]}`

- `step` is `year`, `quarter` or `month`; `unit` is `usd`, `intl` (dollars of the same purchasing power), `percent`, `gdp` (percent of it), `people`, `years`, `children` or `index`.
- `asOf` is when it was read, 0 for never; this route asks nobody. `state` is `unavailable` with `next` while a source rests. `also` names a second one.

`GET /api/economy/indicator?id=gdp` → the same fields, and all values of all countries

```json
{"id":"gdp","step":"year","unit":"usd","state":"ok","asOf":1797990000,"updated":"2026-12-16","first":"1960","last":"2025",
 "areas":{"DE":{"at":10,"v":[215838448147,null,299801581237]},"FR":{"at":0,"v":[62225478001],"from":"Eurostat"}}}
```

- `v[0]` is the period `at` periods after `first`: `1970` here; quarters are `2026-Q3`, months `2026-11`. `null` is a period for which nothing was published. Seven digits are kept.
- `from` is there where the figures of a country are from the second source. `updated` is the day the source changed something, where it says so.
- `missing` names the areas whose own office did not answer (policy rates only): what `areas` has of them is from an earlier reading, or nothing. They are asked again after 6 hours.
- The first reading takes a few seconds, sometimes a minute: after 15 s the reply comes with `"more":true` and without `areas`; ask again.

`GET /api/economy/country?code=DE` → a row for each indicator, also for those that have nothing

```json
{"code":"DE","left":3,"rows":[{"id":"gdp","date":"2025","value":5013000000000,"prevDate":"2024","prev":4685593000000,"rank":3,"of":189,"line":[3967000000000,5013000000000],
 "from":"World Bank","state":"ok","asOf":1797990000}]}
```

- `rank` is among the `of` countries with a value for the same period, the highest first; groups have none. `line` has the last 21 years or quarters or 37 months.
- What is not known yet is read one after the other: ask again while there is `left`.

`GET /api/options?coin=BTC` → all options on `BTC` or `ETH` at Deribit, the nearest expiry first

```json
{"state":"ok","coin":"BTC","index":47274.89,"asOf":1798001481,"expiries":[{"code":"26MAR27","at":1806048000,"forward":47630.51,
 "rows":[{"strike":48000,"call":{"bid":0.119,"ask":0.12,"last":0.1179,"mark":0.1196,"iv":61.26,"open":2291,"volume":593.7},"put":{…}}]}]}
```

- Prices are in the coin; times `forward` they are dollars. `iv` is that of `mark`, in percent a year. `open` and `volume` (24 hours) are in coins. A
  side nobody quotes is `null`; a strike may lack its call or its put.
- `state` is `off`, without a chain, until the preference `options.deribit` is `true`: nothing is asked of Deribit before, and nothing after it is taken
  back. Then once a minute at most and only when somebody looks. `state` is `unavailable` with `next` when the source did not answer; the chain is the
  last one then, or empty. Nothing is kept on the disk.

`GET /api/options/greeks?name=BTC-26MAR27-48000-C` → `{"name":…,"asOf":…,"delta":0.55161,"gamma":0.00002684,"vega":95.18,"theta":-31.3,"rho":52.5,"forward":47630.51,"iv":61.26}`

- The exchange's own, in dollars for one coin: for a dollar, a point of volatility, a day, a point of interest. 404 for an option that is not in the
  chain that was read last, 409 while the source is off, 502 when the source did not answer.

## State

`GET /api/state` → the state with its `tag`; `PUT /api/state?base=<tag>` with all of it → what was saved, and `state_changed` to every tab.

- `tag` (`<epoch>-<n>`) names one state; `n` grows with every save, the epoch is new with every start of the server. A `PUT` names in `base` the
  tag of the state it changes. When that is not the stored one any more nothing is saved: **409** `{"error","state"}` with the stored state,
  on which the page repeats what the user did and saves again. Messages may overtake answers: of two tags with one epoch the higher `n` is later.
  Without `base` the state is saved in any case; only pages of the release before do that.

```json
{"version":2,"activeWatchlist":"wl-1",
 "watchlists":[{"id":"wl-1","name":"Main","sections":[{"name":"Tech","collapsed":true,"symbols":[{"symbol":"US:AAPL","display":"AAPL"}]}]}],
 "prefs":{"theme":"dark","watch.flags":{"red":["US:AAPL"]}},"activeLayout":"default","revision":1,"tag":"dk2x9q-7"}
```

- `prefs` is the front end's own JSON object, 256 KB and 32 levels at most. The server reads one key, `watch.flags`: colour (`red`, `blue`, `green`,
  `orange`, `purple`, `cyan`, `pink`) → symbols in order; a symbol has one colour, a colour 1,000 symbols at most. The symbols of a colour are
  also the list `flag:<colour>` for alerts; such ids are refused in `watchlists`. `activeLayout` is the id of a `layout` document.
- Left-out `watchlists`, `prefs` and `activeLayout` keep what is stored.
- Limits: 2 MB body, 50 lists, 100 sections and 1,000 symbols each, 10,000 symbols in all, names 80 characters. What was over one before may
  stay but not grow. A symbol is in a list once: of several entries the first stays, with the label of the user.
- A section named `""` holds the symbols above the first heading. `collapsed` is left out when false.
- `revision` counts additions to version 2 that a server without them ignores; the server sets it. The version stays 2, so the release before
  opens the file after a rollback and keeps lists, preferences and flags; it drops `collapsed`. A file without the current revision is taken over
  once at start-up, the original staying as `state.v2.bak.json`.
- **500** `the state could not be written`: nothing was saved, the page tries again by itself. A 400 it does not repeat.
- **409** `state version not supported, reload the page` when `version` is not 2: a tab still running an old front end.
- A version 1 file is migrated once at start-up; the original stays as `state.v1.bak.json`. Layouts become `layout` documents
  (the current one is `default`, the saved ones follow). `theme` becomes `prefs.theme`; a saved layout that had a theme keeps it in
  its document as `theme`; alerts of old state files stay in `prefs.v1Alerts`.
  `chartwick -check-migration <copy of the data dir>` tries both steps, and that of the alerts, checks that the release before could
  go on with the result, and prints counts only.

## Documents

Small JSON documents the front end owns, `data/docs/<kind>/<id>.json`. The server checks size, depth and revision, not content.

| Kind | Size of `data` | Count |
|---|---|---|
| `layout` | 512 KB | 200 |
| `drawings` | 1,983,616 bytes | 2,000 |
| `drawing_template`, `indicator_template`, `chart_template` | 64 KB | 500 each |
| `portfolio` | 1,983,616 bytes | 100 |
| `note` | 64 KB | 2,000 |
| `screener` | 64 KB | 200 |
| `newsflow` | 16 KB | 100 |
| `alert_preset` | 16 KB | 100 |
| `misc` | 256 KB | 200 |

All together 200 MB. An id is 1–160 of `A-Z a-z 0-9 _ . : ~ | -` (percent-encode `|` in the path). JSON nests 32 deep at most.

| Request | Reply |
|---|---|
| `GET /api/docs/{kind}` | `{"docs":[{"id","rev","updatedAt","size"}]}` |
| `GET /api/docs/{kind}?full=1` | `{"docs":[{"id","rev","updatedAt","data"}]}` |
| `GET /api/docs/{kind}/{id}` | `{"id","rev","updatedAt","data"}`, or 404 |
| `PUT /api/docs/{kind}/{id}` with `{"rev":3,"data":{…}}` | `{"id","rev":4,"updatedAt","size"}`, without the data |
| `DELETE /api/docs/{kind}/{id}` | `{"ok":true,"rev":5}` |
| `GET /api/deleted/{kind}` | `{"deleted":[{"key","id","name","at","size"}]}`, the newest first: deleted portfolios are kept for 30 days in `docs-deleted/`, 50 or 40 MB at most, and are in no backup. 404 for other kinds |
| `POST /api/deleted/{kind}/{key}` | brings one back under its id: `{"id","rev","updatedAt","size"}`; 409 when there is one of that id |

- `rev` in a `PUT` is the revision the page has, `0` for a new document. When it is not the current one: **409**
  `{"error":"document changed since it was read","doc":{"id","rev","updatedAt","data"}}`, `doc` being the current document, or
  `null` when there is none (it was deleted; put it again with `rev:0`).
- `DELETE` takes no revision.
- 404 `unknown document kind` / `document not found`; 400 `invalid document id` / `invalid document…`; 413 `document too large`;
  **507** `too many documents of this kind` / `document store is full`.
- 500 `document store error`: it did not get to the disk, send it again later. So for the state, alerts, scripts and paper trading. When it is the disk's fault
  the answer has `"disk":"full"` or `"disk":"readonly"`, and `error` says it in words.
- Every change is pushed to all tabs as `doc_changed`, without the data.

Two tools of a `drawings` document keep more than anchors and style in the field `data` of the drawing, which versions before them keep and do not show:

- `option`: `points[0]` is the entry (time, price of the underlying), each further point the expiry (moment, Unix seconds) and the strike of one leg.
  `data` = `{"legs":[{"kind":"call"|"put"|"asset","side":1|-1,"count":1,"premium":3.2}],"vol":24}`, one leg for each of those points, 6 at most.
  `premium` and `vol` (percent a year) are there only when they were typed; otherwise the model's price and the realised volatility count. The point of `asset` is that of the entry.
- `expectedmove`: `points` are the first and the last bar; `data` = `{"vol":24}` when it was typed, else none.

Damaged entries count as one long call at the model's price.

A `layout` document as the migration writes it (ARCHITECTURE section 4):

```json
{"name":"Main","grid":"1","sync":{"symbol":false,"interval":false,"crosshair":false,"time":false,"range":false,"drawings":false},
 "active":0,"charts":[{"id":"c1","symbol":"US:SPY","tf":"1D","type":"candles","indicators":[]}]}
```

## Indicators

- `GET /api/indicators?q=rsi` → `{"indicators":[{"id":"lib:rsi","name","short","category","kind","alias","pane","inputs":[…]}]}`.
  Our own library has ids `lib:<id>` and also gives `nameZh`, `desc`, `descZh`, `formula` and `ref` (docs/INDICATORS.md). `upstream:smc` and
  `upstream:chan` come from OpenBar. `extra:<file name>` are the scripts of the folder of extras (docs/EXTRAS.md), read only like those before; one that says
  `//@unlisted` is not in the list, but every request that takes an id takes it.
  `names`, where there are any: `{"other:name":"lib:rsi"}`, other names an indicator may have in saved data. Every request that takes an id takes them, too.
  `kind`: `builtin`, `upstream`, `extra`, `user`. `pane`: `overlay` or `separate`. A script of the user's or of the extras that does not compile has `error`.
- An input: `{"id":"in_0","index":0,"title":"ATR Period","kind":"int","default":10,"value":10}` with optional `min`, `max`, `step`,
  `options`, `numOptions`, `group`, `tooltip`, `quiet`. `kind`: `int`, `float`, `bool`, `source`, `string`, `timeframe`, `color`.
  `type` where it says more than the kind: `enum session symbol text_area price time`. `inline`: inputs of one text share a line;
  `untitled`: the script gives none on purpose, `title` is made up; `confirm`: to be asked for as the script is added; `inactive`: greyed out with the values given.
- `GET /api/indicators/{id}/source` → `{"id","name","source"}`, or 404.
- `POST /api/indicator/run` runs one on a symbol's bars:

```json
{"symbol":"US:AAPL","tf":"1D","session":"rth","id":"lib:ema","inputs":{"in_0":20},"limit":2000,"theme":"dark"}
```

| Field | |
|---|---|
| `id` or `source` | which indicator, or a Pine script (256 KB at most) |
| `inputs` | by input `id` (or title, or index); what is left out has its default |
| `limit` | bars, default 500, at most 20,000. Ask for as many as the chart has loaded |
| `from`, `to` | as in `/api/bars`. **`to` is the cut-off for bar replay**: for the script nothing after it exists |
| `sources` | an indicator on another: `{"in_1":{"id" or "source","inputs"?,"sources"?,"calcTf"?,"waitClose"?,"plot":0}}` puts plot `plot` (its `index`) in place of the price in the `source` input `in_1`. Five deep and 20 in all at most |
| `calcTf` | a longer timeframe to work it out on (`4h`, `1D`); `chart` for the chart's; left out, what the script's `timeframe` asks for |
| `waitClose` | with it, values only where a bar of `calcTf` has closed; left out, the script's `timeframe_gaps` |
| `visibleFrom`, `visibleTo` | the bars in view, Unix seconds. Send them, and run again as the view moves, only for results with `visibleRange` |
| `profile` | `true` measures each line, on a run of its own that is not kept |
| `bar` | with `to`: `{"t","o","h","l","c","v"}`, the bar at `to` as far as the replay has seen it, in place of what it became |
| `until` | with `bar`: the time the replay is at, inside that bar. Bars of other sizes and symbols a script asks for must have ended by then |
| `rev` | the result the page has: when it is the one before, the answer is only what changed, as an [`indicator_update`](#applying-an-indicator_update) (it has the field `delta`) |
| `theme` | `dark` (default) or `light`: what `chart.bg_color` and the like tell the script |

Errors: 404 `indicator not found`; 400 for the request. A script that fails is **400**, or **504** when it ran too long:

```json
{"kind":"compile","error":"Unknown nope","line":2,"col":6,"endLine":2,"endCol":10,
 "errors":[{"message":"Unknown nope","zh":"…","line":2,"col":6,"endLine":2,"endCol":10}]}
```

`zh` is `error`, or `message`, in Chinese; a text that is the script's own (`runtime.error()`) has none. `kind`: `compile` (`errors` has all that were found; `file` names the library one is in), `runtime` (with `bar`, the index it failed at,
`t`, when that bar opens, and `line`) or `timeout`. A run may take 3 seconds (20 when it asks for other bars), 50 million steps and
2 million array elements; 8 run at once, others wait.

## Run result

```json
{"id":"lib:ema","title":"EMA","short":"EMA","pane":"overlay","precision":2,"format":"price",
 "symbol":"US:AAPL","tf":"1D","session":"rth","t":[1797431400,1797517800],"inputs":[…],
 "plots":[{"index":0,"title":"EMA","style":"line","color":"#2962ff","width":2,"values":[60.1,60.4]}],
 "rev":1797894729805653,"cached":false,"computeMs":1.2}
```

`plots`, `inputs` and `t` are always there. Everything below is left out when the script has none, and so are fields that are `0`,
`false` or `""` (marked `?`). Colours are CSS (`#rrggbb` or `rgba(…)`); `null` in a list of colours is no colour. Per-bar lists are as long as `t`.
`overlay` / `forceOverlay` on a part of a `separate` indicator means: draw it on the price pane.
`dx?` on a time means so many bars after it (for points right of the last bar; negative left of the first).

| Field | Items |
|---|---|
| `plots` | `index, title, style, color?, width, histbase?, offset?, hidden?, forceOverlay?, values[], colors[]?, lineStyle?, trackPrice?, join?, format?, precision?, order, noScale?, noStatus?, noData?`. `style`: `line linebr step stepbr stepdiamond histogram columns circles cross area areabr`. `colors` is per bar and goes before `color`. `lineStyle`: `dashed dotted`. `noScale`, `noStatus`, `noData`: not on the price scale, in the status line, in the data window |
| `hlines` | `index, title, price, color?, style, width, order`. `style`: `solid dashed dotted` |
| `fills` | between plots `a` and `b` (their `index`), or hlines when `levels`: `index, order, title?, a, b, levels?, color?, colors[]?`; a gradient has `gradient, topValues[], bottomValues[], topColor?, bottomColor?, topColors[]?, bottomColors[]?` |
| `shapes` | `index, order, title?, style, char?, location, size, color?, text?, textColor?, arrow?, minHeight?, maxHeight?, noStatus?, noData?, forceOverlay?, points:[{t, v?, c?, tc?}]` (`v` price or arrow value, `c` colour, `tc` text colour) |
| `lines` | `t1, dx1?, y1, t2, dx2?, y2, color?, style, width, extend?, overlay?`. `style` also `arrow_left arrow_right arrow_both`; `extend`: `none left right both` |
| `labels` | `t, dx?, y?, yloc, text, style, color?, textColor?, size, textAlign?, overlay?` and a look: `tooltip?, mono?, bold?, italic?`. `yloc`: `absolute abovebar belowbar` |
| `boxes` | `t1, dx1?, t2, dx2?, top, bottom, border?, bg?, borderWidth?, borderStyle?, extend?, text?, textColor?, textSize?, hAlign?, vAlign?, wrap?, overlay?` and a look |
| `bgcolors` | one per `bgcolor()`: `index, order, title?, forceOverlay?, runs:[{t1, t2, c}]`: colour `c` on the bars opening from `t1` to `t2`, both included |
| `barcolors` | the same, for `barcolor()`: the colour of the chart's own candles; a later entry wins |
| `candles` | one per `plotcandle()`/`plotbar()`: `index, order, title, style, offset?, hidden?, forceOverlay?, noScale?, noStatus?, noData?, o[], h[], l[], c[], color?, colors[]?, wickColor?, wickColors[]?, borderColor?, borderColors[]?`. `style`: `candles bars` |
| `tables` | `position, cols, rows, bg?, frame?, frameWidth?, border?, borderWidth?, overlay?, cells:[{col, row, text?, w?, h?, tc?, bg?, hAlign, vAlign, size` and a look`}], merges?:[[col1,row1,col2,row2]]`. `position`: `top_left` … `bottom_right`; `w`, `h` in percent of the pane, left out to fit the text; the first cell of a merge holds for all of it |
| `linefills` | `a, b` (two whole `lines` items, maybe not in `lines`), `color, overlay?` |
| `tiles` | what the script shows beside the chart, in order: `title, description?` and one of `table:{cols, rows, grid?, heads?:[{title, format, sortable?, hidden?}], cells:[{col, row, text? \| v? \| na?, tc?, bg?, tooltip?}]}` and `chart:{xFormat?, yFormat, precision, x[], plots:[{title?, style, color?, width, lineStyle?, histbase?, y[], colors[]?}]}`. `format`, `yFormat`: `price volume percent date time datetime`; `xFormat`: `date time datetime`, then `x` are milliseconds. `v` is a number to be written so, `na` one that is none. `style`: `line step columns area`. `y` and `colors` may be shorter than `x`: nothing follows |
| `polylines` | `points:[{t, dx?, p}], curved?, closed?, lineColor?, fillColor?, lineStyle, lineWidth, overlay?` |
| `strategy` | below |
| `alertConditions` | `{"index","title","message"?}`, the script's `alertcondition()` calls; `hasAlertCalls` is whether it calls `alert()`. What [alerts](#alerts) can be made on beside the plots |
| `warnings` | `message, line, col, endLine, endCol`, the first 100 |
| `logs` | the newest 500 lines of `log.info()` and the like: `t, level, msg, line?`; `level`: `info warning error` |
| `alertEvents` | the newest 200, of the last 500 bars: `t, kind, index?, line?, title?, message, freq?`; `kind`: `alert condition order` |
| `profile` | what each line took: `file?, line, count, ms, selfMs` (without the lines it called)`, steps` |

How the script wants to be shown: `explicitOrder?` (what it plots lies in the `order` given, the lowest first), `aboveChart?`, `scale?` (`left right none`),
`visibleRange?`, `isStrategy?`, `calcTf?` (worked out on that timeframe, laid on the chart's bars), `scriptTf?` (what the script asks for), `waitClose?`,
`lower?`: of the library's volume estimates (`lib:up_down_volume`, `lib:volume_delta`, `lib:cvd`), the smaller bars they are from:
`{"tf":"1m","from":1797861600,"volume":true}`. `from` is the oldest, in seconds; `volume` is false where the source has none, and then there are no values. The
source's shortest are taken where it has none as short as asked for. An `indicator_update` has it too.
`banks?`: the areas (`US`, `EA`, `JP` …) whose central banks' figures a script got with `request.economic`, for the words those banks ask to have beside them; also in an
`indicator_update`.

`strategy`, for `strategy()` scripts:

```json
{"config":{"initialCapital":10000,"currency":"USD","qtyType":"percent_of_equity","qtyValue":100,"pyramiding":0,"commissionType":"percent",
  "commissionValue":0,"slippage":0,"fillLimits":0,"marginLong":100,"marginShort":100,"calcOnOrderFills":false,"calcOnEveryTick":false,"calcOnEveryHistoryTick":false,
  "processOnClose":false,"barMagnifier":false,"closeRule":"FIFO","riskFreeRate":2},
 "script":{…},
 "summary":{"equity":10420,"netProfit":420,"netProfitPct":4.2,"openPnl":0,"trades":12,"wins":7,"winRate":58.3,"profitFactor":1.875,
  "maxDrawdown":210,"maxDrawdownPct":2.1},
 "open":{"side":"long","qty":10,"avgPrice":101.2,"entryTime":1797431400,"entryId":"L"},
 "orders":[{"t":1797431400,"id":"X","comment":"tp","side":"sell","qty":10,"price":101,"pos":0,
  "closes":[{"trade":1,"t":1797345000,"price":100,"qty":10,"pnl":10}]}]}
```

`config` is what it was traded with, `script` what the script declares. `qtyType`: `percent_of_equity fixed cash`; `commissionType`: `percent
cash_per_order cash_per_contract`; `slippage` and `fillLimits` in ticks; margins in percent, 0 for none; `closeRule`: `FIFO ANY`.
`open` is the position at the last bar, all entries as one, `null` when flat. `orders` are the filled ones, oldest first, the newest 9,000 at
most; `pos` is the position after it (below 0: short), `closes` the trades it ended. A figure that cannot be worked out is `null`.
Everything else is in the [strategy report](#strategy-tester).

## Strategy tester

| Request | Reply |
|---|---|
| `POST /api/strategy/report` | the report; 204 when `rev` in the body is the one of the present result; 400 `the script is not a strategy` |
| `POST /api/strategy/jobs` | 202 and the job; 400 with the reason, 429 when four are waiting. Logout of all and a new password end and forget every job |
| `GET /api/strategy/jobs/{id}?since=3` | the job, as soon as its `seq` is above `since`, after 15 seconds in any case; 404 |
| `DELETE /api/strategy/jobs/{id}` | `{"ok":true}`; stops it, or takes it out of the queue |

**Properties.** `/api/indicator/run`, `/api/strategy/report`, `run` of a job, WebSocket subscriptions and the script sources of an alert take `"strategy"`: any of the fields of
`config` above, only those that differ from the script. Out of range: 400 `invalid strategy properties: …`. `currency` is one of `USD EUR GBP JPY
CHF CAD AUD NZD CNY HKD SGD INR KRW`, or `""` for the symbol's own.

**Report.** The body is that of `/api/indicator/run` and optionally `rev`. The run is taken from the cache when the chart has just made it.

| Field | |
|---|---|
| `title, symbol, tf, session?, rev?, config, script` | `rev` is the run result's |
| `timezone` | of `periods`; for the times of the trades by hour or weekday |
| `range` | `from, to` (opens of the first and last bar traded), `bars`, `warmup` (bars before it) |
| `all, long, short` | the figures of the closed trades, and `openPnl`, `openTrades`; amounts in the account's currency after commission |
| `account` | equity, holding, ratios, drawdowns and run-ups, of both sides as one |
| `why` | for a figure that is `null` the reason: `{"all.profitFactor":"no_losses"}` |
| `trades` | by columns, oldest first, the last `open` of them not closed: `first` (number of the first here), `total` (closed ones there are), `side` (1, -1), `entryT, exitT, entry, exit, entryId, entryMsg, exitId, exitMsg` (places in `names`), `margin` (places of those closed by a margin call), `qty, fee, pnl, pct, cum, cumPct, up, upPct, down, downPct, bars` |
| `series` | `t, equity, hold, margin` (percent of the equity in use); `thin`: lowest, highest and last point of each stretch only |
| `swings` | `up?, from, to, amount, pct`: falls and rises of the equity one after the other, the 400 largest |
| `periods` | by `day week month quarter year`: `t, pnl, trades, hold, up, down`; the newest 1,500 |
| `marginCalls` | `t, side, qty, price, pnl`, the newest 1,000 |
| `notes` | `code, vars?`: `magnifier_all magnifier_part magnifier_none` (`n` of `of` bars looked into with bars of `tf`), `bars_cut memory_cut` (only the newest `n` bars), `trades_cut few_trades no_trades rejected margin_calls ruined converted as_dollar no_rate runs_cut`, `adjusted` (prices without the dividends paid since) |

What each figure means and where its definition comes from: `docs/STRATEGY.md`.

**Jobs** are for what takes too long for a reply; one runs at a time. `{"kind":"backtest","run":{…}}` trades on the bars from `run.from` to `run.to`
(or the newest `run.limit`, or all there are; `to`, `bar` and `until` bound a replay as in a run) after up to 1,000 bars before them, 200,000 bars at most, fewer when the script keeps much by the bar.
`{"kind":"optimize","run":{…},"vary":[{"input":"in_0","from":5,"to":20,"step":5},{"input":"in_2","values":[true,false]}]}` tries every
combination of 1 to 4 inputs: 1,000 runs and 20 million bars in all at most.

```json
{"id":"5f…","kind":"backtest","state":"running","phase":"loading","done":15000,"total":0,"seq":4}
```

`state`: `queued running done failed cancelled`; `phase`: `loading running`; `done` of `total` are bars, or runs. A job that is `done` has `report`
(as above, with up to 50,000 trades) or `runs`: `inputs, titles, range, notes, rows:[{values, netProfit, netProfitPct, trades, winRate, profitFactor,
avgTrade, maxDrawdown, maxDrawdownPct, netToDrawdown, sharpe, sortino, error?}]`. A `failed` one has `error`: `no_bars too_much time_up script source on_indicator` (its `sources` read another indicator),
and `detail`. Jobs end by themselves after 10 minutes, or when nobody has asked for them for 90 seconds; results are kept 15 minutes, three at most.

## Scripts

| Request | Reply |
|---|---|
| `GET /api/scripts` | `{"scripts":[script]}` |
| `POST /api/scripts` `{"name","source"}` | 201 and the script; 400 when all sources together would have more than 16 MB |
| `GET /api/scripts/{id}` | the script, or 404 |
| `PUT /api/scripts/{id}` `{"name","source"}` | the script |
| `DELETE /api/scripts/{id}` | `{"ok":true}` |
| `GET /api/scripts/{id}/history` | `{"versions":[{"version":3,"name","savedAt","lines"}]}`, the newest first, 50 at most |
| `GET /api/scripts/{id}/history/{version}` | one of them with its `source` |
| `POST /api/scripts/{id}/restore` `{"version":2}` | the script, that source saved again as its newest version |

A script: `{"id","name","source","pane","inputs":[…],"compileError":{…}?,"updatedAt","version":3,"kind"?}`. `kind`: `indicator strategy
library`, left out when it does not compile. A change of the source makes a new `version`; a version is never changed, so that
`import anyone/Name/3` in a script always means the same text: version 3 of the saved library titled `Name` (or of the script with
that name). One that does not compile is saved all the same. Its `id` works in `/api/indicator/run` and subscriptions. 200 scripts (409 beyond), 256 KB each, names 1–100 characters.

## Editor

| Request | Reply |
|---|---|
| `POST /api/pine/compile` `{"source"}` | `{"ok","kind"?,"title"?,"pane"?,"version"?,"errors":[…],"warnings":[…],"inputs":[…],"names"?:[{"line","name","type"}]}`; `names` are those the script gives, with the type of the variable or of what the function gives, none when there are errors. A script with errors is 200 too. It makes way for every script that charts, alerts and saving compile, ends when the request does, and is 503 after 15 s |
| `GET /api/pine/reference` | `{"items":[{"name":"ta.sma","kind":"function","type":"float","params":["source","length"],"method"?,"also"?,"en","zh"}],"params":{"length":{"en","zh"}}}`: all that the engine knows; `kind` also `variable`, `constant` |

## Alerts

| Request | Reply |
|---|---|
| `GET /api/alerts?symbol=&watchlist=&status=&type=&q=` | `{"alerts":[alert],"max":400,"email":false}`; without parameters all of them. `email`: the server has a mail server, so alerts can be sent by [e-mail](#e-mail). `"silent":true`: the server [sends nothing](#an-installation-that-sends-nothing) |
| `POST /api/alerts` | 201 and the alert; 400 with the reason, 409 beyond 400 alerts |
| `GET /api/alerts/figures?symbol=US:AAPL` | what is known of a US stock before an alert on its company is made: `{"symbol","covered","price"?,"figures":{"pe":{"value"?,"why"?,"end"?,"source"?},…},"read":{"eps"?,"revenue"?},"eps"?,"revenue"?,"next"?:{"date","guessed"?,"forecast"?},"forecasts":{"eps","revenue"}}`. `covered` is false for what is no US stock. It waits for no source: `why` is `reading` while the server reads, else the reason there is no figure. `eps` and `revenue` are the last report: `{"date","at"?,"period"?,"value"?,"forecast"?,"source"?}`. The stock is followed for 10 minutes, five of them at most |
| `GET /api/alerts/{id}` | the alert, or 404 |
| `PUT /api/alerts/{id}` | replaces it |
| `PATCH /api/alerts/{id}` | changes only the fields sent: `{"name":"x"}`, `{"enabled":false}`. `conditions` and `notify` are replaced whole |
| `DELETE /api/alerts/{id}` | `{"ok":true}` |
| `POST /api/alerts/{id}/clone` | 201 and the new alert; one that has fired gives a paused one |
| `POST /api/alerts/{id}/restart` | the alert, switched on as if just made: counts from 0 |
| `POST /api/alerts/bulk` | `{"action","ids":[…]}` or `{"action","filter":{"symbol","watchlist","status","type","q"}}` (`{}` for all) → `{"done":3,"missing":["al-…"]}`. `action`: `pause`, `resume`, `restart`, `delete`, `push` and `no_push`, `loud` and `no_loud`, `email` and `no_email` (the marks in `notify`) |
| `GET /api/alerts/quiet` | the [quiet times](#quiet-times) and what they mean now |
| `PUT /api/alerts/quiet` | replaces the times; the reply is that of `GET`. 400 with the reason |
| `POST /api/alerts/quiet/loud` `{"until"}` | loud until then (Unix seconds, within 31 days) whatever the times say; 0 ends that. The reply is that of `GET` |
| `POST /api/alerts/levels` | `{"symbol","session"?,"adj"?,"inputs"}`, `inputs` as of a side of the type `level` below (its `level` does not matter) → where these levels are now, as the alerts see them: `{"poc","vah","val","poorHigh","poorLow","singles":[[low,high],…],"from","to"}`; null for one there is none of |
| `POST /api/alerts/webhook-test` | `{"url","message"?}` → the `webhook` of a log entry; sent like a firing, with example values and within the same rate limit |
| `POST /api/alerts/email-test` | no body → the `email` of a log entry: an example is sent to the address in the server's settings, at most 5 an hour. 503 without a mail server |
| `GET /api/alerts/log?limit=100&offset=0` | `{"entries":[event],"total":n}`, newest first, 2,000 are kept. Also `alertId`, `symbol`, `tf`, `type`, `q`, `from`, `to` (Unix seconds), `webhook` (`ok`, `failed`, `pending`). `q` has at most 10 words of 200 characters together, here and wherever alerts are looked for; 400 otherwise. An entry with `problem` (`{"code","message"}`) is no firing: the alert's script fails; written once, then at most once an hour |
| `GET /api/alerts/log.csv` | the same, all of it, as a file |
| `GET /api/alerts/report` | what prices did after each alert, see [the report](#the-report-on-alerts) |
| `GET /api/alerts/report/{id}?since=` | the same with the row of one alert alone and each of its firings; 404 if there is none |
| `DELETE /api/alerts/log` | `{"ok":true,"deleted":n}`; takes the same parameters, without any it empties the log. The report forgets what is deleted, also what the parameters pick of firings the log no longer has; `q` and `webhook` pick none of those |
| `DELETE /api/alerts/log/{id}` | one entry |

```json
{"name":"Breakout","symbol":"US:AAPL","tf":"1h","session":"","conditions":[
   {"left":{"type":"price"},"op":"crossing_up","right":{"type":"value","value":300}},
   {"left":{"type":"plot","indicatorId":"lib:rsi","inputs":{},"plot":0,"plotTitle":"RSI"},"op":"less","right":{"type":"value","value":70}}],
 "trigger":"once_per_bar_close","cooldownSec":0,"expiresAt":0,"message":"{{ticker}} at {{close}}",
 "notify":{"popup":true,"push":true,"sound":{"id":"bell","seconds":5},"webhook":{"url":"https://example.com/hook"}},"enabled":true}
```

A reply adds `id`, `status`, `type`, `error?`, `hint?`, `symbolErrors?`, `createdAt`, `updatedAt`, `pricedAt?` (when its conditions were last changed, where that was before `updatedAt`), `changedAt?` (since when it is the same alert for the report, where that is another time), `armedAt`, `lastTriggeredAt?`, `triggerCount?`, `now?`.
`now` has for each condition where its two sides were when it was last looked at: `[{"left"?,"right"?,"right2"?,"t"?}]`, `t` in Unix seconds for what
is another at another time, such as a sloping line. It is worked out for the reply, never stored, and missing before the first look.

- **What it watches**: `symbol`, or `watchlist` (the id of a list; judged for each of its first 200 symbols by itself, and `once` is
  once for each). `tf` is needed when anything is judged on bars (plots, sloping drawings, `moving_…`, what scripts say), else it only
  sizes the bars of the trigger. `session` and `adj` as for bars. A price of a US stock is judged on quotes in both
  sessions: with `eth` on those of 4:00 to 20:00 in New York, without it never on one from outside the regular hours. For other symbols a session
  that is not their own is judged on its bars.
- **Conditions**: up to 5, all must hold. A crossing, an entering or an exiting counts for the rest of its bar while the others are
  waited for. A condition may have its own longer `tf`.

| `op` | right side |
|---|---|
| `crossing`, `crossing_up`, `crossing_down`, `greater`, `less` | `right` |
| `entering`, `exiting`, `inside`, `outside` | `right` and `right2` in any order, or a drawing with two sides as `right` |
| `moving_up`, `moving_down`, `moving_up_pct`, `moving_down_pct`, `moving_pct` (either way) | `right`: a value above 0; `bars` 1–500: against the lowest or highest of so many bars before |
| `fires` | none; `left` is `condition`, `alert` or `order` |
| `reaches` | `left` is `time`, `right` a `time` with `at`, or a `drawing` of the shape `time` (vertical line) |
| `happens` | none; `left` is `event` |

| `type` of a side | |
|---|---|
| `value` | `value` |
| `price` | `field`: `close` (or left out), `open`, `high`, `low` |
| `plot` | `indicatorId`, `inputs`, `strategy` (properties changed, of a strategy only, as in a run), `plot` (index), `plotTitle`. On the right without `indicatorId`: another plot of the left one |
| `drawing` | right only: `drawing`, below |
| `level` | right only, against the plain or another `price`: a level of a volume or market profile, all in `inputs`, below |
| `condition` | an `alertcondition()` of a script: `indicatorId`, `inputs`, `strategy`, `plot` (its index), `plotTitle`; see `alertConditions` of a run result |
| `alert` | the script's `alert()` calls (`hasAlertCalls` of a run result), alone. Each call in the script is told of once a bar, at the close with `alert.freq_once_per_bar_close`, and with `alert.freq_all` again as the price changes, at most every 12 s |
| `order` | the fills of a strategy, alone |
| `time` | alone. On the left the clock, on the right `at`: Unix seconds |
| `event` | left only, alone: `event`, below |
| `footprint` | something of the volume footprint of the alert's bars: `inputs`, below |
| `figure`, `report` | left only, alone: `figure`, below |
| `forecast` | right only, of a `report` of `eps`: what was expected |

- **A time** is judged by the server's clock every second, not by quotes or bars: also while the market is closed. It is `once`, for one symbol, without
  `tf` and `session`; one in the past is refused. If the server was off at that moment, it is told of at the next start, with `dueAt` in the event and
  how late it is in the message. A vertical line that is moved takes the alert along; moved into the past, it does not fire and the alert is in the
  error `time_passed` until the line is moved on. One whose time is over cannot be resumed or restarted before it has another time.
- **Something that is told** (`event`, always alone, `trigger` `once` or `every`, without `tf` and `session`): `{"kind":"story","words"?,"not"?,"lang"?:"en|zh","flow"?}`,
  a new story, with words as in `/api/news/stories`; `flow` is the id of a `newsflow` document and stands in place of `symbol` and `watchlist`.
  `{"kind":"earnings","days":0–30}`, the next report is so many days away or fewer, once for a guessed date and once for the one the company names.
  `{"kind":"results"}`, a company has reported: from its 8-K or the earnings calendar, whichever is first. `{"kind":"filing","forms"?:["8-K"]}`; an amendment
  (`8-K/A`) counts as its form. Told of is only what is newer than the alert; what only has a day must not have been there at its first look. Each thing
  once, a story in several papers once; a title that is used again is another story after 18 hours. At most 5 entries of the log at a time (the last says how many more). Looked at every 15 seconds; how old the
  answers may be: news of one symbol 15 minutes, of a list and filings 30. Placeholders: `{{event.title}} {{event.paper}} {{event.url}} {{event.date}}
  {{event.text}}`. Events of the log have `url` and the time of what happened in `barTime`; `symbol` is empty for a story of a market. Codes of errors:
  `flow_missing`, `flow_of_chart` (it follows the symbol of the chart, which the server does not know), `no_room` (alerts on news and filings together are about
  too many symbols: 150 questions, a symbol in one language is one; nothing is asked for this one), `no_answer` (none of its sources for two hours), `no_company`
  (reports and filings are of US companies only). One without room is refused with 409 when it is made, copied or changed.
  They are in a file of their own, `data/alerts_events.json` with what each was told of: `alerts.json` keeps its format, and the version before can read
  and write it without costing them.
  `{"kind":"enters","flow":"<id of a saved screen>"}` and `"leaves"`: a symbol comes into the result of a screen, or is no longer in it. The server looks every 5 minutes at up to 20 screens, asks the table
  what the document's `ask` says (the page writes it: the query of `/api/markets/…` without `offset` and `limit`) one screen after the other, and keeps who is in it and who is not in `cache/markets/screens.json`. What a look changed goes, a line each, into `screens.changes` beside it; all is written into the first only when those lines come to 1 MB, at the first change after a start and when the server stops, so that earlier versions find everything there. Only what was judged at both looks has come or left:
  not told is what is in it at the first look, what had no value to be judged by, and what is new in the table, missing from it (an exchange that is silent) or back in it. Prices older than a visitor would get are not judged; about stocks of other countries the message says of when the prices are; the same symbol is told of again after 18 hours at the earliest. Errors: `screen_missing`, `screen_old` (saved without `ask`: save it once more), `screen_wide` (over 2,000 results),
  `screen_slow` (three looks in a row most of the market had no averages yet), `watchlist_missing`, `no_answer`. The version before keeps such an alert but does not judge it.
- **A company** (always alone, `trigger` `once` or `every`, without `tf`, `session` and `adj`; US stocks, and those among the symbols of a list):
  `{"type":"figure","figure":"pe"}` is what it is worth or reports, by the names of the screener's columns: `pe`, `cap`, `fromHigh`, `fromLow` and all of its company
  reports (`ps`, `divYield`, `roe.t` …, `cols` of `/api/markets/stocks`), with `crossing`, `crossing_up`, `crossing_down`, `greater`, `less` and a `value`: percent as 1.8, money in dollars.
  `{"type":"report","figure":"eps|revenue"}` is the next report, `greater` or `less` than a `value` or, of `eps`, the `forecast`; once for each report that comes in after the alert was made.
  No free source has a forecast of the revenue: that is refused. The revenue is from the filing with the SEC, which may be days after the announcement; without a figure or a
  forecast the alert says so. Each stock is looked at every five minutes at most, on prices that were heard anyway and the newest statement.
  Codes of errors: `figure_missing`, `company_missing`, `forecast_missing`. `hint` (`{"code","message","zh"}`: `figure_reading`, `no_forecast_yet`) says of an active alert what it still waits for. `session`, of any alert on a price: its last price is from before it was made; it begins with the first price of the next session.
  Placeholders: `{{figure.name}} {{figure.value}} {{figure.level}} {{figure.forecast}} {{figure.surprise}} {{figure.period}} {{figure.source}} {{figure.text}}`.
  They are in a file of their own, `data/alerts_figures.json`, for the same reason as the events.
- **A position** (`drawing` of the shape `plan`: a long or short position, points entry, target, stop) goes with `crossing` of the plain `price`, alone.
  Each of its prices counts by itself: `once` is once for each, counted anew from the entry on, and the target or the stop after the entry ends the
  alert; `once_per_bar`, `once_per_minute` and `cooldownSec` hold for each price. The event names those crossed in `parts` (`entry`, `target`,
  `stop`), the message in `{{position.level}}`. When one price of the drawing is moved, what is known of the others stays.
  After a gap at most the last ten crossings are told of at once.
- **Any level of a Fibonacci drawing**: `levels`, up to 32 ratios, in place of one `level`, with `crossing` of the plain `price`, alone. Each counts by itself as those of a position do, but `once` is over
  with the first. The alert follows the levels the drawing shows. `parts` has the ratios crossed (`"0.5"`), and `level` is always one of `levels`, for versions that know only that.
  What is written at the levels is in `texts` (`[{"v": 0.5, "text": "…"}]`, taken from the drawing) and goes into the message with `{{level.text}}`, also with one `level`.

- **A level of a profile** is worked out on the server from the same bars and with the same rules as on the chart, and moves while its period runs. Only
  the price reaches it: a level that jumps over the price is no crossing. `inputs`: `of` (`tpo`, `volume`), `level` (`poc`, `vah`, `val`; of `tpo`
  also `single`, `poorHigh`, `poorLow`), `period` (`day`, `week`, `month`, `quarter`, `year`), `every`, `back` (0 the running period, 1 the last one with bars before
  it), `tf` and `session` of its bars, `valueArea` (70), rows by `rowSize` or `rows`, else about 30 of a round size, `block` (minutes, 30), and either `hours` (`all`, `regular`, `pre`,
  `post`, `custom` with `start` and `end` in minutes) or `parts`: up to five `{"name","start","end","zone"}`, a bar belonging to the one that opened last. `zone`, `early` and `tick`
  are the symbol's when left out. `single` goes with crossings only: the price comes to the nearest zone from outside. While a block runs, `single` and the poor ends
  are those of the blocks that are over, for the price fills them as it comes. A level there is none of (no single prints today) never fires and is no error. Not for watchlists.
- **A volume footprint** (coins whose source tells what was bought: pairs and perpetuals of Binance; refused for everything else, nothing is estimated). `inputs`:
  `figure`, `rowSize` (0: a fifth of the usual range of a bar), `imbalance` (300, percent: a row counts that has more than so much of its diagonal neighbour), `stack` (3 rows), `valueArea` (70), `back`. `figure` is a number on the left,
  `delta`, `bought` or `sold`, compared with a `value`; or something that happens, `buyImbalance`, `sellImbalance`, `buyStack`, `sellStack`, with `fires`, told of once for each
  row of a bar; or on the right, against the plain `price`, a price of it: `poc`, `vah`, `val`, with `back` 0 of the bar that runs and 1 of the one before. The rows are
  made of bars of 1m, for bars longer than a day of 1h. A bar that closes waits up to a minute for the last of them.
- **A drawing**: `{"docId":"main~US:AAPL","id":"d1","tool":"trendLine","points":[{"t","p"}],"extendLeft":false,"extendRight":true,
  "edge":"upper","level":0.618}`. The alert keeps this copy and follows changes of the document; when the drawing is deleted it goes on
  with the last geometry and has `"gone":true`. `mod` is the number the page gives each version of a drawing: a save that arrives late, with an older one, changes nothing. An alert that is
  saved with an older one than the stored document has is answered, and goes on, with the drawing as it is stored. `shape` comes from `tool` if left out: `level` (horizontal line, ray), `line` (trend line,
  ray, extended, info line, angle, arrow), `channel` (parallel channel: 3 points), `box` (rectangle), `levels` (Fibonacci, with `level`), `time`
  (vertical line), `plan` (long and short position).
  `vwap` (anchored VWAP, one point). `logScale` says that the chart had a logarithmic scale when the alert was made: a `line` or `channel` is straight on that scale then, the middle
  of a `channel` or `box` lies there, and `levels` are spaced evenly on it if the drawing asks for that (`logLevels`). Without it all of this is linear; with a price of zero or less, too. A `vwap` is worked out from the alert's own bars since its point, up to 20,000: `source` (`hlc3`), and with `band` (`b0`, `b1`, `b2` of the drawing)
  one of its bands, `bandSize` deviations or, with `percent`, percent wide, both sides of it without `edge`.
  `edge` (`upper`, `lower`, `middle`) makes one line of a channel or box. Lines are straight from bar to bar, as on the chart.
- **Trigger**: `once`, `once_per_bar`, `once_per_bar_close`, `once_per_minute`, `every` (with `cooldownSec`). A state such as `greater`
  fires at once if it holds already; with `every` again when it begins anew, and with a cooldown also while it lasts.
  What scripts say (`alert`, `order`) comes as often as they say it.
- **`status`**: `active`, `paused`, `triggered` (a `once` that has), `expired`, `error` with `"error":{"code","message"}`: `script_error`,
  `indicator_missing`, `plot_missing`, `no_data`, `too_many_series` (100 different charts for all alerts), `watchlist_missing`,
  `watchlist_empty`, `drawing_ended`, `time_passed`. An alert in error stays on and goes on when it can. `symbolErrors` names the symbols of a list
  in trouble. `type`: `price`, `time`, `event`, `company`, `indicator`, `drawing`, `script`, `strategy`, `watchlist`.
- **`expiresAt`** 0 is never. `resume` and `restart` give an expired alert as long again as it had.
- **Message**, up to 4,000 characters, plain text: `{{ticker}} {{exchange}} {{interval}} {{open}} {{high}} {{low}} {{close}} {{volume}} {{time}}`
  (the bar's open, UTC) `{{timenow}} {{plot_0}}`…`{{plot_19}} {{plot("RSI")}} {{syminfo.currency}} {{syminfo.basecurrency}} {{alert.name}}`, and for
  orders `{{strategy.order.action}} .contracts .price .id .comment .alert_message`, `{{strategy.position_size}}`, `{{strategy.market_position}}`, `…_size`,
  `{{strategy.prev_market_position}}`, `…_size`. `{{exchange}}` and `{{ticker}}` are as in `ticker` of `/api/symbol`: `NASDAQ` and `AAPL`, `CME_MINI` and `NQ1!`. Unknown ones stay as they are. Without a message the script's own is sent, or one like
  `AAPL crossing 300`.
- **Webhook**: a `POST` of the message, as `application/json` if it is JSON, else `text/plain`. Only to public addresses, `http` or `https`
  on ports 80 and 443; no redirects; 3 s; a 5xx other than 504 is tried up to three times more, 5 s apart; 30 a minute to one host, 60 in all.
- Bodies up to 64 KB, names 200 characters.
- **An event** of the log: `{"id","alertId","name"?,"type","symbol","tf"?,"message","price","value"?,"level","barTime"?,"firedAt","dueAt"?,"since"?,"parts"?,"url"?,"notify":{"popup","push"?,"sound"?},
  "quiet"?,"webhook"?:{"status":"ok|failed|pending","code"?,"error"?,"tries"?,"ms"?},"email"?:{…}}`, `email` with the same fields. `"unsent":true`: it would have gone out by push, webhook or e-mail, but the server [sends nothing](#an-installation-that-sends-nothing). `value` and `level` are the two sides of the first condition.
  `error` is a class: `blocked_address`, `rate_limited`, `dns`, `connect`, `tls`, `timeout`, `redirect`, `http_status`, `network`, `queue_full`,
  `interrupted` (the server stopped before it was sent; it is not sent again). `quiet` is an alert that fired at a quiet time: `notify` then has what was left.
- **After a gap**: when a symbol had no prices for three minutes (the server was off, the source did not answer), the new ones wait up to 20 s until
  the bars of a minute since the last look were judged. What was reached in between fires once, with `dueAt`. Then the prices that waited are judged, each in its turn. Where the
  bars take longer the prices do not wait for them, and what the bars tell of comes later; a look that fails is repeated once, a minute later.
  Prices that wait when the server stops wait again after the next start.
- **A split** of a US stock: a price 1.38 times the last one or more, or as much below it, waits likewise, up to 20 s, until the sources of splits were asked (once in five
  minutes for a stock). If one of the last four days, or since the last price, explains the move, the numbers that alerts on the stock compare its price with are turned into those of the new shares, and nothing fires for
  the split itself. The alert has `"split":{"at","new","old"}` then and the `hint` `split`, until its conditions are changed; no hint where all it waits at are lines that were left at the old prices. Percentages stay. The points of a line of the chart
  are turned in the alert, unless the line has the new prices already: the page has marked it for the split (`splits` of the drawing), or it was moved since the day of the split began, to nearer where the
  split puts it than to where it stood. For this the `drawing` of an alert keeps `moves?` (`[{"at","points"}]`, where it stood before the first move of a day, ten days back), `marked?` and `splits?` (`[{"at","new","old","left"?}]`: turned for by the alert before the line was; `left` where the page
  has marked the line to stay as it was, and the alert waits at the old price as well). A line that is stored at the new prices without a mark is done with its splits; `stood?` (`{"at","points","splits"}`) keeps for ten days where
  it was, so that Undo puts it behind them again. What a page sends of these for an alert that exists is passed over. An alert that is made anew, as Undo and a backup do, brings them along, with `pricedAt`: of when its prices are (Unix s; what cannot be is left out).
  Alerts that only look at closed bars are turned as well, where the bars leap like that and a split explains it, and go on from the last bar in the new shares. "Greater" and "less" than a line that is at the new prices already wait for the first price after the split. A smaller split, or one that nobody knows of yet, is a price like any other.
  An alert whose conditions were changed on the day of the split or later is left as it is, as the new price may have been typed; another name, or switching it on, is no such change.
- **Version 1**: a body without `conditions` is read as before (`kind`, `condition`, `level`, `indicatorId`, `inputs`, `plotIndex`, `plotTitle`, `frequency`,
  `note`) and leaves alone what it cannot know of. Replies and events carry these fields for one more version; `kind` is `other` where they
  cannot tell. `data/alerts.json` is migrated at the first start, after a copy to `alerts.v1.bak.json` (and `alerts_log.v1.bak.json`).

### The report on alerts

`{"working","done","of","at","missing":["US:AAPL"],"rows":[{"alertId","since","state","name"?,"type","tf"?,"symbols":[…],"moments","first","last","spans":{"day":card,"week":card,"month":card}}]}`,
the alert that fired last first. What is measured and how: [OUTCOMES.md](OUTCOMES.md).

- It is worked out in the background when somebody asks, from daily bars, and kept until an alert fires, something is deleted or an hour is over (five minutes where a symbol had no bars: `missing`). A
  request waits 2 s at most. With `working` true the rows are those of before, of the time `at`, or there are none yet; `done` of `of` symbols are ready. Ask again then.
- **A row** is an alert for as long as it waited for the same thing. `since` is when that began. After a change of its conditions, symbol, interval, session or adjustment it goes on in a new row, and the old one has the
  `state` `changed`. Another name, a pause, a split and a line that is dragged on the chart change nothing. `deleted`: the alert is gone, its row stays. `since` 0 is of entries from before this was written down, when the alert has been changed after them.
- `moments` are the firings that are kept, 10,000 of all alerts together, in `data/alerts_past.json`: more than the 2,000 of the log. Of one alert on one symbol there is one in three hours, as the others would not count anyway. What the log
  has and the file lacks is added at each start, so the first report has all of the log in it. Without a price (some news and times) there is none, and entries with `problem` are none.
- **A card**: `scored`, `pending`, `overlap`, `noDays` and `price` count the moments by what became of them; `groups`, `verdict` (`stands_out`, `no_different`, `too_early`), `rank` and the `bar` it has to exceed; `up`, `typical`, `usualUp`,
  `usualSize`, `usualLow`, `usualHigh` (0.05 is 5 %). A symbol in `missing` counts as `noDays` until its bars are there. A day, a week and a month are 1, 5 and 21 days of a market that closes, 1, 7 and 30 of one that does not.
- With `{id}` the row has `"results":{"day":[{"id","symbol","at","price","status","until"?,"move"?,"rank"?}],…}` too, the newest first. `id` is that of the log entry, which the log may not have any more; `price` is in the shares of then.

### Quiet times

`{"on":true,"loud":[{"days":[1,2,3,4,5],"from":"09:30","to":"16:00","zone":"America/New_York"}],"push":"silent","holdWebhooks"?,
"loudUntil"?,"now","quiet","until"?}`: `loud` are the times at which alerts may make noise, 20 at most.

- `days` are those on which a time begins, 0 for Sunday; one whose `to` is not after `from` ends on the next day. Each counts by the clocks of its
  own `zone` (an IANA name, not `Local`), so the hours of New York move by one in Singapore when its summer time begins. Holidays are not known.
- At all other times an alert fires as ever and is in the log, with `quiet`, without popup and sound. A push goes out without a sound, or not at all
  with `"push":"none"`. Webhooks go out unless `holdWebhooks`. An alert with `"notify":{"loud":true}` does not care.
- `"notify":{"again":true}` with the trigger `once`: having fired in a quiet time the alert stays on, with the `hint` `again`. Further times in the quiet are left out, also of the log; the next time its
  conditions hold when it is loud it tells and is over. A webhook that went out in the quiet time does not go out again then. It is dropped where it means nothing (another trigger, a time, news, reports, positions of a drawing). The version before does not know it: there the alert fires once more, in the quiet time too.
- `quiet` is whether it is quiet at `now`, the server's clock; `until` is when that changes, missing for never. Pages get `alerts_changed` when it does.
- They are in `data/alerts_quiet.json`, written when they are first set; without it nothing is quiet. `alerts.json` keeps its version: the version
  before reads it, does not know `loud` and leaves it out of what it writes. A file of times that cannot be read makes no alert quiet.
- **Presets** are documents `alert_preset`: `{"name","order","conditions"?,"trigger","cooldown","expires"?,"message","notify"}`, conditions as above
  without fixed prices, `expires` in seconds from the making, 0 for never. The server does not read them; the page does, as something that may hold anything.

### An installation that sends nothing

`CHARTWICK_SILENT=true` (or `-silent`) is for a second installation on a copy of the data: alerts are judged, listed and shown in open pages as always, but no webhook,
push message or e-mail leaves, tests and what was still waiting in the copied data included. A value that is neither true nor false ends the start.

- All three go through one door, `internal/outgoing`, which is shut then; what comes to it fails with the class `silent`, is not tried again and changes nothing in `push.json`.
- `GET /api/push` has `"silent":true` and an empty `key`, and `PUT /api/push` answers 409: the browser's subscription is not touched.
- The two tests of alerts answer 200 with `"error":"silent"`, that of a device `{"ok":false,"error":"silent"}`.

### E-mail

Off, and not to be seen in the page, until the server's environment names a mail server: `CHARTWICK_SMTP_SERVER` (`host:port`), `CHARTWICK_SMTP_USER`,
`CHARTWICK_SMTP_PASSWORD`, `CHARTWICK_SMTP_FROM` (else the user), `CHARTWICK_SMTP_TO` (else the sender). Then an alert with `"notify":{"email":true}` is sent as plain text.

- Who gets it is said there only; no request can name an address. The password is in no reply and no log.
- Always encrypted: TLS from the first byte on port 465, else `STARTTLS`; a server without it gets neither name nor password (`no_tls`). Public addresses only.
- 30 messages an hour, 16 KB of text; tests are not among them, there are 5 an hour (`hourly_limit` after that). A message is not sent again once the mail server may have it (`uncertain`), so none comes twice.
- `error` is a class as for webhooks, or `no_tls`, `sign_in`, `refused`, `uncertain`, `hourly_limit`, `queue_full`; `code` is what the mail server said.
- Quiet times hold e-mails back as they do pushes: with `"push":"none"`, unless the alert is `loud`.
- What an alert on a watchlist fires within 2 s of the one before, for 10 s at most, is one letter with a line for each symbol. It counts once for the hour, and each entry of the log has its result.

## Push

Alerts on devices without an open page (Web Push). An alert goes there when its `notify` has `"push":true`.

| Request | |
|---|---|
| `GET /api/push` | `{"key","devices":[{"id","service","agent","current"?,"createdAt","sentAt"?,"failedAt"?,"error"?,"code"?}]}` |
| `PUT /api/push` | `{"endpoint","p256dh","auth","lang"?,"resume"?}` → `{"ok":true}`: this browser gets alerts without an open page. 400 no address of a known push service, or no valid key; 409 when the server [sends nothing](#an-installation-that-sends-nothing) |
| `DELETE /api/push/{id}` | `{"ok":true}`: that device gets nothing any more. 404 |
| `POST /api/push/{id}/test` | `{"ok":true}` when the push service took an example, else `{"ok":false,"error","status","gone"}`. 404 |

- `key` is the server's public key, `applicationServerKey` of `pushManager.subscribe`; what that gives is the body of the `PUT`. Each session has one
  device, and its `id` is that of the session. The address is never told again: `service` is whose it is.
- With `"resume":true` only what was on is renewed (another address, or a new session after one that ran out by itself); 404 when nothing was. Pages
  ask that at every start.
- Addresses are taken from Google (`fcm.googleapis.com`), Mozilla (`*.push.services.mozilla.com`), Apple (`*.push.apple.com`) and Microsoft
  (`*.notify.windows.com`) only, `https` on its usual port.
- The text is encrypted for the one browser (RFC 8291), so its maker sees when something comes and how long it is, not what. Requests carry a token
  signed with the server's key (RFC 8292) and `Contact` of `internal/push/key.go`, an address of nobody: Apple may refuse that.
- A message is tried three times within about 70 s if there is no answer or a 429 or 5xx, and kept for 12 h by the push service for a device that is
  off. After 404 or 410 the device is forgotten. While one is on its way what else fires is collected; more than three are told of in one message.
- An alert on a watchlist that fires for many symbols at once sends the first at once and one message for all of them in its place, 2 s after the last and 10 s after the first at the latest.
  In the log, and to webhooks, each symbol stays by itself.
- Signing out, ending a session from another device and changing the password end it (the last not for the browser that does it). A session that runs
  out by itself: a word a day before, one at the end, and nothing after it until somebody signs in there again. Messages do not keep a session alive.
- `error` is a class as for webhooks, `code` the status for `http_status`.
- `data/push-key.pem` is the private key, made at the first start, `data/push.json` the devices, both 0600. Neither is in the [backup](#backup); the marks
  of the alerts are. Without the key every device has to be turned on anew, which its page does by itself when it is opened.

## Paper trading

Play money on real prices. **Nothing here reaches a broker or an exchange**: orders live in `data/paper.json` and are filled by the
rules below, with or without a browser open. Bodies up to 64 KB.

| Request | |
|---|---|
| `GET /api/paper/accounts` | `{"accounts":[account],"currencies":["USD",…]}`; there is always one. 20 at most |
| `POST /api/paper/accounts` | `{"name","currency":"USD","start":100000,"settings"?,"kind":"paper"}`, all optional |
| `GET`, `PATCH`, `DELETE /api/paper/accounts/{id}` | PATCH takes `{"name"?,"settings"?}` |
| `POST /api/paper/accounts/{id}/reset` | starts over, with `{"start"?,"currency"?,"name"?,"settings"?}`; the old account is kept as a backup |
| `GET /api/paper/accounts/{id}/history` | `{"history":[order],"fills","trades","journal","ledger","equity","payouts":[payout],"report"}`, oldest first, left out when empty |
| `GET /api/paper/accounts/{id}/symbol?symbol=` | what a ticket needs: `{"symbol","facts","open","price","t"}`; `open` tells whether a market order would fill now |
| `POST /api/paper/accounts/{id}/orders` | an order, below. `clientId` makes it safe to send again: the same id gives the first order back |
| `PATCH`, `DELETE /api/paper/accounts/{id}/orders/{order}` | PATCH takes `qty, limit, stop, trail, tif, expiresAt, levels, oco`; 409 when it no longer works |
| `DELETE /api/paper/accounts/{id}/orders?symbol=` | cancels all, or those of a symbol |
| `POST /api/paper/accounts/{id}/close` | `{"symbol","qty"?,"reverse"?,"clientId"?}`: all of the position without `qty`; `reverse` turns it around |
| `POST /api/paper/accounts/{id}/protect` | `{"symbol","levels":[level]}` sets TP and SL of a position in place of those it had, `[]` for none |
| `POST /api/paper/accounts/{id}/bars` | `{"symbol","size":60,"bars":[{"t","o","h","l","c"}]}`: bars a replay went through, for an account of kind `replay`. Bars it has had are skipped |
| `GET /api/paper/backups` | `{"backups":[{"file","time","name","currency","balance","trades"}]}`, the last 30 |
| `POST /api/paper/backups/{file}/restore` | as a new account, without its orders |

All that change something answer `{"account","order"?,"events"?}` once it is on disk (bars: at once). 400 with the reason, 404.

```json
{"symbol":"US:AAPL","side":"buy","type":"limit","qty":10,"limit":250,"tif":"gtc","clientId":"…",
 "levels":[{"tp":270,"sl":240,"percent":50},{"tp":280,"trail":{"value":2,"unit":"percent"},"percent":50}]}
```

- `type`: `market`, `limit`, `stop`, `stop_limit` (`stop` and `limit`), `trailing` (`trail`, unit `price`, `ticks` or `percent`).
  `tif`: `gtc`, `day` (to the end of the trading day that is on, or the next), `gtd` with `expiresAt`. Up to 4 `levels`; 500 working
  orders, with the TP and SL that entries will bring; 100 symbols over all accounts.
- `oco` of a new order: a second entry of the same symbol, with the same fields but `symbol`, `clientId` and `oco`. Both are taken or neither; when one fills, the
  other is cancelled (`other_side_filled`). They have the same `group`, and only the larger of their margins is counted. A pair of which one would fill at once is refused with
  `pair_fills_at_once`. In a PATCH `oco` is the id of the working entry to become a pair with, `""` to be by itself again; an entry that was a pair with another leaves it. When the price jumps
  over both, or a bar reaches both, the one nearer to where the price was fills.
- An order that is refused is an order too: `status` is `rejected` with a `reason` such as `insufficient_margin`, `stop_on_wrong_side`,
  `bracket_on_wrong_side`, `no_price`, `no_exchange_rate`. Other states: `working`, `filled`, `cancelled`, `expired`.
- An account: `id, name, kind, currency, start, balance, settings, rev, positions{symbol: {qty, avg, …}}, orders, marks, facts{symbol:
  {class, tick, point, rate}}, figures{equity, unrealized, used, available, orderMargin, liquidation}, fees, realized, earned, due:[payout], maxDD, …`.
  `settings`: `{"leverage":{"stock":2,"future":20,"index":20,"fx":50,"crypto":5},"commission":{"type":"percent"|"unit"|"order","value"},
  "slippage":ticks,"extended":false,"dividendTax"?:percent,"goal"?:{"profit","loss"}}`.
- P&L = quantity × price change × `point` (a contract's multiplier) × `rate` (today's daily close of the currency pair). USDT and other
  dollar coins count as dollars. Without a pair for the currency orders are refused.

How orders fill:

- The price is the last one the server has, at its time: sources give no bid and ask, and some are delayed (`delay` of the symbol);
  no delay is made up for. `slippage` is taken off market and stop fills.
- Live quotes fill first; once a minute, and after a restart, the one-minute bars since then fill what the quotes jumped over. Of the
  minute an order was made in only its close counts. What the source's one-minute history no longer has is lost.
- Limit: at its price; at the open of a bar that opens better, or of the first quote after half an hour without one or in the account's hours. Stop: at its price; at the open of a bar, or the quote, that jumps over it.
- Inside a bar the worse is assumed: stop-loss, forced closing, other orders, take-profit. A position opened inside a bar can be stopped
  out in it but not reach its target before the next.
- Only in the regular hours, with `extended` around them too (futures: always the whole session). Before that a market order waits.
  Holidays are not known, but nothing fills while a symbol does not trade: until its price has changed, or it has a one-minute bar, in
  the last half hour. Nor by the first two seconds of a new connection: some sources begin with old prices.
- Positions are netted by symbol. TP and SL can only reduce a position; of a pair one cancels the other.
- An order fills whole, if equity covers the margin of all positions after it, otherwise it is refused. Closing needs no margin. When equity
  falls below **half** the used margin, the position whose price moved is closed at that price.
- A **split** of a stock turns positions, orders, their TP and SL and trails into the shares of the new day (journal: `split` with `symbol, new, old, at`); the
  worth stays. What was traded after that day, before anybody told of the split, is in the new shares already and is left as it is. The same ratio within five days is
  carried out once. A split of 1.1 for 1 or more is carried out at the first price since its day that has moved like it (nearer to the ratio than to none): one that was put off waits. A first price after three hours without one that is 1.38 times the last or more, or as much below it, waits, and new orders are refused with `split`, until the
  source of the events, asked every five minutes, tells of a split, or for 30 minutes and 15 of the regular hours; then the one-minute bars since are taken as they are.
- A **dividend** of a stock or fund goes to who holds it when its ex-date begins (midnight at its exchange), and is booked at the first look, once a minute, on its day of payment;
  a short position pays it. `due` has those that are earned and not booked, told anew from the source of the events until then, `payouts` those that are: `{"symbol","ex","pay","untold"?,"qty","each","currency","tax"?,"amount","t","beside"?}`,
  `qty` below zero for a short position, `tax` and `amount` in the account's currency at the rate of the booking. Without a day of payment (`untold`) it is 30 days after the ex-date. Shares × amount is
  rounded to the cent, then `dividendTax` percent are kept back, from long positions only. Journal and ledger have it as `dividend`, the event is `{"kind":"dividend","payout"}`.
  Booked once: another day for the same dividend, up to four days off or paid on the same day, or up to twenty for the same amount when the source has forgotten the old one, is that dividend still. One that is told
  only after another within four days of it was booked counts as that one, whatever its amount; `beside` has the ex-dates that were told together with it, which are others. What was
  booked is not changed any more. Nothing is paid whose day of payment was before the account began, or before this version first read it (`paysFrom`). Accounts of a replay have no dividends.
- `equity` has a point every five minutes while something is held, later the last one of each day. `sharpe` and `sortino` in `report` are of the returns of
  calendar days in UTC, a day without a point being one without a return, times √365; 0 with fewer than six days.

## Portfolios

A portfolio is a document of the kind `portfolio` (above), written by the page through `/api/docs`. These routes store nothing; they work out what
it says. The rules and the formulas are in [PORTFOLIO.md](PORTFOLIO.md).

```jsonc
{"name":"Main","currency":"USD","benchmark":"TVC:SPX",
 "cash":"auto",          // on, off, or auto: counted once a deposit or a withdrawal is entered
 "riskFree":0,           // percent a year, for the Sharpe and Sortino ratios
 "skip":["split:US:AAPL:2020-08-31"], // offers that are not wanted
 "txs":[{"id":"t…","seq":5,"date":"2025-03-14","type":"buy","symbol":"US:AAPL","qty":"10","price":"172.35","fee":"1","note":"…"}]}
```

| Type | Needs | May have |
|---|---|---|
| `buy` `sell` `short` `cover` | `symbol qty price` | `fee`, `currency` (where nobody knows that of the symbol), `rate` |
| `deposit` `withdrawal` | `amount` | `currency rate` |
| `dividend` | `symbol amount` (of all shares, before tax) | `fee` (the tax), `currency rate` |
| `fee` | `amount` | `symbol currency rate` |
| `split` | `symbol ratio` (`"4:1"`: four new for one old) | |

Numbers are texts of at most 15 digits and 10 decimals, without a sign. A `rate` is what one unit of the currency was in that of the portfolio;
without one that of the day's pair counts. 10,000 transactions and 200 symbols at most.

| Route | |
|---|---|
| `GET /api/portfolios/{id}/report` | everything the page shows: `Report` in `server/internal/portfolio/report.go`. 404 for none, 400 for a document that is no portfolio |
| `GET /api/portfolios/close?symbol=&date=2025-03-14` | what a share closed at on a day, in the shares of that day (splits since are taken back), for the form of a transaction: `{"symbol","price":"172.35","on":"2025-03-14","why"?}`. `on` is an earlier day on a weekend or a holiday. Without a price it is `""` and `why` is `none` (no close within ten days), `pending`, `failed`, `splits` (nobody tells them) or `adjusted` (prices only had without the dividends since) |
| `POST /api/portfolios/check` | `{"data":portfolio}` → `{"problems":[…],"more":0}`: what is wrong with the transactions by themselves, 300 at most, and how many more there are. Stores nothing and asks no source |

- The report waits up to 8 s for prices. What has not come is in `pending`, and the next question finds it; `failed` did not come at all.
- `problems`: `{"tx","code","counted":"all|part|none","held"?,"close"?}` with the codes `unreadable symbol date number future too_many too_many_symbols
  too_much nothing_held no_rate price_far`.
- `gaps`: days something was held that had no price, with the price that stood in: `{"symbol","from","to","why":"before|gap|after|none","used":"close|trade","price","of"}`.
- `offers`: splits and dividends that are known and not entered: `{"key","kind","symbol","date","held","short","ratio"?,"amount"?,"each"?,"currency"?,"paid"?}`.
  They count for nothing until the owner takes them over.
- `income`: dividends less tax by month in the portfolio's currency, `[{"year","months":[12],"total"}]`, the newest year first.
- `spans[].return`, `yearly`, `money`, … are fractions; null where there is no such figure.

## Backup

What the user has made, as one JSON file, and such a file put back (`server/internal/backup`).

| Request | |
|---|---|
| `GET /api/backup?parts=layouts,notes&webhooks=1` | the file. `parts`: `settings watchlists layouts alerts scripts templates notes portfolios`, all when left out |
| `GET /api/backup?layout={id}` | a file with this layout, its drawings, the pictures in them and the own scripts on its charts |
| `POST /api/backup/files` | **201** `{"id","piece":1048576,"max"}`: begins to send a file. One at a time; it goes after its import, or after an hour |
| `PUT /api/backup/files/{id}?at=0` | the piece of the file (raw bytes, `piece` at most) that begins at this byte → `{"size"}`. The last one may be sent twice; 409 when one is missing |
| `POST /api/backup/check` with `{"upload" or "kept","parts","exact","as","name"}` | the plan: what an import would do. Nothing is changed |
| `POST /api/backup/import` with the same and `{"digest"}` | `{"kept","plan","failed"}`. **409** `{"error","plan"}` when the plan is not the one with this digest any more |
| `GET /api/backup/kept` | `{"kept":[{"name","madeAt","size"}]}`, the newest first |
| `GET`, `DELETE /api/backup/kept/{name}` | one of them |

- `parts` left out: all the file has. `exact` also removes what the file does not have, in the parts of which it has everything (`whole`).
  `as` and `name` give the layout of a file with only one another id and name, so that it comes beside the one it was.
- The plan: `{"madeAt","has":[…],"whole":[…],"layout","webhooksLeftOut":0,"sendsTo"?:["host"],"same":{"notes":3},"entries":[{"part","kind","id","name","do","why"}],"digest"}`,
  `do` being `add`, `replace`, `remove`, or `refuse` with the reason in `why`. An entry with an id there is already replaces that one; what is just
  like it is only counted in `same`. Every entry is checked as its own route checks it; what is refused is left out, the rest goes on.
  `sendsTo` are the hosts of the webhooks that the alerts to be added or replaced have. Of two entries with one id the first counts.
- The other tabs are told of an import like of any change: `doc_changed` for each document, `state_changed`, `alerts_changed`.
- Before an import everything there is goes into `data/backups/<time>-<random>.json.gz` (mode 0600; the newest 10, together 512 MB at most).
  It is put back like a sent file, with `kept` in place of `upload`; with `exact` all is as it was.
- Never in a file: the password, sessions, known devices, paper trading, the alert log, a running replay, shared screenshots. The address of a
  webhook may hold a secret of its receiver: it is left out unless asked for (`webhookLeftOut` in the alert or the preset), and an alert that is there keeps its
  own. The files kept on the server have them.
- The file is `{"format":"chartwick-backup","version":1,"madeAt","parts":[…],"webhooks":false,"settings":{…},"watchlists":{"active","lists","flags"},
  "scripts":[…],"activeLayout","docs":[{"kind","id","data"}],"alerts":[…],
  "alertTimes"?}`, written and read one entry at a time (6 MB each at most, settings 1 MB;
  20,000 entries, and in a script or an alert 20,000 objects, lists and commas; a section comes once). Fields it does
  not know are passed over; a file of a newer version is refused.

## WebSocket

`GET /ws`, one socket per tab, JSON text messages. The session is checked at the upgrade and every minute; logging out closes it.

### From the page

| Message | |
|---|---|
| `{"type":"sub_chart","chart":"c1","symbol":"US:AAPL","tf":"5m","session":"eth","adj"?}` | what chart `c1` shows, instead of what it showed. The newest bar, where the server has one from the stream and none later from asking, is sent at once. Its indicators stay and are sent anew for the new series |
| `{"type":"unsub_chart","chart":"c1"}` | the chart is gone, and its indicators with it |
| `{"type":"sub_indicators","chart":"c1","indicators":[…]}` | **all** indicators of the chart, instead of the ones before; `[]` for none. At most 10,000 objects, lists and commas, and 60,000 and 4 MB for all charts of a connection: an `error` says so, and the ones before stay. May come before `sub_chart` |
| `{"type":"sub_quotes","symbols":["US:AAPL"]}` | all symbols the tab wants quotes of, 200 at most; `[]` for none |
| `{"type":"sub_depth","symbol":"BTCUSDT","step":2}` | the order book of one symbol, in rows of `step`, instead of the one before; `"symbol":""` for none |
| `{"type":"sub_tops","symbols":["BTCUSDT"]}` | the symbols the tab wants the best bid and ask of, 12 at most, instead of the ones before; `[]` for none. They share the connection of `sub_depth` |
| `{"type":"ping"}` | answered by `{"type":"pong"}` |

`chart` is an id of the page's choice: up to 64 of the characters of a document id; left out means `""`.
An indicator: `{"key":"k1","id":"lib:ema","inputs":{…},"limit":2000,"from":0,"theme":"dark","rev":123}`, or `source` instead of
`id`, and `sources`, `calcTf`, `waitClose`, `visibleFrom`, `visibleTo` as in a run. `key` is the page's name for it on that chart. Use the same `limit` as in the run request, and as `rev` the one of the result
the page has: then only changes follow. Without `rev`, or with one that is no longer current, a whole result comes at once.

### From the server

| Message | |
|---|---|
| `{"type":"bar","symbol","tf","session","adj"?,"t","o","h","l","c","v","b"?,"closed":false}` | the newest bar of a series, once for all charts that show it. The same `t` replaces, a later one is a new bar |
| `{"type":"indicator_update","chart","key","symbol","tf","session","rev","delta","t","plots",…}` | below |
| `{"type":"indicator_error","chart","key","kind","error","line"?,…}` | the script failed, as in a run. Sent once until it runs again |
| `{"type":"quotes","quotes":[{"symbol","last","open","chg":0.0123,"vol"?,"ext"?}]}` | changed quotes, twice a second at most; `vol` is the volume of a stock's session, of a coin's last 24 hours, where the source tells it; `ext` (US stocks, only before and after the regular hours) is `{"session":"pre"\|"post","price","chg","at","until"}`: `chg` from the regular close as a fraction, `at` when it was traded, `until` when it stops being true (Unix seconds); `open` is the previous close or the day's open, by the source; `chg` a fraction |
| `{"type":"depth","symbol","exchange"?,"step","bid","ask","bids":[[price,size]],"asks":[…],"low","high"?}` | the book, at most four times a second and only when it changed; 150 rows a side at most, the best first. A bid is in the row at or below its price, an ask in the one at or above. All orders from `low` to `high` are in it (no `high`: no end); of the prices beyond nothing is known. With `"state"` there is no book: `none` (no public one), `wait` (not here yet, or the connection broke), `refused` (the exchange refused and is left alone for 15 minutes), `full` (12 are followed already, or 6 of this exchange) |
| `{"type":"top","symbol","bid","ask"}` | the best bid and ask of a symbol of `sub_tops`, sent when one of them changed; with `"state"` (as in `depth`) there are none |
| `{"type":"state_changed","state":{…},"clientId"}` | someone saved the state |
| `{"type":"doc_changed","kind","id","rev","deleted":false,"clientId"}` | a document changed: fetch it when it is shown |
| `{"type":"alert_fired","event":{…},"alert":{…}}` | an alert fired: the entry of the log, and the alert as it is after it |
| `{"type":"alert_log","event":{…}}` | the webhook of an entry is done |
| `{"type":"alerts_changed"}` | fetch the alerts again: the list, a status or the log changed |
| `{"type":"paper","id","account"?,"events"?:[{"kind","order"?,"fill"?}]}` | a paper account changed, without `account` it is gone. Compare `account.rev`: an older one may come late |
| `{"type":"error","chart"?,"message"}` | a message could not be done; `chart` says for which chart |

Compare `symbol`, `tf` and `session` of `bar` and `indicator_update` with what the chart shows **now**: a late one of the series
before may still arrive. After a `sub_chart` with a wrong symbol or size the chart follows nothing.

`error` messages: `invalid or missing symbol`, `invalid timeframe`, `invalid session`, `this market has no bars of that timeframe`,
`too many charts`, `too many indicators` (the first 25 are kept), `chart feed limit reached`, `invalid chart id`,
`unknown message type`, `invalid step`, `invalid json`, `rate limit exceeded`.

### Applying an `indicator_update`

It has the parts of a [run result](#run-result) that change with bars: `t`, `plots`, `hlines`, `fills`, `shapes`, `lines`, `labels`,
`boxes`, `bgcolors`, `barcolors`, `candles`, `tables`, `linefills`, `polylines`, `tiles`, `strategy`, `logs`, `alertEvents`. Remember its `rev`.

`"delta":false`: it replaces all of those. `"delta":true`: it belongs on the result with the `rev` sent before, from the bar `t[0]` on:

1. Cut the bars from `t[0]` on off the old `t` and append the new. Do the same with every per-bar list: `plots[i].values`, `colors`;
   `fills[i].colors`, `topValues`, `bottomValues`, `topColors`, `bottomColors`; `candles[i].o h l c`, `colors`, `wickColors`, `borderColors`.
   Items keep their order and number.
2. `bgcolors[i].runs`, `barcolors[i].runs`: drop old runs with `t1 >= t[0]`, end an older one that reaches further at the last bar
   kept, append the new ones (joining one of the same colour is optional).
3. `strategy.orders`: drop old ones with `t >= t[0]`, append the new. `config`, `script`, `summary` and `open` are whole.
4. `logs` and `alertEvents`: drop old ones with `t >= t[0]`, append the new.
5. Everything else (`hlines`, `shapes`, `lines`, `labels`, `boxes`, `tables`, `linefills`, `polylines`, `tiles`) is always whole:
   replace it. When the field is missing there are none now, unless `same` names it: `"same":["lines","boxes"]` are as they were.

`apply` in `server/internal/indicators/extras_test.go` does the same in Go.

### Limits

10 sockets per session; 48 charts per tab, a compared symbol counting as one (96 chart ids for a moment, while one grid replaces another); 25 indicators per chart;
64 different series and 300 quote symbols on the whole server; messages up to 320 KB; 80 messages at once, then 20 a second.
Indicators run at most four times a second, less often when they are slow.

Close codes: 1008 `session revoked`, `session expired`, `rate limit exceeded`; 1013 `too many connections`. A tab that cannot take
what is sent to it is closed too. After a reconnect the page subscribes again and loads what it missed with `/api/bars`.

## Fixture server

`make fixture` builds `bin/chartwick-fixture`: this server on made-up markets, for browser tests. It needs no network and shows the
same bars on every run. It is never part of `chartwick` (`make no-fixture` and a test check that).

```
bin/chartwick-fixture -data <empty dir> [-listen 127.0.0.1:0] [-now 1797435000] [-tick 1s] [-web web/dist] [-seed ./seed] [-extras <folder>]
LISTENING http://127.0.0.1:46331
```

- The first line on stdout has the address. The setup code is in `<data>/setup-code`; `POST /api/setup` as usual. Cookies are not `Secure`.
- `-now`: where the market clock begins (default Wednesday 2026-12-16 10:30 New York). `-tick`: real time for one second of it;
  `-tick 100ms` runs ten times as fast, `-tick 0` stands still, and then nothing at all is pushed after the first bar and quotes.
- Without an embedded front end, start it from the repository's root, where it finds the indicators and `./seed`; or build with
  `-tags embedweb`, as `make fixture` does once `server/web-dist` exists.
- `US:TEST US:AAPL US:MSFT US:NVDA TVC:SPX CBOE:VIX CME:NQ BITSTAMP:BTCUSD` are in the search. Any other valid symbol has made-up
  bars too, so the seeded watchlists are alive; `US:NONE` always fails (502).
- 10 years of days, 60 days of minutes, US sessions with pre-market and after-hours (no volume there), weekends and most New York
  holidays, gaps between days. No bars in seconds.
- Steering it, without signing in; in effect when the reply (`{"now"}`) comes, also with `-tick 0`:
  `POST /__fixture/price` `{"symbol":"US:TEST","price":120}` sets a price, which then holds until the next one;
  `POST /__fixture/clock` `{"advance":60}` moves the market clock on by seconds;
  `POST /__fixture/news` `{"about":"AAPL","title","paper"?,"url"?,"zh"?}` publishes a story about a market or a symbol now, `{"code":"AAPL","form":"8-K","items":["5.02"],"title"?}` a filing,
  `{"code":"SPY","split":"4:1"}` a split of a US stock from today on (its price is set apart from that, with `price`);
  `POST /__fixture/feed` `{"symbol":"US:TEST","source":"Sina","delay":15,"missing":"today"}` is what `/api/symbol` then says of its data, and with `"onePrice"`, `"rangesFrom"` and `"smoothed"` of its bars within a day.
- Webhooks go nowhere but to the fixture itself, whatever public `http` address they name: `GET /__fixture/hooks` →
  `{"hooks":[{"url","contentType","body"}]}`. A path ending in `/status/500` is answered with 500.
- Push messages too: the names of all push services lead to the fixture. `GET /__fixture/push` → `{"messages":[{"url","headers","body"}]}`, the body in
  base64 and still encrypted. The same paths give another status than 201.
- What it holds: `GET /__fixture/profile/memory` → `{"heap","objects","sys","released","goroutines"}` after a collection; `profile/heap`,
  `profile/goroutine`, `profile/allocs` for `go tool pprof`. The released program has nothing of the kind.

## Adding a route

One new file `server/internal/server/routes_notes.go`:

```go
func init() { register((*Server).routesNotes) }

func (s *Server) routesNotes() { s.handle("GET /api/notes", s.handleListNotes) }
```

`handle` needs a session, which is checked before the handler runs; `handlePublic` does not, and `routes_test.go` lists what may use
it. Read bodies with `readJSON` (size limit), answer with `writeJSON` and `writeError`, push to all tabs with `Hub.BroadcastJSON`.
Every route is tested for the session and the origin check without further work.
