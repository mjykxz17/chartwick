package indicators

import (
	"context"
	"errors"
	"slices"
	"sort"
	"strings"
	"time"

	"candle/market"
	"candle/pine"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

// requestTimeout is how long a script may take that asks for more than the
// chart's bars, fetching them included.
const requestTimeout = 20 * time.Second

// storeData is where the request.* functions of a script get their bars: the
// bar store, which keeps them, so that only the first run waits for them.
type storeData struct {
	e     *Engine
	chart provider.Series
	// In replay nothing is known that comes after the chart's last bar ends.
	replay bool
	end    int64
	// lower is set for the library's estimates from smaller bars: they take the
	// source's shortest where it has none as short as they want.
	lower *lowerSeen
}

// Bars gives at most bars.MaxLimit bars, the newest.
func (d storeData) Bars(ctx context.Context, symbol, interval string, from, to int64, opt pine.BarOptions) ([]market.Bar, pine.SymbolInfo, error) {
	if d.e.derivs != nil && d.e.derivs.Has(symbol) {
		return d.derivBars(ctx, symbol, interval, from, to, opt)
	}
	series, err := d.adjusted(symbol, interval, opt.Session, opt.Adjustment)
	if err != nil {
		return nil, pine.SymbolInfo{}, err
	}
	size := max(provider.IntervalMs(series.Interval), 1000)
	if size >= dayMs && symbol == d.chart.Symbol && d.chart.Session == provider.SessionRTH && series.Session != provider.SessionRTH {
		// The source's days are of the whole session, which ends after the
		// chart's: they are made of its own bars.
		return nil, pine.SymbolInfo{}, pine.ErrNoSymbol
	}
	limit := int(float64(to-from)/float64(size)*provider.Density(series.Symbol, series.Interval)*1.1) + 50
	res, err := d.e.bars.Fetch(ctx, bars.Query{Symbol: series.Symbol, Interval: series.Interval, To: to - 1, Limit: min(limit, opt.Limit, bars.MaxLimit)})
	if err != nil {
		if tf := d.finest(err); d.lower != nil && tf != "" && tf != interval {
			return d.Bars(ctx, symbol, tf, from, to, opt)
		}
		return nil, pine.SymbolInfo{}, err
	}
	end := d.end
	if size >= dayMs { // a day that ends a quarter of an hour after the chart's is of the same close
		end += 15 * 60_000
	}
	over := closing(series.Symbol, series.Interval)
	list := slices.DeleteFunc(res.Bars, func(b provider.Bar) bool {
		return d.replay && over(b.T) > end // one going on then holds what came later
	})
	first := sort.Search(len(list), func(i int) bool { return list[i].T >= from })
	if first > 0 && symbol != d.chart.Symbol { // its price as the chart begins, where it rests then
		first--
	}
	list = list[first:]
	if series.Symbol == d.chart.Symbol && size < provider.IntervalMs(d.chart.Interval) {
		d.lower.note(series.Interval, list)
	}
	return list, *d.e.infoOf(series.Symbol, series.Interval), nil
}

// derivBars are the bars of data of an exchange, by the timeframe a chart has.
func (d storeData) derivBars(ctx context.Context, symbol, interval string, from, to int64, opt pine.BarOptions) ([]market.Bar, pine.SymbolInfo, error) {
	_, key, ok := provider.ParseTF(requestTF(interval))
	size := provider.IntervalMs(key)
	if !ok || size <= 0 {
		return nil, pine.SymbolInfo{}, pine.ErrNoSymbol
	}
	from = max(from, to-size*int64(min(max(opt.Limit, 1), bars.MaxLimit)))
	list, err := d.e.derivs.Bars(ctx, symbol, size, from, to)
	list = slices.DeleteFunc(slices.Clone(list), func(b provider.Bar) bool { return b.T < from || b.T >= to || d.replay && b.T+size > d.end })
	return list, pine.SymbolInfo{Description: symbol, Type: "crypto", Timezone: "Etc/UTC"}, err
}

// requestTF is a timeframe of a script as the API writes it: "60" as "60m".
func requestTF(tf string) string {
	if last := tf[max(len(tf)-1, 0):]; last >= "0" && last <= "9" {
		return tf + "m"
	} else if last == "S" {
		return strings.TrimSuffix(tf, "S") + "s"
	}
	return tf
}

// adjusted is series with the older bars as a script asks for them: with
// "splits" the dividends stay in the prices, whatever the chart shows.
func (d storeData) adjusted(symbol, interval, session, adjustment string) (provider.Series, error) {
	switch adjustment {
	case "splits":
		d.chart.Adj = provider.AdjSplits
	case "dividends":
		d.chart.Adj = ""
	}
	return d.series(symbol, interval, session)
}

func (d storeData) series(symbol, interval, session string) (provider.Series, error) {
	switch session {
	case "regular":
		session = provider.SessionRTH
	case "extended":
		session = provider.SessionETH
	default:
		if session = ""; symbol == d.chart.Symbol {
			session = d.chart.Session
		}
	}
	tf := requestTF(interval)
	s, err := provider.ResolveAdjusted(d.e.mapper, symbol, tf, session, d.chart.Adj)
	if errors.Is(err, provider.ErrSession) {
		s, err = provider.ResolveAdjusted(d.e.mapper, symbol, tf, "", d.chart.Adj)
	}
	if errors.Is(err, provider.ErrSymbol) {
		err = pine.ErrNoSymbol
	}
	return s, err
}

var scriptKinds = map[string]string{"future": "futures", "fx": "forex"}

// About is what syminfo.* tells of a stock.
type About struct {
	Name, Sector, Industry string
	Shares                 float64
}

// infoOf is symbolInfo and what the table of stocks knows.
func (e *Engine) infoOf(symbol, interval string) *pine.SymbolInfo {
	info := symbolInfo(symbol, interval)
	if e.about == nil {
		return info
	}
	a := e.about(provider.BaseSymbol(symbol))
	if a.Name != "" {
		info.Description = a.Name
	}
	info.Sector, info.Industry = a.Sector, a.Industry
	if a.Shares > 0 {
		info.Numbers = map[string]float64{"shares_outstanding_total": a.Shares}
	}
	return info
}

// setHours tells when symbol's bars are made: a spread's as its base's are.
func setHours(out *pine.SymbolInfo, symbol, interval string, in provider.Info) {
	base := provider.BaseSymbol(symbol)
	if base != symbol {
		var err error
		if in, err = provider.StaticInfo(base); err != nil {
			return
		}
	}
	_, session := provider.SplitInterval(interval)
	if session == "" {
		session = provider.DefaultSession(symbol)
	}
	var hours []string
	for _, h := range in.Hours.Regular {
		hours = append(hours, strings.ReplaceAll(h[0]+"-"+h[1], ":", ""))
	}
	regular := strings.Join(hours, ",")
	if out.Weekdays = market.IsListed(base); out.Weekdays {
		out.Trades = "0000-2400" // the most there is, but for the weekend
	}
	if market.IsUSStock(base) || market.IsUSIndex(base) || strings.HasPrefix(base, "CBOE:") {
		out.Calendar = pine.CalendarUS
	}
	switch {
	case market.IsCnFuture(base): // from the night before; some end at 15:00
		out.Trades = "2100-1515"
	case in.Kind == "future": // told in New York's time, an hour later
		out.Timezone, out.Trades = locChicago.String(), "1700-1600"
		if session == provider.SessionRTH {
			out.Trades = "0830-1515"
		}
	case strings.HasPrefix(base, "CBOE:"): // its bars begin long before the market opens
		out.Trades = regular
	case (in.Kind == "stock" || in.Kind == "index") && regular != "":
		out.Hours, out.Trades = regular, ""
		if session == provider.SessionETH && market.IsUSStock(base) {
			out.Session, out.Trades = "extended", "0400-2000"
		}
	}
}

// symbolInfo is what a script reads of a symbol in syminfo.*; interval, a
// provider.Series', says which session its bars are of.
func symbolInfo(symbol, interval string) *pine.SymbolInfo {
	in, err := provider.StaticInfo(symbol)
	if err != nil {
		return &pine.SymbolInfo{Timezone: provider.ZoneOf(symbol)}
	}
	out := &pine.SymbolInfo{Description: in.Name, Type: in.Kind, Currency: in.Currency, Timezone: in.Timezone, VolumeType: "base"}
	if kind, ok := scriptKinds[in.Kind]; ok {
		out.Type = kind
	}
	if in.Kind == "crypto" || in.Kind == "fx" {
		out.BaseCurrency = strings.TrimSuffix(in.Code, in.Currency)
	}
	if in.Tick != nil {
		out.MinTick = *in.Tick
	}
	setHours(out, symbol, interval, in)
	return out
}
