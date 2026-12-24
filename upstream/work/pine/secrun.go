package pine

import (
	"math"
	"slices"
	"sort"
	"strconv"
	"strings"

	"candle/market"
)

// Runs of requests' expressions, and which of their bars go with which of
// the chart's.
//
// On bars past, a chart's bar has the value of the last longer bar that is
// complete as it closes; with lookahead, of the one it opens in, whose value
// then shows before it is known. The newest bar, until it is complete, has the
// value of the one going on. Of shorter bars, it is that of the last one in the
// chart's bar, or with lookahead of the first.

// secKey is what a call's runs differ by.
type secKey struct {
	sym, tf, currency string
	count             int
	caps              string
}

// secSite holds the runs of a call.
type secSite struct {
	last *secRun
	runs map[secKey]*secRun
}

type secRun struct {
	key        secKey
	sub        *Machine
	feed       *feed // nil when the chart's own bars make it up
	none       bool  // there is nothing to run on, and the call takes that
	generation uint64
	n          int
	lastTime   int64

	// Bars that hold the chart's: of is by the chart's bars the one that
	// holds it, keys when each starts, by the chart's calendar. One the
	// source leaves out is -2 less the one before it.
	byKey  bool
	of     []int
	keys   []int64
	long   []market.Bar
	agg    market.Bar // the chart's bars in the newest one, but the chart's newest
	joined bool       // there are such

	// Else the two are matched by time: when each bar is complete.
	ends []int64
	own  bool // of the chart's own symbol
}

// runOf is the run of q for the bar m is on; nil when there is nothing to
// give: what it needs is on its way, or is not to be had and need not be.
func (m *Machine) runOf(q *request) *secRun {
	if m.secs == nil {
		m.secs = map[int]*secSite{}
	}
	site := m.secs[q.id]
	if site == nil {
		site = &secSite{runs: map[secKey]*secRun{}}
		m.secs[q.id] = site
	}
	r := site.last
	if !q.fixed || r == nil || r.generation != m.generation {
		key := secKey{sym: q.sym(m), tf: shortTF(q.tf(m)), currency: q.currency(m)}
		if n := q.count(m); n >= 1 {
			key.count = int(n)
		}
		if len(q.caps) > 0 {
			var b strings.Builder
			for _, v := range q.caps {
				if v.k == kStr {
					b.WriteString(strconv.Quote(v.s(m)))
				} else {
					b.WriteString(strconv.FormatUint(math.Float64bits(v.f(m)), 36))
				}
				b.WriteByte(' ')
			}
			key.caps = b.String()
		}
		if r = site.runs[key]; r == nil || r.generation != m.generation {
			at := m.at
			m.at = q.at
			if len(site.runs) >= 10*maxRequests {
				m.runErr("%s 在循环里要的数据太多了", q.fn)
			}
			r = m.secRun(q, r, key)
			m.at = at
			if r == nil {
				return nil
			}
			site.runs[key] = r
		}
		site.last = r
	}
	if r.none {
		return nil
	}
	return r
}

// ownSymbol is whether sym is the one m's bars are of.
func (m *Machine) ownSymbol(sym string) bool {
	return sym == "" || sym == m.env.Ticker || sym == m.tickerID() || sym == plainTicker(m.env.Ticker) || m.exchange() != "" && sym == m.ticker()
}

// secRun works q out for key, going on from r, its run before, where that
// is of the bars before the newest.
func (m *Machine) secRun(q *request, r *secRun, key secKey) *secRun {
	spec := parseTicker(key.sym)
	own := m.ownSymbol(spec.Symbol) && spec.session+spec.adjustment+spec.backAdjustment+spec.settlement == ""
	if own {
		spec.Symbol = m.env.Ticker
	}
	tf := key.tf
	if tf == "" {
		tf = m.env.Period
	}
	ms := m.env.IntervalMs
	if tf != m.env.Period {
		if _, _, ok := parseTF(tf); !ok {
			m.runErr("%s：不认识周期 %s", q.fn, tf)
		}
		ms = tfMillis(tf, m.env)
	}
	none := func() *secRun { return &secRun{key: key, none: true, generation: m.generation} }
	if q.inner && ms > m.env.IntervalMs {
		if q.skipTF(m) {
			return none()
		}
		m.runErr("request.security_lower_tf 的周期 %s 要比图表的短", tf)
	}
	fs := m.root().env.feeds
	if own && ms < m.env.IntervalMs && fs == nil && !q.inner { // only the chart's bars to be had
		tf, ms = m.env.Period, m.env.IntervalMs
	}
	var f *feed
	if !own || ms != m.env.IntervalMs {
		if fs == nil && !own || fs == nil && ms < m.env.IntervalMs {
			if q.skipSym(m) {
				return none()
			}
			m.noData(q, spec.Symbol, tf, nil)
		}
		if fs != nil {
			var ok bool
			if f, ok = m.bringBars(fs, spec, tf, ms); !ok {
				return nil
			}
			if f.err != nil && own && ms > m.env.IntervalMs {
				f = nil // made of the chart's bars
			} else if f.err != nil {
				if q.skipSym(m) {
					return none()
				}
				m.noData(q, spec.Symbol, tf, f.err)
			}
		}
	}
	same := r != nil && !r.none && r.generation+1 == m.generation && m.secFrom > 0 && r.n == m.secFrom+1 && m.bars[m.secFrom].T == r.lastTime
	if !same || (r.feed == nil) != (f == nil) || own && r.feed != f {
		if r != nil && r.sub != nil {
			r.sub.nowHas(holding{bytes: -r.sub.iced})
		}
		r, same = nil, false
	}
	if r == nil {
		r = &secRun{key: key, sub: &Machine{s: q.sub, parent: m}}
	}
	env := m.env
	env.feeds, env.Period, env.IntervalMs = fs, tf, ms
	if own {
		if ms != m.env.IntervalMs {
			env.LastClosed = false
		}
	} else {
		env = m.foreignEnv(f, spec, tf, ms)
		r.sub.foreign = true
	}
	r.sub.foreign = r.sub.foreign || m.foreign
	r.own = own
	r.byKey = own && ms >= m.env.IntervalMs || !own && ms > m.env.IntervalMs && ms >= dayMs && env.Loc.String() == m.env.Loc.String() && hoursOf(&env) == hoursOf(&m.env) && keepsUS(&env) == keepsUS(&m.env)
	dirty := 0
	switch {
	case r.byKey && own:
		dirty = m.mergeBars(r, f, tf, same)
	case r.byKey:
		if !same || r.feed != f {
			r.long, r.keys = slices.Clone(f.bars), nil
			for _, b := range f.bars {
				r.keys = append(r.keys, m.periodOf(tf, b.T))
			}
		}
		dirty = m.matchBars(r, f, tf, same)
	default:
		r.long, r.of = f.bars, nil
		if same {
			dirty = len(f.bars) - 1
			if r.feed != f {
				if dirty = 0; f.prev == r.feed {
					dirty = min(f.dirty, len(f.bars)-1)
				}
			}
		}
	}
	r.feed = f
	bars := r.long
	if key.currency != "" && !strings.EqualFold(key.currency, "NONE") {
		var ok bool
		if bars, ok = m.converted(q, fs, bars, m.infoOf(own, f).Currency, key.currency); !ok {
			return nil
		}
	}
	var ends []int64
	if spec.chart != "" {
		if bars, ends = spec.build(bars, env); spec.chart != "ha" {
			r.byKey, dirty = false, 0
		}
		if len(bars) == 0 {
			return none()
		}
	}
	if key.count > 0 && len(bars) > key.count {
		cut := len(bars) - key.count
		bars, dirty = bars[cut:], 0
		if ends != nil {
			ends = ends[cut:]
		}
		if r.byKey { // the call reads by place: leave the places, without their values
			r.sub.skip = cut
		}
	} else {
		r.sub.skip = 0
	}
	if !r.byKey {
		if r.ends = ends; ends == nil {
			r.ends = endsOf(bars, env)
		}
		r.long = bars
	}
	if dirty == 0 {
		r.sub.budget(len(bars))
	}
	sub := q.sub.Run(r.sub, bars, nil, dirty, env)
	r.generation, r.n, r.lastTime = m.generation, len(m.bars), m.bars[len(m.bars)-1].T
	if fs != nil && len(fs.needs) > 0 {
		return nil
	}
	if e, ok := sub.Err.(*RunError); ok {
		cp := *e
		cp.Bar, cp.Msg = m.i, "request.security: "+e.Msg
		if e.Zh != "" {
			cp.Zh = "request.security: " + e.Zh
		}
		if cp.Cause == nil {
			cp.Cause = e
		}
		panic(&cp)
	}
	r.sub = sub
	return r
}

func (m *Machine) infoOf(own bool, f *feed) *SymbolInfo {
	if own {
		return m.info()
	}
	return &f.info
}

// budget counts the buffers of a run on n bars among the elements a script
// may have.
func (m *Machine) budget(n int) {
	for _, slot := range m.s.slots {
		if slot.lookback < 0 {
			m.root().chargeArray(n)
		}
	}
}

// bringBars is the bars of spec at tf; ok is false when they are still to
// be fetched.
func (m *Machine) bringBars(fs *feeds, spec tickerSpec, tf string, ms int64) (f *feed, ok bool) {
	key := barsKey{spec.Symbol, tf, BarOptions{Session: spec.session, Adjustment: spec.adjustment, BackAdjustment: spec.backAdjustment, Settlement: spec.settlement}}
	fs.used[key] = true
	if f = fs.bars[key]; f != nil {
		return f, true
	}
	first, to := m.bars[0].T, m.bars[len(m.bars)-1].T+m.env.IntervalMs
	from := first - warmBars*ms
	if ms < m.env.IntervalMs {
		from = first
	}
	fs.need(key, max(from, 0), to)
	return nil, false
}

// foreignEnv is the chart of another symbol.
func (m *Machine) foreignEnv(f *feed, spec tickerSpec, tf string, ms int64) Env {
	env := m.env
	env.feeds = m.root().env.feeds
	env.Info, env.Loc, env.Ticker, env.Period, env.IntervalMs = &f.info, f.loc, spec.Symbol, tf, ms
	env.LastClosed = false
	if env.Tick = f.info.MinTick; env.Tick <= 0 {
		env.Tick = tickOf(f.bars[len(f.bars)-1].C)
	}
	env.DayOf = readHours(hoursOf(&env), f.loc, keepsUS(&env)).dayStart
	return env
}

// tickOf is a likely tick of something priced at p.
func tickOf(p float64) float64 {
	switch {
	case p > 0 && p < 0.01:
		return 0.00001
	case p > 0 && p < 2:
		return 0.0001
	}
	return 0.01
}

// mergeBars makes up the longer bars of the chart's own symbol: those of f
// that are complete, and, for the others and without f, the chart's bars
// joined. It goes on from what r has when same, and gives the first that
// changed.
func (m *Machine) mergeBars(r *secRun, f *feed, tf string, same bool) (dirty int) {
	bars, from := m.bars, 0
	// Whether the source's bar at is still going on: its days may end before
	// the chart's, or after.
	going := func(at int, k int64) bool {
		if m.periodEnd(tf, k) <= f.asOf {
			return false
		}
		env := m.env
		env.Info, env.Loc, env.Period, env.IntervalMs = &f.info, f.loc, tf, tfMillis(tf, m.env)
		env.DayOf = readHours(hoursOf(&env), f.loc, keepsUS(&env)).dayStart
		return BarEnd(env, f.bars[at].T)+settles > f.asOf
	}
	period := func(t int64) int64 { return t }
	if tf != m.env.Period && tfMillis(tf, m.env) > m.env.IntervalMs {
		period = func(t int64) int64 { return m.periodOf(tf, t) }
	}
	var agg market.Bar
	key, joined := int64(math.MinInt64), false
	if same {
		from = m.secFrom
		if k := r.of[from]; k >= 0 {
			dirty = k
			if joined = r.joined; joined {
				agg, key = r.agg, r.keys[k]
			} else if f == nil || k >= len(f.bars) {
				r.long, r.keys = r.long[:k], r.keys[:k]
			}
		} else {
			dirty = max(-2-k, 0)
		}
	} else {
		r.long, r.keys, r.of = nil, nil, nil
		if f != nil {
			r.long = slices.Clone(f.bars)
			for _, b := range f.bars {
				r.keys = append(r.keys, period(b.T))
			}
		}
	}
	r.of = append(r.of[:from], make([]int, len(bars)-from)...)
	at := -1
	if from > 0 {
		if at = r.of[from-1]; at < 0 {
			at = -2 - at
		}
	}
	r.joined = false
	for i := from; i < len(bars); i++ {
		b := bars[i]
		k := period(b.T)
		newest := i == len(bars)-1
		if joined = joined && k == key; joined {
			if newest {
				r.agg, r.joined = agg, true
			}
			agg = joinBar(agg, b)
		} else {
			agg, joined, key = b, true, k
		}
		for at+1 < len(r.keys) && r.keys[at+1] <= k {
			at++
		}
		switch {
		case at >= 0 && r.keys[at] == k:
			if f == nil || at >= len(f.bars) {
				r.long[at] = agg
			} else if going(at, k) {
				h := f.bars[at]
				h.H, h.L, h.C, h.V, h.Buy = max(h.H, agg.H), min(h.L, agg.L), agg.C, max(h.V, agg.V), max(h.Buy, agg.Buy)
				r.long[at] = h
			}
		case at == len(r.keys)-1:
			r.long, r.keys = append(r.long, agg), append(r.keys, k)
			at++
		default: // the source has none for this time
			r.of[i] = -2 - at
			continue
		}
		r.of[i] = at
	}
	return dirty
}

// matchBars finds which of another symbol's longer bars hold the chart's.
func (m *Machine) matchBars(r *secRun, f *feed, tf string, same bool) (dirty int) {
	from := 0
	if same {
		from = m.secFrom
		dirty = len(r.long) - 1
		if r.feed != f {
			if dirty = 0; f.prev == r.feed {
				dirty = min(f.dirty, len(r.long)-1)
			}
		}
	}
	r.of = append(r.of[:from], make([]int, len(m.bars)-from)...)
	for i := from; i < len(m.bars); i++ {
		k := m.periodOf(tf, m.bars[i].T)
		at := sort.Search(len(r.keys), func(j int) bool { return r.keys[j] > k }) - 1
		if at >= 0 && r.keys[at] == k {
			r.of[i] = at
		} else {
			r.of[i] = -2 - at
		}
	}
	return dirty
}

// bar is which of r's bars goes with bar i of m, -1 for none.
func (r *secRun) bar(m *Machine, i int, lookahead bool) int {
	k := r.place(m, i, lookahead)
	if k >= 0 && r.sub.skip > 0 && r.byKey {
		k = max(k-r.sub.skip, -1)
	}
	return k
}

func (r *secRun) place(m *Machine, i int, lookahead bool) int {
	if r.byKey {
		k := r.of[i]
		if k < 0 {
			return -2 - k
		}
		if !lookahead && !r.going(m, i) && !r.over(m, i) {
			k--
		}
		return k
	}
	switch {
	case lookahead:
		t := m.bars[i].T
		return sort.Search(len(r.long), func(k int) bool { return r.long[k].T > t }) - 1
	case r.going(m, i):
		end := m.barEnd(i)
		return sort.Search(len(r.long), func(k int) bool { return r.long[k].T >= end }) - 1
	}
	return r.until(m, i) - 1
}

// over is whether the longer bar that holds bar i of m is complete with it.
func (r *secRun) over(m *Machine, i int) bool {
	if i+1 < len(m.bars) {
		return r.of[i+1] != r.of[i]
	}
	if r.sub.env.IntervalMs == m.env.IntervalMs {
		return true
	}
	end := m.closeOf(i)
	if ms := r.sub.env.IntervalMs; ms >= dayMs {
		return end >= m.periodClose(r.sub.env.Period, m.bars[i].T)
	}
	return end >= r.sub.barClose(m.periodOf(r.sub.env.Period, m.bars[i].T))
}

// within is which of r's bars, shorter ones, came in the bar m is on: those
// from from up to to, by when they are complete. Another symbol's that were
// made since the bar before closed are among them.
func (r *secRun) within(m *Machine) (from, to int) {
	if r.byKey {
		k := r.of[m.i]
		if k < 0 {
			return 0, 0
		}
		return k, k + 1
	}
	if m.i == 0 {
		t := m.bars[0].T
		from = sort.Search(len(r.long), func(k int) bool { return r.long[k].T >= t })
	} else {
		from = r.until(m, m.i-1)
	}
	if r.going(m, m.i) {
		end := m.barEnd(m.i)
		return from, sort.Search(len(r.long), func(k int) bool { return r.long[k].T >= end })
	}
	return from, max(from, r.until(m, m.i))
}

// until is how many of r's bars are complete as bar i of m closes. What its
// own symbol trades after the close, an auction, is of the day before.
func (r *secRun) until(m *Machine, i int) int {
	end := m.barEnd(i)
	if !r.own {
		end = m.closeOf(i)
		if m.env.IntervalMs >= dayMs && r.sub.env.IntervalMs >= dayMs {
			end += sameClose
		}
	}
	return sort.Search(len(r.ends), func(k int) bool { return r.ends[k] > end })
}

// settles is how long after a close the last prices may come in.
const settles = 60_000

// sameClose is by how much later a day of another symbol may end than the
// chart's to be of the same close: the VIX's does at 16:15.
const sameClose = 15 * 60_000

// going is whether bar i of m is the newest and not complete.
func (r *secRun) going(m *Machine, i int) bool { return i == len(m.bars)-1 && !m.env.LastClosed }

// converted is bars with their prices in the currency to, by the rates of
// the days they open on; ok is false while those are still to be fetched.
func (m *Machine) converted(q *request, fs *feeds, bars []market.Bar, from, to string) (out []market.Bar, ok bool) {
	if from == "" || strings.EqualFold(from, to) {
		return bars, true
	}
	f, ok := m.bringValues(fs, ValueQuery{Kind: "currency_rate", Symbol: strings.ToUpper(from), Field: strings.ToUpper(to)}, bars[0].T)
	if !ok {
		return nil, false
	}
	if f == nil || f.err != nil {
		m.at = q.at
		m.runErr("没有 %s 换 %s 的汇率", from, to)
	}
	out = slices.Clone(bars)
	for i, b := range out {
		rate := f.valueAt(b.T + 1)
		out[i].O, out[i].H, out[i].L, out[i].C = b.O*rate, b.H*rate, b.L*rate, b.C*rate
	}
	return out, true
}

// bringValues is what came of k, nil without a source; ok is false when it is
// still to be fetched.
func (m *Machine) bringValues(fs *feeds, k ValueQuery, from int64) (f *feed, ok bool) {
	if fs == nil {
		return nil, true
	}
	fs.used[k] = true
	if f = fs.values[k]; f != nil {
		return f, true
	}
	fs.need(k, from-400*dayMs, m.bars[len(m.bars)-1].T+m.env.IntervalMs)
	return nil, false
}

// last is the place of the last value from before the time t, -1 for none.
func (f *feed) last(t int64) int {
	return sort.Search(len(f.vals), func(i int) bool { return f.vals[i].T >= t }) - 1
}

func (f *feed) valueAt(t int64) float64 {
	if i := f.last(t); i >= 0 {
		return f.vals[i].V
	}
	return nan
}
