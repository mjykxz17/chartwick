package markets

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"sync"
	"testing"
	"time"

	"chartwick/internal/company"
	"chartwick/internal/events"
)

// fakeReports gives every company the same figures, bigger by its place.
type fakeReports struct {
	mu       sync.Mutex
	asked    []string
	err      map[string]error
	currency string
	handed   *events.Handed
	calendar []Dividend
}

func (f *fakeReports) Report(_ context.Context, symbol string) (Report, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.asked = append(f.asked, symbol)
	for _, key := range []string{symbol, ""} {
		if err := f.err[key]; err != nil {
			return Report{}, err
		}
	}
	return Report{Figures: f.figures(1e9), Handed: f.handed}, nil
}

func (f *fakeReports) figures(revenue float64) company.Latest {
	column := func(end string, part float64) company.Column {
		c := company.Column{End: end, Filed: "2026-11-05", Values: map[string]float64{}}
		for _, x := range families {
			c.Values[x.figure] = part
		}
		c.Values["TOTAL_REVENUE"], c.Values["EBITDA"], c.Values["NET_DEBT"] = revenue*part, revenue*part/4, 5e8
		c.Values["UNHEARD_OF"] = 1
		return c
	}
	return company.Latest{Currency: f.currency, Quarterly: true, Periods: map[string]company.Column{
		"FQ": column("2026-09-30", 0.25), "FY": column("2025-12-31", 0.9), "TTM": column("2026-09-30", 1)}}
}

func (f *fakeReports) Dividends(context.Context) []Dividend { return f.calendar }

func newReports() *fakeReports {
	return &fakeReports{err: map[string]error{}, currency: "USD", handed: &events.Handed{Raised: 7, Payments: []events.Payment{
		{Date: "2025-12-12", Amount: 0.4}, {Date: "2026-03-12", Amount: 0.5}, {Date: "2026-06-12", Amount: 0.5}, {Date: "2026-09-11", Amount: 0.5}}}}
}

// openReported is a filled table whose reports are read only by sheetsStep.
func openReported(t testing.TB, f *fakeReports, n int, dir string, c *clock) *Store {
	t.Helper()
	// As if nobody had looked for long: a table that is in use goes on by itself.
	state := filepath.Join(dir, "sheets", daysStateFile)
	if data, err := os.ReadFile(state); err == nil {
		if err := os.WriteFile(state, regexp.MustCompile(`"asked":\d+`).ReplaceAll(data, []byte(`"asked":0`)), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	s, err := Open(Config{Source: &fakeSource{n: n}, Dir: dir, Now: c.now, Pause: -1, Reports: f})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	s.papers.mu.Lock()
	s.papers.running, s.papers.state.Asked = true, c.now().UnixMilli()
	s.papers.mu.Unlock()
	s.lookAndWait()
	return s
}

func (s *Store) reads(t testing.TB, n int) (wait time.Duration) {
	t.Helper()
	for range n {
		s.wg.Wait() // no report is read while a look before has the filings asked for
		var more bool
		if wait, more = s.sheetsStep(); !more {
			t.Fatal("the work has ended")
		}
	}
	return wait
}

func ask(s *Store, cols ...string) Reply {
	return s.Stocks(context.Background(), Query{Cols: cols, Limit: 100})
}

func TestColumnsOfReports(t *testing.T) {
	f, c := newReports(), noon()
	f.calendar = []Dividend{{code(0), "2026-12-11", 0.5}, {code(0), "2027-03-12", 0.55}, {code(0), "2027-01-02", 0}, {code(1), "2026-12-30", 1}}
	s := openReported(t, f, 3, t.TempDir(), c)
	r := ask(s, "ps")
	if r.Fundamentals == nil || r.Fundamentals.Left != 3 || r.Fundamentals.Until == 0 || r.Rows[0].FundWhy != "reading" || len(r.Rows[0].Fund) != 0 {
		t.Fatalf("%+v %+v", r.Fundamentals, r.Rows[0])
	}
	s.reads(t, 2)
	var all []string
	for id := range slots {
		all = append(all, id)
	}
	for id := range valued {
		all = append(all, id)
	}
	r = ask(s, all...)
	if x := *r.Fundamentals; x.Stocks != 2 || x.Left != 1 {
		t.Errorf("%+v", x)
	}
	a := r.Rows[0]
	price, worth := *a.Price, *a.Cap
	for id, want := range map[string]float64{
		"revenue.q": 2.5e8, "revenue.y": 9e8, "revenue.t": 1e9, "netM.q": 0.25, "roe.t": 1, "current.y": 0.9,
		"ps": worth / 1e9, "ev": worth + 5e8, "evEbitda": (worth + 5e8) / 2.5e8, "divYears": 7, "exDays": 11,
		// Those of the 350 days up to the one the calendar has.
		"divShare": 2, "divYield": 200 / price,
	} {
		if got, ok := a.Fund[id]; !ok || math.Abs(got-want) > 1e-4*max(1, want) {
			t.Errorf("%s %v, not %v", id, got, want)
		}
	}
	if a.Ex != "2027-01-02" || a.Ends["q"] != "2026-09-30" || a.Ends["y"] != "2025-12-31" || a.Ends["t"] != "2026-09-30" || a.FundWhy != "" {
		t.Errorf("%+v", a)
	}
	if got := r.Rows[1].Fund["exDays"]; got != 8 {
		t.Errorf("%v days", got)
	}
	low := 0.5
	r = s.Stocks(context.Background(), Query{Where: []Between{{"netM.t", low, math.Inf(1)}}, Sort: "revenue.t", Limit: 10})
	if r.Total != 2 || r.Unknown != 1 || r.Fundamentals == nil {
		t.Errorf("%d found, %d unknown", r.Total, r.Unknown)
	}
	if r = ask(s); r.Fundamentals != nil || r.Rows[0].Fund != nil || r.Rows[0].FundWhy != "" {
		t.Error("nobody asked")
	}
}

func TestPriceToGrowth(t *testing.T) {
	pe := 30.0
	for _, c := range []struct {
		name string
		row  Row
		grew float64
		want float64 // 0 for none
	}{
		{"growth", Row{PE: &pe}, 20, 1.5},
		{"earns less", Row{PE: &pe}, -20, 0},
		{"the same", Row{PE: &pe}, 0, 0},
		{"no P/E", Row{}, 20, 0},
		{"a P/E of other earnings", Row{PE: &pe, PEFrom: "quote"}, 20, 0},
	} {
		x := &sheet{}
		x.Periods = map[string]spell{"TTM": {Values: map[string]float64{"EARNINGS_PER_SHARE_DILUTED_ONE_YEAR_GROWTH": c.grew}}}
		if got, ok := valued["peg"](&c.row, x); got != c.want || ok != (c.want != 0) {
			t.Errorf("%s: %v %v", c.name, got, ok)
		}
	}
	if _, ok := valued["peg"](&Row{PE: &pe}, &sheet{}); ok {
		t.Error("growth that is not known")
	}
}

func TestAmountsInOtherCurrenciesAndOldOnesAreNotCompared(t *testing.T) {
	f, c := newReports(), noon()
	f.currency = "TWD"
	s := openReported(t, f, 1, t.TempDir(), c)
	s.reads(t, 1)
	r := ask(s, "revenue.t", "epsD.t", "ps", "ev", "netM.t").Rows[0]
	if len(r.Fund) != 1 || r.Fund["netM.t"] != 1 || r.FundWhy != "currency" {
		t.Errorf("%+v %s", r.Fund, r.FundWhy)
	}
	f.currency = "USD"
	c.add(2 * 365 * 24 * time.Hour)
	s = openReported(t, f, 1, s.dir, c)
	if r := ask(s, "revenue.t", "ps", "netM.t").Rows[0]; len(r.Fund) != 0 || r.FundWhy != "old" {
		t.Errorf("%+v %s", r.Fund, r.FundWhy)
	}
}

func TestReportsAreReadOneByOneAndStayOnTheDisk(t *testing.T) {
	f, c, dir := newReports(), noon(), t.TempDir()
	s := openReported(t, f, 4, dir, c)
	f.err[code(1)] = fmt.Errorf("sec: %w", company.ErrNone)
	if wait := s.reads(t, 3); wait != sheetsPause || !slices.Equal(f.asked, []string{code(0), code(1), code(2)}) {
		t.Fatalf("asked for %v, then %v", f.asked, wait)
	}
	if r := ask(s, "roe.t"); r.Rows[1].FundWhy != "none" || r.Fundamentals.Stocks != 2 || r.Fundamentals.Left != 1 {
		t.Errorf("%+v %+v", r.Rows[1], r.Fundamentals)
	}
	// A damaged file, one of a day to come and one that is no stock's.
	for name, text := range map[string]string{"AAAQ": `{"read":`, "AACQ": `{"read":99999999999999}`, "../x": "{}"} {
		_ = os.WriteFile(filepath.Join(dir, "sheets", name+".sheet.json"), []byte(text), 0o600)
	}
	s = openReported(t, f, 4, dir, c)
	s.reads(t, 3)
	if !slices.Equal(f.asked[3:], []string{code(0), code(2), code(3)}) {
		t.Errorf("read again: %v", f.asked[3:])
	}
	if wait := s.reads(t, 1); wait != sheetsIdle || len(f.asked) != 6 {
		t.Errorf("%v after %d", wait, len(f.asked))
	}
	c.add((noneAgain - 1) * 24 * time.Hour)
	ask(s)
	c.add(2 * 24 * time.Hour)
	s.reads(t, 1)
	c.add(10 * 24 * time.Hour)
	s.reads(t, 1)
	if !slices.Equal(f.asked[6:], []string{code(1), code(0)}) {
		t.Errorf("later %v", f.asked[6:])
	}
}

func TestARefusalEndsTheReadingOfReports(t *testing.T) {
	f, c, dir := newReports(), noon(), t.TempDir()
	f.err[""] = fmt.Errorf("sec: status 403, %w", company.ErrRefused)
	s := openReported(t, f, 4, dir, c)
	s.reads(t, 1)
	c.add(sheetsRest - time.Minute)
	s = openReported(t, f, 4, dir, c) // a restart does not forget it
	s.reads(t, 3)
	r := ask(s, "roe.t")
	if len(f.asked) != 1 || r.Fundamentals.Next == 0 || r.Fundamentals.Until != 0 {
		t.Errorf("asked %d times, %+v", len(f.asked), r.Fundamentals)
	}
	c.add(time.Hour)
	f.err[""] = &url.Error{Op: "Get", Err: errors.New("no route")}
	s.reads(t, 2)
	if len(f.asked) != 2 {
		t.Errorf("asked %d times without a network", len(f.asked))
	}
	c.add(sheetsRetry)
	f.err[""] = nil
	f.err[code(0)] = errors.New("the answer is too long")
	s.reads(t, 4)
	if !slices.Equal(f.asked[2:], []string{code(0), code(1), code(2), code(3)}) {
		t.Errorf("one bad answer: %v", f.asked[2:])
	}
	s.reads(t, 1)
	c.add(sheetsRest)
	s.reads(t, 1)
	if len(f.asked) != 7 || f.asked[6] != code(0) {
		t.Errorf("again: %v", f.asked)
	}
}

func TestWhatHasNewsIsReadAgain(t *testing.T) {
	f, c := newReports(), noon()
	s := openReported(t, f, 2, t.TempDir(), c)
	s.reads(t, 2)
	c.add(25 * time.Hour)
	s.mu.Lock() // four shares for one
	q := s.kept.Quotes[code(1)]
	q.Price /= 4
	s.kept.Quotes[code(1)] = q
	s.mu.Unlock()
	s.reads(t, 1)
	if len(f.asked) != 3 || f.asked[2] != code(1) {
		t.Fatalf("after a split %v", f.asked)
	}
	// A page read later has the newest; an older one changes nothing.
	at := c.now().Unix()
	s.Filed(code(0), at-90_000, func() company.Latest { t.Error("looked into an old page"); return company.Latest{} })
	s.Filed(code(0), at, func() company.Latest { return f.figures(3e9) })
	s.Filed("US:NOTHERE", at, func() company.Latest { return f.figures(3e9) })
	r := ask(s, "revenue.t", "divShare").Rows[0]
	if r.Fund["revenue.t"] != 3e9 || r.Fund["divShare"] != 1.9 {
		t.Errorf("%+v", r.Fund)
	}
}

func TestYearOfDividends(t *testing.T) {
	p := func(day string, a float64) events.Payment { return events.Payment{Date: day, Amount: a} }
	for _, x := range []struct {
		list []events.Payment
		want float64
		ok   bool
	}{
		{nil, 0, true},
		{[]events.Payment{p("2025-12-20", 1), p("2026-03-20", 1), p("2026-06-19", 1), p("2026-09-18", 1), p("2026-12-18", 1.1)}, 4.1, true},
		{[]events.Payment{p("2025-05-10", 2), p("2026-05-09", 3)}, 3, true},
		{[]events.Payment{p("2026-06-19", 1), p("2026-09-18", 0)}, 0, false},
		{[]events.Payment{p("2024-06-19", 1)}, 0, true},
	} {
		if sum, ok := yearly(x.list, "2026-12-23"); ok != x.ok || math.Abs(sum-x.want) > 1e-9 {
			t.Errorf("%v: %v %v", x.list, sum, ok)
		}
	}
}

// 1,500 companies: what they take in memory, and how long a sort and a filter take.
func BenchmarkReports(b *testing.B) {
	f, c := newReports(), noon()
	s := openReported(b, f, Most, b.TempDir(), c)
	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)
	s.reads(b, Most)
	runtime.GC()
	runtime.ReadMemStats(&after)
	q := Query{Where: []Between{{"netM.t", 0, 2}, {"ps", 0, 1e9}, {"divYield", 0, 100}}, Sort: "evEbitda", Cols: []string{"roe.t", "ps", "divYield"}, Limit: 100}
	b.ResetTimer()
	for b.Loop() {
		if r := s.Stocks(context.Background(), q); r.Total != Most {
			b.Fatal(r.Total)
		}
	}
	b.ReportMetric(float64(after.HeapAlloc-before.HeapAlloc)/1e6, "MB-kept")
}
