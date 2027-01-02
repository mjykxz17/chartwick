package alerts

import (
	"cmp"
	"context"
	"slices"
	"sync"
	"time"

	"candle/market"

	"chartwick/internal/bars"
	"chartwick/internal/outcome"
	"chartwick/internal/provider"
)

// The report says for each alert what prices did after it fired, and whether
// that is more than they usually do (docs/OUTCOMES.md). It takes a few years of
// daily bars of every symbol an alert has fired on, so it is worked out in the
// background when somebody asks for it, and kept until there is something new.

const (
	reportAtOnce  = 4 // symbols whose bars are fetched together
	reportBars    = 30 * time.Second
	reportAgain   = time.Hour       // a day may be over since
	reportMissing = 5 * time.Minute // and sooner where bars were missing
	// reportBefore is how many days before the first moment the rules look at,
	// with some to spare.
	reportBefore = 290
	reportDays   = 20_000
	// oneSplit is how far apart two sources may date one split, in seconds.
	oneSplit = 4 * 24 * 3600
)

// reportSpans are the lengths of time looked at, by their names.
var reportSpans = []struct {
	name string
	outcome.Span
}{
	{"day", outcome.Span{Open: 1, Daily: 1}},
	{"week", outcome.Span{Open: 5, Daily: 7}},
	{"month", outcome.Span{Open: 21, Daily: 30}},
}

// What became of the alert a row is about.
const (
	RowCurrent = "current"
	RowChanged = "changed" // it waits for something else now
	RowDeleted = "deleted"
)

// Outcomes is the report: what prices did after alerts.
type Outcomes struct {
	// Working is whether it is being worked out: the rows are of before then, or
	// none. Done of Of symbols are ready.
	Working bool `json:"working"`
	Done    int  `json:"done"`
	Of      int  `json:"of"`
	// At is the time it is of, 0 while there is none.
	At      int64       `json:"at"`
	Missing []string    `json:"missing"` // symbols without bars just now
	Rows    []ReportRow `json:"rows"`    // the alert that fired last first
}

// ReportRow is one alert, for as long as it waited for the same thing.
type ReportRow struct {
	AlertID string `json:"alertId"`
	Since   int64  `json:"since"` // 0: some time before its last change, not known when
	State   string `json:"state"`
	Name    string `json:"name,omitempty"`
	Type    string `json:"type"`
	TF      string `json:"tf,omitempty"`

	Symbols []string               `json:"symbols"` // it fired on
	Moments int                    `json:"moments"` // that are kept
	First   int64                  `json:"first"`
	Last    int64                  `json:"last"`
	Spans   map[string]ReportCard  `json:"spans"`
	Results map[string][]ReportOne `json:"results,omitempty"` // of OutcomesOf alone, the newest first
}

// ReportCard sums up one length of time, as outcome.Card does.
type ReportCard struct {
	Scored  int             `json:"scored"`
	Pending int             `json:"pending"`
	Overlap int             `json:"overlap"`
	NoDays  int             `json:"noDays"`
	BadMark int             `json:"price"`
	Groups  int             `json:"groups"`
	Verdict outcome.Verdict `json:"verdict"`
	Rank    float64         `json:"rank"`
	Bar     float64         `json:"bar"`

	Up        int     `json:"up"`
	Typical   float64 `json:"typical"`
	UsualUp   float64 `json:"usualUp"`
	UsualSize float64 `json:"usualSize"`
	UsualLow  float64 `json:"usualLow"`
	UsualHigh float64 `json:"usualHigh"`
}

// ReportOne is one moment after one length of time.
type ReportOne struct {
	ID     string         `json:"id"`
	Symbol string         `json:"symbol"`
	At     int64          `json:"at"`
	Price  float64        `json:"price"`
	Status outcome.Status `json:"status"`
	Until  int64          `json:"until,omitempty"`
	Move   *float64       `json:"move,omitempty"`
	Rank   *float64       `json:"rank,omitempty"`
}

// rowKey is what a row is of.
type rowKey struct {
	alert string
	since int64
}

// scores are what was worked out last.
type scores struct {
	rev, cut int // of the moments it is of
	at, next int64
	missing  []string
	rows     []ReportRow // with Results, without what the alert is now
}

// reporter works the report out, once at a time.
type reporter struct {
	mu     sync.Mutex
	closed bool
	last   *scores
	over   chan struct{} // closed when what is going on is; nil for nothing
	done   int
	of     int
}

func (r *reporter) close() {
	r.mu.Lock()
	r.closed = true
	r.mu.Unlock()
}

// Outcomes is the report as it is now. Where it has to be worked out anew it
// waits that long at most for it.
func (m *Manager) Outcomes(ctx context.Context, wait time.Duration) Outcomes {
	out := m.reportNow(ctx, wait)
	for i := range out.Rows {
		out.Rows[i].Results = nil
	}
	return out
}

// OutcomesOf is the row of one alert with each of its moments; ErrNotFound where
// there is none, which may be because the report is not ready.
func (m *Manager) OutcomesOf(ctx context.Context, wait time.Duration, id string, since int64) (Outcomes, error) {
	out := m.reportNow(ctx, wait)
	out.Rows = slices.DeleteFunc(out.Rows, func(r ReportRow) bool { return r.AlertID != id || r.Since != since })
	if len(out.Rows) == 0 && !out.Working {
		return out, ErrNotFound
	}
	return out, nil
}

func (m *Manager) reportNow(ctx context.Context, wait time.Duration) Outcomes {
	timer := time.NewTimer(wait)
	defer timer.Stop()
	for waiting := true; ; {
		out, over := m.reportStep()
		if over == nil || !waiting {
			return out
		}
		select {
		case <-over:
		case <-timer.C:
			waiting = false
		case <-ctx.Done():
			waiting = false
		}
	}
}

// reportStep is what there is, and what to wait for if that is not of now: it
// is being worked out then.
func (m *Manager) reportStep() (Outcomes, <-chan struct{}) {
	now := m.now().Unix()
	m.mu.Lock()
	rev, cut := m.pastRev, m.pastCut
	m.mu.Unlock()
	r := &m.report
	r.mu.Lock()
	last := r.last
	if fresh := last != nil && last.rev == rev && now < last.next && now >= last.at; !fresh && r.over == nil && !r.closed {
		r.over, r.done, r.of = make(chan struct{}), 0, 0
		m.wg.Add(1)
		go m.workOut()
	}
	out := Outcomes{Working: r.over != nil, Done: r.done, Of: r.of, Missing: []string{}, Rows: []ReportRow{}}
	over := r.over
	r.mu.Unlock()
	// What has been deleted is not shown again, also not until the rest is ready.
	if last == nil || last.cut != cut {
		return out, over
	}
	out.At, out.Missing, out.Rows = last.at, slices.Clone(last.missing), slices.Clone(last.rows)
	m.mu.Lock()
	defer m.mu.Unlock()
	for i := range out.Rows {
		row := &out.Rows[i]
		row.State = RowDeleted
		if k := m.index(row.AlertID); k >= 0 {
			a := m.alerts[k]
			if row.State = RowChanged; a.version() == row.Since {
				row.State, row.Name = RowCurrent, a.Name
			}
		}
	}
	return out, over
}

// workOut makes the scores of all moments there are.
func (m *Manager) workOut() {
	defer m.wg.Done()
	r := &m.report
	var made *scores
	defer func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		if made != nil {
			r.last = made
		}
		close(r.over)
		r.over = nil
	}()

	now := m.now().Unix()
	m.mu.Lock()
	moments := slices.Clone(m.past)
	s := &scores{rev: m.pastRev, cut: m.pastCut, at: now, next: now + int64(reportAgain/time.Second), missing: []string{}, rows: []ReportRow{}}
	m.mu.Unlock()

	first := map[string]int64{} // moment of each symbol
	var symbols []string
	for _, x := range moments {
		if _, ok := first[x.Symbol]; !ok {
			first[x.Symbol] = x.At
			symbols = append(symbols, x.Symbol)
		}
	}
	r.mu.Lock()
	r.of = len(symbols)
	r.mu.Unlock()

	series := map[string]outcome.Series{}
	var mu sync.Mutex // series and s.missing
	var wg sync.WaitGroup
	next := make(chan string)
	for range min(reportAtOnce, len(symbols)) {
		wg.Go(func() {
			for symbol := range next {
				x, ok := m.daysOf(symbol, first[symbol], now)
				mu.Lock()
				if series[symbol] = x; !ok {
					s.missing = append(s.missing, symbol)
				}
				mu.Unlock()
				r.mu.Lock()
				r.done++
				r.mu.Unlock()
			}
		})
	}
	for _, symbol := range symbols {
		next <- symbol
	}
	close(next)
	wg.Wait()
	if m.ctx.Err() != nil {
		return
	}
	if slices.Sort(s.missing); len(s.missing) > 0 {
		s.next = now + int64(reportMissing/time.Second)
	}

	of := map[rowKey][]past{}
	for _, x := range moments {
		k := rowKey{x.AlertID, x.Since}
		of[k] = append(of[k], x)
	}
	for k, list := range of {
		s.rows = append(s.rows, rowOf(k, list, series, now))
	}
	slices.SortFunc(s.rows, func(a, b ReportRow) int {
		return cmp.Or(cmp.Compare(b.Last, a.Last), cmp.Compare(a.AlertID, b.AlertID), cmp.Compare(b.Since, a.Since))
	})
	made = s
}

// rowOf scores the moments of one alert, oldest first.
func rowOf(k rowKey, list []past, all map[string]outcome.Series, now int64) ReportRow {
	last := list[len(list)-1]
	row := ReportRow{
		AlertID: k.alert, Since: k.since, Name: last.Name, Type: last.Type, TF: last.TF, Symbols: []string{},
		Moments: len(list), First: list[0].At, Last: last.At, Spans: map[string]ReportCard{}, Results: map[string][]ReportOne{},
	}
	series := map[string]outcome.Series{}
	marks := make([]outcome.Mark, len(list))
	for i, x := range list {
		if _, ok := series[x.Symbol]; !ok {
			series[x.Symbol] = all[x.Symbol]
			row.Symbols = append(row.Symbols, x.Symbol)
		}
		marks[i] = outcome.Mark{ID: x.ID, Symbol: x.Symbol, At: x.At, Price: x.Price}
	}
	slices.Sort(row.Symbols)
	for _, span := range reportSpans {
		c := outcome.Score(series, marks, span.Span, now)
		card := ReportCard{
			Scored: c.Scored, Groups: c.Moments, Verdict: c.Verdict, Rank: c.Rank, Bar: c.Bar,
			Up: c.Up, Typical: c.Typical, UsualUp: c.UsualUp, UsualSize: c.UsualSize, UsualLow: c.UsualLow, UsualHigh: c.UsualHigh,
		}
		results := make([]ReportOne, 0, len(c.Results))
		for _, x := range slices.Backward(c.Results) {
			one := ReportOne{ID: x.ID, Symbol: x.Symbol, At: x.At, Price: x.Price, Status: x.Status}
			switch x.Status {
			case outcome.Scored:
				one.Until, one.Move, one.Rank = x.Until, &x.Move, &x.Rank
			case outcome.Pending:
				card.Pending++
			case outcome.Overlap:
				card.Overlap++
			case outcome.NoDays:
				card.NoDays++
			case outcome.BadMark:
				card.BadMark++
			}
			results = append(results, one)
		}
		row.Spans[span.name], row.Results[span.name] = card, results
	}
	return row
}

// daysOf are the daily bars of symbol from well before first on, adjusted for
// splits alone, and its splits; false where no bars came.
func (m *Manager) daysOf(symbol string, first, now int64) (outcome.Series, bool) {
	ctx, cancel := context.WithTimeout(m.ctx, reportBars)
	defer cancel()
	var out outcome.Series
	s, err := provider.ResolveAdjusted(m.mapper, symbol, "1D", "", provider.AdjSplits)
	if err != nil {
		return out, false
	}
	list, _, err := m.bars.History(ctx, bars.HistoryQuery{Symbol: s.Symbol, Interval: s.Interval, From: (first - 7*86_400) * 1000, Before: reportBefore, Max: reportDays})
	if err != nil || len(list) == 0 {
		return out, false
	}
	hours := sessionOf(s.Symbol)
	for _, b := range list {
		start, end := hours(b.T)
		out.Days = append(out.Days, outcome.Day{Start: start / 1000, End: end / 1000, Open: b.O, High: b.H, Low: b.L, Close: b.C})
	}
	info, _ := provider.StaticInfo(s.Symbol)
	out.Daily = info.Hours.Weekend
	if m.splits != nil && !out.Daily {
		// As known not before today began: the bars are in the shares of today.
		out.Splits = onceEach(m.splits(ctx, symbol, time.Unix(now-now%86_400, 0)), now)
	}
	return out, true
}

// onceEach are the splits of list that have happened, each once: two sources
// tell of them, and may date one differently.
func onceEach(list []Split, now int64) []outcome.Split {
	list = slices.DeleteFunc(slices.Clone(list), func(x Split) bool { return x.At > now || !(x.New > 0) || !(x.Old > 0) })
	slices.SortStableFunc(list, func(a, b Split) int { return cmp.Compare(a.At, b.At) })
	var out []outcome.Split
	for _, x := range list {
		if slices.ContainsFunc(out, func(y outcome.Split) bool { return x.At-y.At <= oneSplit && x.New*y.Old == y.New*x.Old }) {
			continue
		}
		out = append(out, outcome.Split(x))
	}
	return out
}

// sessionOf gives from when until when the day's bar of symbol that is stamped
// t is traded, all in Unix ms. Some sources stamp a day with its opening, some
// with the midnight before, and a future's with either end of the evening
// before; noon after the stamp is on the day for all of them.
func sessionOf(symbol string) func(t int64) (start, end int64) {
	plain := func(t int64) (int64, int64) { return t, max(BarEnd(symbol, "1D", t), t+1) }
	in, ok := market.InstrumentOf(symbol)
	if !ok || in.Spot > 0 || market.IsCnFuture(symbol) {
		return plain
	}
	if in.Future { // 18:00 to 17:00 in New York
		return func(t int64) (int64, int64) {
			start := in.SessionStart(t + dayMs/2)
			return start, start + 23*3_600_000
		}
	}
	if market.CalendarOf(symbol) != "" { // whose short days are known
		return func(t int64) (int64, int64) {
			start := in.SessionStart(t + dayMs/2)
			return start, max(BarEnd(symbol, "1D", start), start+1)
		}
	}
	info, err := provider.StaticInfo(symbol)
	if err != nil || len(info.Hours.Regular) == 0 {
		return plain
	}
	zone, err := time.LoadLocation(info.Timezone)
	closes, err2 := time.Parse("15:04", info.Hours.Regular[len(info.Hours.Regular)-1][1])
	if err != nil || err2 != nil {
		return plain
	}
	return func(t int64) (int64, int64) {
		start := in.SessionStart(t + dayMs/2)
		y, mo, d := time.UnixMilli(start).In(zone).Date()
		end := time.Date(y, mo, d, closes.Hour(), closes.Minute(), 0, 0, zone).UnixMilli()
		if end <= start {
			return plain(t)
		}
		return start, end
	}
}
