# Pine engine: open gaps

What the indicator library still waits for. The bugs and gaps G-1 … G-4, G-10, G-11 and G-13 … G-15 found while it was written are fixed in the
engine (see `docs/UPSTREAM.md`); the work-arounds in the scripts were left, they give the same numbers. What the engine as a
whole does and does not do is in `docs/PINE-SUPPORT.md`.

All 229 scripts run and are compared with a reference, on made-up data where they ask for other symbols, smaller bars or company figures. A script
whose `//@needs` names something the server cannot serve stays out of the catalog: `engineHas` in
`server/internal/indicators/catalog_library.go` lists what it can (now `security_symbol`, `lower_tf`, `visible_range`, `derivs`, `events`,
`financials`, `coins` and `economy`). `//@bars 1500` in a header has the server work out that many bars even when a chart asks for fewer, for a script whose first
value comes late.

| Id | What is missing, on the server | `//@needs` | Scripts that wait for it |
|---|---|---|---|
| G-17 | `SymbolInfo.Numbers` for the analysts' targets: there is no free source that may be asked | `targets` | price_target |

The other half of G-17, `request.financial`, is done: see below. G-12 (exchange data as symbols) and G-16 (the visible range) are done. The server fetches the former from public endpoints (`server/internal/derivs`),
for crypto pairs only. Limits of the sources: open interest and the long/short ratios reach 30 days back; forced orders have no public history, so
`_LIQ_*` holds what the server has seen since a script first asked for the symbol.

### Settled: the past of an expression behind an operand that is passed over

In version 6 `and` and `or` pass over their right side. What is `(-x)[1]` in `rare and (-x)[1] < 0`: `-x` of the bar before, or of the last bar on which the script came by? The manual can be read
both ways, so this was run in the original, on daily bars of the S&P 500 (JasonleeQAQ, pull request 1, 2026-12-24):

```
//@version=6
indicator("The past behind and")
x = float(bar_index)
rare = bar_index % 5 == 4
plot(rare and (-x)[1] == -(x - 1) ? 1 : 0, "of the bar before", color.green)
plot(rare and (-x)[1] == -(x - 5) ? 1 : 0, "of the last time", color.red)
```

Green was 1 on every fifth bar and red stayed 0: it is of the bar before. So an expression made only of names, constants and operators, in a statement outside of functions, structures and loops, is
worked out on every bar at the beginning of its statement (`plain` in `compile.go`). The same is done behind `? :`, which that script does not show by itself. Calls of functions, and all that stands
inside of blocks, go by the bars on which the script came by, as before (`counted.go`).

### Figures of a company's reports

`storeData.statements` (`server/internal/indicators/values.go`) asks `company.Service.Statements` (`server/internal/company/statements.go`), which reads the
SEC's company facts of a US stock once a day and keeps every figure with the day of the first filing that has it. A bar has a figure from the day after that
filing on, and corrections made later are not in it. Periods are `FQ`, `FY` and `TTM`; `FH` is na. The ids are those of `formulas.go`:

`TOTAL_REVENUE` `REVENUE_ONE_YEAR_GROWTH` `COST_OF_GOODS` `GROSS_PROFIT` `OPERATING_EXPENSES` `RESEARCH_AND_DEV` `SELL_GEN_ADMIN_EXP_TOTAL`
`OPER_INCOME` `EBITDA` `INTEREST_EXPENSE_ON_DEBT` `PRETAX_INCOME` `INCOME_TAX` `NET_INCOME` `EARNINGS_PER_SHARE_BASIC` `EARNINGS_PER_SHARE_DILUTED`
`EARNINGS_PER_SHARE_DILUTED_ONE_YEAR_GROWTH` `DILUTED_SHARES_OUTSTANDING` `TOTAL_ASSETS` `TOTAL_CURRENT_ASSETS` `CASH_N_SHORT_TERM_INVEST`
`CASH_N_EQUIVALENTS` `ACCOUNTS_RECEIVABLES_NET` `TOTAL_INVENTORY` `TOTAL_NON_CURRENT_ASSETS` `GOODWILL` `TOTAL_LIABILITIES`
`TOTAL_CURRENT_LIABILITIES` `TOTAL_NON_CURRENT_LIABILITIES` `TOTAL_EQUITY` `TOTAL_DEBT` `NET_DEBT` `BOOK_VALUE_PER_SHARE` `TOTAL_SHARES_OUTSTANDING`
`CASH_F_OPERATING_ACTIVITIES` `CASH_FLOW_DEPRECATION_N_AMORTIZATION` `STOCK_BASED_COMPENSATION` `CASH_F_INVESTING_ACTIVITIES` `CAPITAL_EXPENDITURES`
`CASH_F_FINANCING_ACTIVITIES` `TOTAL_CASH_DIVIDENDS_PAID` `PURCHASE_OF_STOCK` `FREE_CASH_FLOW` `GROSS_MARGIN` `OPERATING_MARGIN` `EBITDA_MARGIN`
`NET_MARGIN` `FREE_CASH_FLOW_MARGIN` `RETURN_ON_EQUITY` `RETURN_ON_ASSETS` `CURRENT_RATIO` `QUICK_RATIO` `DEBT_TO_EQUITY` `DEBT_TO_ASSET`
`DEBT_TO_EBITDA` `INTERST_COVER` `RETURN_ON_INVESTED_CAPITAL` `DIVIDEND_PAYOUT_RATIO` `NET_INCOME_ONE_YEAR_GROWTH` `EBITDA_ONE_YEAR_GROWTH`
`FREE_CASH_FLOW_ONE_YEAR_GROWTH`.
Any other is na. `STOCK_BASED_COMPENSATION` is a name of ours. Returns are the net income of twelve months over the mean of what earned it at their begin
and end: equity, assets, or debt and equity for the invested capital. Margins, returns and growth are in percent; investments, dividends and shares bought back
are negative. `EBITDA` is operating income and depreciation; returns, and debt to EBITDA, take twelve months also in a quarter.

- A bar of a day, a week or a month has what was known by the midnight after its last trading day (`lastDayEnd` in `pine/values.go`): a day's bar opens with
  the session, so that the next bar's open is too late a limit. The same holds for dividends, splits and earnings.
- `ticker.modify(…, adjustment = adjustment.splits)` in `request.security` gives closes with the dividends left in, as the price was paid.
- A fourth quarter is the year less nine months, of earnings a share the year less three quarters.
- Earnings a share and numbers of shares are in the shares of today. Without a source of the splits a script that asks for them gets an error.
- Companies choose their tags: a bank has no gross profit, Alphabet's depreciation begins in 2023, Nvidia's investments have none from 2013 to 2021.
- Figures are in the currency of the reports; with another `currency` they are na.

### Symbols of the exchange data

`storeData.Bars` (`server/internal/indicators/requests.go`) is asked for them as for any other symbol. The suffix is added to
`syminfo.tickerid`; each is a series of bars of the chart's timeframe.

| Suffix | Values |
|---|---|
| `_OI` | open interest, open/high/low/close, in contracts or coins |
| `_FUNDING` | funding rate as a fraction (0.0001 = 0.01 %) |
| `_LIQ_LONG`, `_LIQ_SHORT` | value of forced orders in the quote currency |
| `_LSR_ACCOUNTS`, `_LSR_TOP_ACCOUNTS`, `_LSR_TOP_POSITIONS`, `_LSR_TAKER` | long share / short share |
| `_MARK`, `_INDEX` | mark and index price |

`cot` asks for `COT:<contract code>_<NONCOMMERCIAL, COMMERCIAL or NONREPORTABLE>_NET`: net contracts, stepped weekly.
