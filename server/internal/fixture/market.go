package fixture

import (
	"hash/fnv"
	"math"
	"math/rand/v2"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"candle/market"

	"chartwick/internal/provider"
)

type calendar int

const (
	calStock  calendar = iota // New York 9:30 to 16:00 (13:00 on a short day), with 4:00 to 20:00 (17:00) around it
	calFuture                 // 18:00 the evening before to 17:00
	calCrypto                 // every day, all day, UTC
	calIndex                  // from its market's open for a day of len
)

// A spec is a market the fixture makes up.
type spec struct {
	symbol, code, name, kind string
	price, vol               float64 // where it hovers, a day's standard deviation
	tick, volume             float64
	cal                      calendar
	len                      time.Duration // calIndex
}

var known = []spec{
	{symbol: "US:TEST", name: "Test Corporation", kind: "stock", price: 100, vol: 0.02, tick: 0.01, volume: 5e6},
	{symbol: "US:AAPL", name: "Apple Inc.", kind: "stock", price: 260, vol: 0.016, tick: 0.01, volume: 5e7},
	{symbol: "US:MSFT", name: "Microsoft Corporation", kind: "stock", price: 480, vol: 0.015, tick: 0.01, volume: 2.2e7},
	{symbol: "US:NVDA", name: "NVIDIA Corporation", kind: "stock", price: 180, vol: 0.028, tick: 0.01, volume: 1.8e8},
	{symbol: "TVC:SPX", name: "S&P 500 Index", kind: "index", price: 6800, vol: 0.01, tick: 0.01, volume: 4e9, cal: calIndex, len: 390 * time.Minute},
	{symbol: "CBOE:VIX", name: "Cboe Volatility Index", kind: "index", price: 17, vol: 0.07, tick: 0.01, cal: calIndex, len: 795 * time.Minute},
	{symbol: "CME:NQ", name: "E-mini Nasdaq-100 Futures", kind: "future", price: 25000, vol: 0.013, tick: 0.25, volume: 6e5, cal: calFuture},
	{symbol: "CME:NQ2!", name: "E-mini Nasdaq-100 Futures", kind: "future", price: 25250, vol: 0.013, tick: 0.25, cal: calFuture},
	{symbol: "BITSTAMP:BTCUSD", name: "Bitcoin / US Dollar", kind: "crypto", price: 90000, vol: 0.025, tick: 1, volume: 2500, cal: calCrypto},
}

// specOf is the spec of any symbol OpenBar has, made up from its name where
// it is not one of known: the seeded watchlist has many more. US:NONE is a
// symbol whose source always fails.
func specOf(sym string) (spec, bool) {
	if i := slices.IndexFunc(known, func(s spec) bool { return s.symbol == sym }); i >= 0 {
		s := known[i]
		_, s.code, _ = strings.Cut(sym, ":")
		return s, true
	}
	info, err := provider.StaticInfo(sym)
	if err != nil || sym == "US:NONE" {
		return spec{}, false
	}
	r := rand.New(rand.NewPCG(seedOf(sym), 1))
	s := spec{symbol: sym, code: info.Code, name: info.Name, kind: info.Kind, tick: 0.01, vol: 0.01 + 0.02*r.Float64(),
		price: math.Round(math.Exp(3+3*r.Float64())*100) / 100, volume: math.Exp(13 + 4*r.Float64())}
	if s.name == "" {
		s.name = s.code
	}
	if info.Tick != nil {
		s.tick = *info.Tick
	}
	s.price = max(s.price, s.tick*2000)
	switch {
	case info.Kind == "crypto":
		s.cal = calCrypto
	case info.Kind == "future" && strings.HasPrefix(sym, "CME:"):
		s.cal = calFuture
	case info.Kind == "fx":
		s.cal, s.len, s.price, s.vol, s.volume = calIndex, 24*time.Hour, 1.1, 0.005, 0
	case !market.IsUSStock(sym):
		s.cal, s.len = calIndex, 390*time.Minute
	}
	return s, true
}

func seedOf(sym string) uint64 {
	h := fnv.New64a()
	_, _ = h.Write([]byte(sym))
	return h.Sum64()
}

// A day is a trading day of a series.
type day struct {
	n                    int   // days since 1970 by its date
	label                int64 // its bar's time, Unix ms
	prev, open, close    float64
	regular              [2]int64 // from, to
	pre, post            [2]int64
	high, low, dayVolume float64 // where the minutes are no longer kept
}

// series is a market's walk. A day is the same whatever now is.
type series struct {
	spec
	seed uint64
	loc  *time.Location
	days []day

	used   atomic.Int64 // Provider.uses at the last use
	byHand atomic.Bool

	mu      sync.Mutex
	minutes map[int][]provider.Bar // by day.n, whole days

	pushMu sync.Mutex
	pushes []push // see push.go; never changed in place
}

var walkBegins = time.Date(2012, 1, 2, 0, 0, 0, 0, time.UTC)

func newSeries(s spec, until time.Time) *series {
	loc, err := time.LoadLocation(provider.ZoneOf(s.symbol))
	if err != nil {
		loc = time.UTC
	}
	w := &series{spec: s, seed: seedOf(s.symbol), loc: loc, minutes: map[int][]provider.Bar{}}
	start := provider.DayStart(s.symbol, "1m")
	at := func(d time.Time, h, m int) int64 {
		return time.Date(d.Year(), d.Month(), d.Day(), h, m, 0, 0, loc).UnixMilli()
	}
	last := s.price
	days := int(until.Sub(walkBegins)/(24*time.Hour)) + 1
	if s.cal != calCrypto {
		days = days*5/7 + 1
	}
	w.days = make([]day, 0, days)
	for d := walkBegins; !d.After(until); d = d.AddDate(0, 0, 1) {
		if s.cal != calCrypto && closedOn(d) {
			continue
		}
		n := int(d.Unix() / 86_400)
		r := rand.New(rand.NewPCG(w.seed, uint64(n)))
		// The walk is drawn back to where it hovers.
		change := s.vol*r.NormFloat64() + 0.004*math.Log(s.price/last)
		gap := 0.0
		if s.cal != calCrypto {
			gap = 0.35 * s.vol * r.NormFloat64()
		}
		v := day{n: n, prev: last, open: w.round(last * math.Exp(gap)), close: w.round(last * math.Exp(gap+change))}
		switch s.cal {
		case calStock:
			v.regular = [2]int64{at(d, 9, 30), at(d, 16, 0)}
			v.pre = [2]int64{at(d, 4, 0), v.regular[0]}
			v.post = [2]int64{v.regular[1], at(d, 20, 0)}
			v.label = v.regular[0]
		case calFuture:
			v.regular = [2]int64{at(d.AddDate(0, 0, -1), 18, 0), at(d, 17, 0)}
			v.label = at(d, 0, 0)
		case calCrypto:
			v.regular = [2]int64{at(d, 0, 0), at(d.AddDate(0, 0, 1), 0, 0)}
			v.label = v.regular[0]
		case calIndex:
			v.regular[0] = at(d, 9, 30)
			if start != nil {
				v.regular[0] = start(at(d, 12, 0))
			}
			v.regular[1] = v.regular[0] + s.len.Milliseconds()
			v.label = v.regular[0]
		}
		if usual := at(d, 16, 0); market.IsUSStock(s.symbol) || market.IsUSIndex(s.symbol) || s.symbol == "CBOE:VIX" {
			_, closes, ok := market.USSessionOf(at(d, 12, 0))
			if !ok { // a holiday closedOn does not have: the walk goes on, so the other days are as they were
				last = v.close
				continue
			}
			if closes < usual { // a short day
				v.regular[1] -= usual - closes
				if v.post[1] > 0 {
					v.post = [2]int64{v.regular[1], v.post[1] - (usual - closes)}
				}
			}
		}
		span := s.vol * (0.3 + 0.7*r.Float64())
		v.high = w.round(max(v.open, v.close) * (1 + span*r.Float64()))
		v.low = w.round(min(v.open, v.close) * (1 - span*r.Float64()))
		v.dayVolume = math.Round(s.volume * math.Exp(0.3*r.NormFloat64()))
		w.days = append(w.days, v)
		last = v.close
	}
	return w
}

func (w *series) round(p float64) float64 {
	p = math.Round(p/w.tick) * w.tick
	return max(math.Round(p*1e8)/1e8, w.tick)
}

// closedOn is weekends and the New York holidays that need no table.
func closedOn(d time.Time) bool {
	wd, m, n := d.Weekday(), d.Month(), d.Day()
	switch {
	case wd == time.Saturday || wd == time.Sunday:
		return true
	case m == time.January && n == 1, m == time.July && n == 4, m == time.December && n == 25:
		return true
	case m == time.November && wd == time.Thursday && n >= 22 && n <= 28:
		return true
	case m == time.September && wd == time.Monday && n <= 7, m == time.May && wd == time.Monday && n >= 25:
		return true
	}
	return false
}

// dayMinutes are all of a day's minutes as they end up, those before and
// after the regular hours too.
func (w *series) dayMinutes(d day) []provider.Bar {
	w.mu.Lock()
	defer w.mu.Unlock()
	if got, ok := w.minutes[d.n]; ok {
		return got
	}
	var out []provider.Bar
	r := rand.New(rand.NewPCG(w.seed^0x9e3779b97f4a7c15, uint64(d.n)))
	after := w.round(d.close * math.Exp(0.2*w.vol*r.NormFloat64()))
	for _, part := range []struct {
		at       [2]int64
		from, to float64
		wild     float64
		volume   float64
	}{
		{d.pre, d.prev, d.open, 0.3, 0},
		{d.regular, d.open, d.close, 1, d.dayVolume},
		{d.post, d.close, after, 0.2, 0},
	} {
		n := int((part.at[1] - part.at[0]) / 60_000)
		if n <= 0 {
			continue
		}
		// A walk from one price to the other.
		walk := make([]float64, n+1)
		for i := 1; i <= n; i++ {
			walk[i] = walk[i-1] + r.NormFloat64()
		}
		scale := part.wild * w.vol * 0.8 / math.Sqrt(float64(n))
		price := func(i int) float64 {
			f := float64(i) / float64(n)
			return w.round((part.from + (part.to-part.from)*f) * (1 + scale*(walk[i]-f*walk[n])))
		}
		for i := range n {
			f := float64(i) / float64(n)
			b := provider.Bar{T: part.at[0] + int64(i)*60_000, O: price(i), C: price(i + 1)}
			// Busy at both ends of the day.
			b.V = math.Round(part.volume / float64(n) * (0.4 + 7.2*(f-0.5)*(f-0.5)) * (0.5 + r.Float64()))
			out = append(out, w.within(b, 60))
		}
	}
	w.minutes[d.n] = out
	return out
}

// within is minute b as it stands after some of its seconds, by its open and
// its last close.
func (w *series) within(b provider.Bar, seconds int) provider.Bar {
	x := uint64(b.T) ^ w.seed | 1
	next := func() float64 { // xorshift, -1 to 1
		x ^= x << 13
		x ^= x >> 7
		x ^= x << 17
		return float64(x>>11)/(1<<52) - 1
	}
	o, c := b.O, b.C
	swing := w.vol / 40 * o
	b.H, b.L, b.C = o, o, o
	for s := 1; s <= seconds; s++ {
		f := float64(s) / 60
		p := c
		if s < 60 {
			p = w.round(o + (c-o)*f + swing*next()*4*f*(1-f))
		}
		b.H, b.L, b.C = max(b.H, p), min(b.L, p), p
	}
	b.V = math.Round(b.V * float64(seconds) / 60)
	return b
}
