package pine

import (
	"maps"
	"math"
	"strings"
	"time"
)

// SymbolInfo is what a script can ask about the symbol of the chart, or of
// a request: syminfo.*. What the host leaves out reads as na.
type SymbolInfo struct {
	Ticker         string // "AAPL"; Env.Ticker's when empty
	Prefix         string // the exchange, "NASDAQ"
	Root           string // of a future's contract, "ES"
	Description    string
	Type           string // "stock", "fund", "index", "crypto", "forex", "futures", …
	Currency       string // what its prices are in
	BaseCurrency   string // what a pair's volume is in
	Timezone       string // "America/New_York"; Env.Loc's when empty
	Session        string // "regular", as when empty, or "extended"
	Country        string // "US"
	Industry       string
	Sector         string
	VolumeType     string // "base", "quote" or "tick"
	ISIN           string
	Contract       string // the contract a continuous future stands for
	Hours          string // the exchange's hours in its own time, "0930-1600", for session.*; empty for round the clock
	Trades         string // the hours its bars cover, where those are others: "1700-1600" from the evening before
	Calendar       string // whose holidays and short days it keeps: CalendarUS, or empty where they are not known
	Weekdays       bool   // it rests at the weekend: 3 days are three from Monday to Friday
	MinTick        float64
	PointValue     float64 // 1 when 0
	MinContract    float64 // the least quantity traded, 1 when 0
	ExpirationDate int64   // of a future, in milliseconds, 0 for none
	// Numbers are the others by name: employees, shareholders,
	// shares_outstanding_float, shares_outstanding_total,
	// recommendations_buy, target_price_average, …
	Numbers map[string]float64
}

// CalendarUS is the calendar of the New York stock exchanges. What ends at
// 16:00 there on other days ends at 13:00 on a short one, and what ends later
// as much sooner: the after-hours at 17:00, the VIX at 13:15.
const CalendarUS = "US"

// equal is written out because it is asked at every tick: reflection took a
// tenth of one. TestSymbolInfoEqual finds a field that is left out.
func (a *SymbolInfo) equal(b *SymbolInfo) bool {
	return a.Ticker == b.Ticker && a.Prefix == b.Prefix && a.Root == b.Root && a.Description == b.Description &&
		a.Type == b.Type && a.Currency == b.Currency && a.BaseCurrency == b.BaseCurrency && a.Timezone == b.Timezone &&
		a.Session == b.Session && a.Country == b.Country && a.Industry == b.Industry && a.Sector == b.Sector &&
		a.VolumeType == b.VolumeType && a.ISIN == b.ISIN && a.Contract == b.Contract && a.Hours == b.Hours &&
		a.Trades == b.Trades && a.Calendar == b.Calendar && a.Weekdays == b.Weekdays &&
		a.MinTick == b.MinTick && a.PointValue == b.PointValue && a.MinContract == b.MinContract &&
		a.ExpirationDate == b.ExpirationDate && maps.Equal(a.Numbers, b.Numbers)
}

var noInfo SymbolInfo

func (m *Machine) info() *SymbolInfo {
	if m.env.Info != nil {
		return m.env.Info
	}
	return &noInfo
}

func orElse(s, def string) string {
	if s == "" {
		return def
	}
	return s
}

// splitTicker is the exchange and the symbol of NASDAQ:AAPL, the exchange
// "" when it has none.
func splitTicker(id string) (prefix, ticker string) {
	if i := strings.LastIndexByte(id, ':'); i >= 0 {
		return id[:i], id[i+1:]
	}
	return "", id
}

func (m *Machine) ticker() string {
	_, t := splitTicker(plainTicker(m.env.Ticker))
	return orElse(m.info().Ticker, t)
}

func (m *Machine) exchange() string {
	p, _ := splitTicker(plainTicker(m.env.Ticker))
	return orElse(m.info().Prefix, p)
}

// tickerID is what a script gives a request for the chart's symbol.
func (m *Machine) tickerID() string {
	if p := m.info().Prefix; p != "" {
		return p + ":" + m.ticker()
	}
	return m.env.Ticker
}

func (m *Machine) pointValue() float64 {
	if v := m.info().PointValue; v > 0 {
		return v
	}
	return 1
}

func (m *Machine) minContract() float64 {
	if v := m.info().MinContract; v > 0 {
		return v
	}
	return 1
}

func init() {
	for name, f := range map[string]func(m *Machine) string{
		"ticker":           (*Machine).ticker,
		"tickerid":         (*Machine).tickerID,
		"main_tickerid":    func(m *Machine) string { return m.root().tickerID() },
		"prefix":           (*Machine).exchange,
		"root":             func(m *Machine) string { return orElse(m.info().Root, m.ticker()) },
		"description":      func(m *Machine) string { return orElse(m.info().Description, m.ticker()) },
		"timezone":         func(m *Machine) string { return orElse(m.info().Timezone, m.env.Loc.String()) },
		"session":          func(m *Machine) string { return orElse(m.info().Session, "regular") },
		"type":             func(m *Machine) string { return m.info().Type },
		"currency":         func(m *Machine) string { return m.info().Currency },
		"basecurrency":     func(m *Machine) string { return m.info().BaseCurrency },
		"country":          func(m *Machine) string { return m.info().Country },
		"industry":         func(m *Machine) string { return m.info().Industry },
		"sector":           func(m *Machine) string { return m.info().Sector },
		"volumetype":       func(m *Machine) string { return m.info().VolumeType },
		"isin":             func(m *Machine) string { return m.info().ISIN },
		"current_contract": func(m *Machine) string { return m.info().Contract },
	} {
		builtinVars["syminfo."+name] = func(*compiler) cx { return cx{k: kStr, simple: true, s: f} }
	}
	simple := func(name string, f func(m *Machine) float64) {
		builtinVars[name] = func(*compiler) cx {
			v := numX(f)
			v.simple = true
			return v
		}
	}
	simple("syminfo.mintick", (*Machine).tick)
	simple("syminfo.pointvalue", (*Machine).pointValue)
	simple("syminfo.mincontract", (*Machine).minContract)
	simple("syminfo.expiration_date", func(m *Machine) float64 {
		if t := m.info().ExpirationDate; t != 0 {
			return float64(t)
		}
		return nan
	})
	simple("syminfo.minmove", func(m *Machine) float64 { v, _ := priceScale(m.tick()); return v })
	simple("syminfo.pricescale", func(m *Machine) float64 { _, v := priceScale(m.tick()); return v })
	for _, name := range strings.Fields(`employees shareholders shares_outstanding_float shares_outstanding_total
		recommendations_buy recommendations_buy_strong recommendations_date recommendations_hold recommendations_sell recommendations_sell_strong recommendations_total
		target_price_average target_price_date target_price_estimates target_price_high target_price_low target_price_median`) {
		simple("syminfo."+name, func(m *Machine) float64 {
			if v, ok := m.info().Numbers[name]; ok {
				return v
			}
			return nan
		})
	}
	for name, part := range map[string]int{"syminfo.prefix": 0, "syminfo.ticker": 1} { // of the symbol given
		builtinFuncs[name] = textFn([]string{"symbol"}, "string", func(_ *Machine, s []string, _ []float64) (string, float64) {
			p, t := splitTicker(plainTicker(s[0]))
			return []string{p, t}[part], 0
		})
	}

	// The chart: what is seen of it, and its type.
	seen := func(name string, f func(m *Machine) float64) {
		simple(name, f)
		of := builtinVars[name]
		builtinVars[name] = func(c *compiler) cx {
			c.s.VisibleRange = true
			return of(c)
		}
	}
	seen("chart.left_visible_bar_time", func(m *Machine) float64 {
		root := m.root()
		if root.env.VisibleFrom != 0 {
			return float64(root.env.VisibleFrom)
		}
		return float64(root.bars[0].T)
	})
	seen("chart.right_visible_bar_time", func(m *Machine) float64 {
		root := m.root()
		if root.env.VisibleTo != 0 {
			return float64(root.env.VisibleTo)
		}
		return float64(root.bars[root.n-1].T)
	})
	for name, kind := range map[string]string{"heikinashi": "heikinashi", "kagi": "kagi", "linebreak": "linebreak", "pnf": "pointfigure", "range": "range", "renko": "renko", "standard": ""} {
		simple("chart.is_"+name, func(m *Machine) float64 { return boolF(m.root().env.ChartType == kind) })
	}

	// Constants that are text.
	for ns, names := range map[string]string{
		"adjustment":          "none splits dividends",
		"backadjustment":      "inherit on off",
		"settlement_as_close": "inherit on off",
		"session":             "regular extended",
		"scale":               "left right none",
		"splits":              "numerator denominator",
		"dividends":           "gross net",
		"earnings":            "actual estimate standardized",
		"font":                "family_default family_monospace",
	} {
		for _, n := range strings.Fields(names) {
			builtinVars[ns+"."+n] = func(*compiler) cx { return strX(strings.TrimPrefix(n, "family_")) }
		}
	}
	for _, cur := range strings.Fields("AED ARS AUD BDT BHD BRL BTC CAD CHF CLP CNY COP CZK DKK EGP ETH EUR GBP HKD HUF IDR ILS INR ISK JPY KES KRW KWD LKR MAD MXN MYR NGN NOK NZD PEN PHP PKR PLN QAR RON RSD RUB SAR SEK SGD THB TND TRY TWD USD USDT VES VND ZAR") {
		builtinVars["currency."+cur] = func(*compiler) cx { return strX(cur) }
	}
	builtinVars["currency.NONE"] = func(*compiler) cx { return strX("") }
	for k, v := range map[string]string{"input.symbol": "symbol", "input.time": "time", "format.mintick": "mintick"} {
		builtinVars[k] = func(*compiler) cx { return strX(v) }
	}
	for k, v := range map[string]float64{"text.format_none": 0, "text.format_bold": 1, "text.format_italic": 2, "text.wrap_auto": 1, "text.wrap_none": 0,
		"plot.linestyle_solid": LineSolid, "plot.linestyle_dashed": LineDashed, "plot.linestyle_dotted": LineDotted} {
		builtinVars[k] = func(*compiler) cx { return konstX(v) }
	}
	builtinVars["bid"] = func(*compiler) cx { return naX }
	builtinVars["ask"] = func(*compiler) cx { return naX }
}

// priceScale is the tick as minmove / pricescale, pricescale a power of ten.
func priceScale(tick float64) (move, scale float64) {
	scale = 1
	for scale < 1e10 && math.Abs(tick*scale-math.Round(tick*scale)) > 1e-7 {
		scale *= 10
	}
	return math.Round(tick * scale), scale
}

// now is the time a script takes it to be.
func (m *Machine) now() float64 {
	if m.root().env.Now != nil {
		return float64(m.root().env.Now())
	}
	return float64(time.Now().UnixMilli())
}
