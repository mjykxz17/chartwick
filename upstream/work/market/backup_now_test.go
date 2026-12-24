package market

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"time"
)

// The answers in testdata/backup are made up, as if they had been given on
// Tuesday 22 December 2026 at 16:16 UTC, 11:16 in New York.
var recorded = time.Date(2026, 12, 22, 16, 16, 10, 0, time.UTC)

// sources answers as the sites do. What a test puts under a part of
// an address comes instead: a body, or "" for a site that is down.
type sources struct {
	t    *testing.T
	now  time.Time
	over map[string]string
}

var recordings = []struct{ part, file string }{
	{"hq.sinajs.cn", "sina_quotes.txt"},
	{"getDailyK?symbol=DIA", "sina_days_DIA.js"},
	{"getMinK?symbol=DIA&type=5", "sina_5m_DIA.js"},
}

func readRecording(t *testing.T, file string) string {
	t.Helper()
	body, err := os.ReadFile("testdata/backup/" + file)
	if err != nil {
		t.Fatal(err)
	}
	return string(body)
}

func (s *sources) backup() Backup {
	b := NewBackup(backupClient(s.t, func(r *http.Request) (*http.Response, error) {
		u := r.URL.String()
		for part, body := range s.over {
			if strings.Contains(u, part) {
				if body == "" {
					return backupReply(503, []byte("down")), nil
				}
				return backupReply(200, []byte(body)), nil
			}
		}
		for _, x := range recordings {
			if strings.Contains(u, x.part) {
				return backupReply(200, []byte(readRecording(s.t, x.file))), nil
			}
		}
		return backupReply(404, nil), nil
	}))
	b.Clock = func() time.Time { return s.now }
	return b
}

func bars(t *testing.T, b Backup, symbol, interval string) []Bar {
	t.Helper()
	got, err := b.Klines(context.Background(), symbol, interval, 0, 1000)
	if err != nil {
		t.Fatalf("%s %s: %v", symbol, interval, err)
	}
	for i, x := range got {
		if i > 0 && x.T <= got[i-1].T {
			t.Fatalf("%s %s: %s comes twice or late", symbol, interval, stamp(x.T))
		}
		if !(x.L > 0) || x.L > min(x.O, x.C) || x.H < max(x.O, x.C) {
			t.Fatalf("%s %s: no candle: %+v", symbol, interval, x)
		}
	}
	return got
}

func stamp(t int64) string { return time.UnixMilli(t).In(newYork).Format("2006-01-02 15:04") }

func usQuote(price, before, open, high, low float64, at string) string {
	f := make([]string, 30)
	f[1], f[26], f[5], f[6], f[7] = fmt.Sprint(price), fmt.Sprint(before), fmt.Sprint(open), fmt.Sprint(high), fmt.Sprint(low)
	f[10], f[25] = "1000", at
	return `var hq_str_gb_dia="` + strings.Join(f, ",") + `";`
}

func TestRunningDayFromTheQuote(t *testing.T) {
	s := &sources{t: t, now: recorded}
	b := s.backup()
	days := bars(t, b, "US:DIA", "1d")
	if n := len(days); n != 5 || stamp(days[n-1].T) != "2026-12-22 00:00" || stamp(days[n-2].T) != "2026-12-21 00:00" {
		t.Fatalf("days %+v", days)
	}
	if got, want := days[4], (Bar{T: days[4].T, O: 39.82, H: 40.265, L: 39.45, C: 39.97, V: 11568156}); got != want {
		t.Fatalf("today %+v, want %+v", got, want)
	}
	quotes, err := b.Quotes(context.Background(), []string{"US:DIA"})
	if err != nil || quotes[0].Last != days[4].C || quotes[0].Open != days[3].C {
		t.Fatalf("the list says %+v (%v), the chart %+v", quotes, err, days[3:])
	}
	if stamp(quotes[0].At) != "2026-12-22 11:12" {
		t.Fatalf("traded at %s", stamp(quotes[0].At))
	}
	week := bars(t, b, "US:DIA", "1w")
	if w := week[len(week)-1]; stamp(w.T) != "2026-12-21 00:00" || w.C != 39.97 || w.O != 42.14 || w.H != 42.17 || w.L != 39.45 {
		t.Fatalf("week %+v", w)
	}
	month := bars(t, b, "US:DIA", "1M")
	if m := month[len(month)-1]; stamp(m.T) != "2026-12-01 00:00" || m.C != 39.97 {
		t.Fatalf("month %+v", m)
	}
	if f, _ := b.Feed("US:DIA", "1d"); f.Source != "Sina" || f.Delay != 0 || f.Missing {
		t.Fatalf("feed %+v", f)
	}
}

func TestRunningDayWithoutTheQuote(t *testing.T) {
	minutes := readRecording(t, "sina_5m_DIA.js")
	s := &sources{t: t, now: recorded, over: map[string]string{"hq.sinajs.cn": "", "getMinK?symbol=DIA&type=60": minutes}}
	days := bars(t, s.backup(), "US:DIA", "1d")
	if n := len(days); n != 5 || stamp(days[4].T) != "2026-12-22 00:00" || days[4].C != 39.975 {
		t.Fatalf("from minutes: %+v", days)
	}
	s.over["getMinK"], s.over["getMinK?symbol=DIA&type=60"] = "", ""
	b := s.backup()
	if days = bars(t, b, "US:DIA", "1d"); len(days) != 4 || days[3].C != 42.06 {
		t.Fatalf("the list alone: %+v", days)
	}
	if f, _ := b.Feed("US:DIA", "1d"); !f.Missing {
		t.Fatal("the running session is missing and nobody says so")
	}
}

// What a quote may say, at different times, of a list that ends on Monday the 21st at 42.06.
func TestQuotesThatMakeNoBar(t *testing.T) {
	at := func(d, h, m int) time.Time { return time.Date(2026, 12, d, h, m, 0, 0, newYork) }
	for _, c := range []struct {
		name  string
		now   time.Time
		quote string
		last  string  // the day of the last bar
		close float64 // and its close
	}{
		{"trading", at(22, 11, 0), usQuote(40, 42.06, 41, 41.5, 39, "Dec 22 10:59AM EST"), "2026-12-22", 40},
		{"after the close", at(22, 19, 0), usQuote(40.5, 42.06, 41, 41.5, 39, "Dec 22 04:00PM EST"), "2026-12-22", 40.5},
		{"before the open", at(22, 8, 0), usQuote(42.06, 41.96, 42.14, 42.17, 41.22, "Dec 21 04:00PM EST"), "2026-12-21", 42.06},
		{"stamped before the open", at(22, 9, 0), usQuote(42.5, 42.06, 42.4, 42.6, 42.3, "Dec 22 09:00AM EST"), "2026-12-21", 42.06},
		{"yesterday's session under today's date", at(22, 9, 31), usQuote(42.06, 41.96, 42.14, 42.17, 41.22, "Dec 22 09:31AM EST"), "2026-12-21", 42.06},
		{"no price", at(22, 9, 31), usQuote(0, 42.06, 0, 0, 0, "Dec 22 09:31AM EST"), "2026-12-21", 42.06},
		{"no open yet", at(22, 9, 31), usQuote(41.9, 42.06, 0, 0, 0, "Dec 22 09:31AM EST"), "2026-12-21", 42.06},
		{"no time", at(22, 11, 0), usQuote(40, 42.06, 41, 41.5, 39, ""), "2026-12-21", 42.06},
		{"an old session", at(22, 11, 0), usQuote(44.4, 42.13, 42.13, 44.4, 42.09, "Dec 17 04:00PM EST"), "2026-12-21", 42.06},
		{"Christmas", at(25, 12, 0), usQuote(41, 42.06, 41, 41.5, 39, "Dec 25 11:59AM EST"), "2026-12-21", 42.06},
		{"Saturday", at(26, 12, 0), usQuote(41, 42.06, 41, 41.5, 39, "Dec 26 11:59AM EST"), "2026-12-21", 42.06},
		{"after a short session", at(24, 15, 0), usQuote(41, 42.06, 41, 41.5, 39, "Dec 24 01:00PM EST"), "2026-12-24", 41},
	} {
		s := &sources{t: t, now: c.now, over: map[string]string{"hq.sinajs.cn": c.quote, "getMinK": ""}}
		days := bars(t, s.backup(), "US:DIA", "1d")
		if l := days[len(days)-1]; time.UnixMilli(l.T).In(newYork).Format(time.DateOnly) != c.last || l.C != c.close {
			t.Errorf("%s: ends with %s at %g", c.name, stamp(l.T), l.C)
		}
	}
}

// When Sina has added the day to its list, the quote is of the same day.
func TestTheDayIsNotThereTwice(t *testing.T) {
	list := strings.Replace(readRecording(t, "sina_days_DIA.js"), "]);", `,{"d":"2026-12-22","o":"39.82","h":"40.30","l":"39.40","c":"40.10","v":"30000000"}]);`, 1)
	s := &sources{t: t, now: recorded.Add(8 * time.Hour), over: map[string]string{
		"getDailyK": list, "hq.sinajs.cn": usQuote(40.1, 42.06, 39.82, 40.3, 39.4, "Dec 22 04:00PM EST")}}
	days := bars(t, s.backup(), "US:DIA", "1d")
	if n := len(days); n != 5 || days[4].C != 40.1 || days[4].V != 30000000 || days[4].H != 40.3 {
		t.Fatalf("%+v", days)
	}
}

func TestAcrossTheClockChange(t *testing.T) { // in the night to Sunday 1 November 2026
	list := `var _x=([{"d":"2026-10-29","o":"10","h":"11","l":"9","c":"10","v":"5"},{"d":"2026-10-30","o":"10","h":"11","l":"9","c":"10.5","v":"5"}]);`
	s := &sources{t: t, now: time.Date(2026, 11, 2, 10, 0, 0, 0, newYork), over: map[string]string{
		"getDailyK": list, "hq.sinajs.cn": usQuote(11, 10.5, 10.6, 11.1, 10.4, "Nov 02 09:59AM EST")}}
	b := s.backup()
	days := bars(t, b, "US:DIA", "1d")
	if n := len(days); n != 3 || stamp(days[2].T) != "2026-11-02 00:00" || days[2].T-days[1].T != 73*3_600_000 {
		t.Fatalf("%+v", days)
	}
	if w := bars(t, b, "US:DIA", "1w"); len(w) != 2 || stamp(w[1].T) != "2026-11-02 00:00" || w[1].C != 11 {
		t.Fatalf("weeks %+v", w)
	}
}

func TestSplitOnItsDay(t *testing.T) {
	split := usQuote(10.4, 10.515, 10.5, 10.6, 10.3, "Dec 22 11:00AM EST") // four for one: 42.06 is 10.515
	s := &sources{t: t, now: recorded, over: map[string]string{"hq.sinajs.cn": split}}
	days := bars(t, s.backup(), "US:DIA", "1d") // Sina's factors do not have it yet
	if math.Abs(days[3].C-10.515) > 1e-9 || days[4].C != 10.4 {
		t.Fatalf("a fall of three quarters that never happened: %+v", days[3:])
	}
	s.over["DIA_qfq.js"] = `var DIA_qfq= {"data":[{"d":"2026-12-22","f":"1","c":"0"},{"d":"1900-01-01","f":"0.25","c":"0"}]}`
	if days = bars(t, s.backup(), "US:DIA", "1d"); math.Abs(days[3].C-10.515) > 1e-9 || days[4].C != 10.4 {
		t.Fatalf("with the factor: %+v", days[3:])
	}
	// A real fall leaves the close before where it was.
	s.over = map[string]string{"hq.sinajs.cn": usQuote(10.4, 42.06, 12, 12.5, 10.3, "Dec 22 11:00AM EST")}
	if days = bars(t, s.backup(), "US:DIA", "1d"); days[3].C != 42.06 || days[4].C != 10.4 {
		t.Fatalf("a real fall: %+v", days[3:])
	}
}

// The index is told once more at 16:37, which makes its minutes no later.
func TestMinutesAreNotLateAfterTheClose(t *testing.T) {
	at := func(h, m int) int64 { return time.Date(2026, 12, 22, h, m, 0, 0, newYork).UnixMilli() }
	for _, c := range []struct {
		quote, minutes int64
		late           time.Duration
	}{
		{at(16, 37), at(16, 0), 0},
		{at(16, 37), at(15, 24), 36 * time.Minute},
		{at(15, 50), at(15, 14), 36 * time.Minute},
		{at(15, 50), at(15, 49), 0},
		{time.Date(2026, 12, 23, 8, 0, 0, 0, newYork).UnixMilli(), at(16, 0), 0},
	} {
		b := (&sources{t: t, now: recorded.Add(24 * time.Hour)}).backup()
		b.now.quotes["TVC:SPX"] = sessionQuote{Ticker: Ticker{Symbol: "TVC:SPX", At: c.quote}}
		b.note("TVC:SPX", "minutes", backupNote{source: "Naver", at: c.minutes})
		if f, _ := b.Feed("TVC:SPX", "5m"); f.Delay != c.late {
			t.Errorf("a quote of %s, minutes to %s: %v late", stamp(c.quote), stamp(c.minutes), f.Delay)
		}
	}
}

func TestTheClosingPrintIsNoBar(t *testing.T) {
	body := `{"openPrice":7000,"closeTime":"20261224160000","priceInfos":[{"localDateTime":"20261224125800","currentPrice":7001,"accumulatedTradingVolume":10},` +
		`{"localDateTime":"20261224125900","currentPrice":7002,"accumulatedTradingVolume":20},{"localDateTime":"20261224130000","currentPrice":7003.5,"accumulatedTradingVolume":50}]}`
	s := &sources{t: t, now: time.Date(2026, 12, 24, 14, 0, 0, 0, newYork), over: map[string]string{"periodType=day": body}}
	got := bars(t, s.backup(), "TVC:SPX", "1m") // Christmas Eve ends at 13:00
	if n := len(got); n != 2 || stamp(got[1].T) != "2026-12-24 12:59" || got[1].C != 7003.5 || got[1].V != 40 {
		t.Fatalf("%+v", got)
	}
}

// Sina's running hour is minutes old: at 11:13 its price was of 10:59.
func TestTheRunningHourIsOfNow(t *testing.T) {
	hours := `var _x=([{"d":"2026-12-21 16:00:00","o":"42","h":"42.2","l":"42","c":"42.06","v":"9"},{"d":"2026-12-22 10:30:00","o":"39.82","h":"40.265","l":"39.45","c":"40.01","v":"5"},{"d":"2026-12-22 11:30:00","o":"40","h":"40","l":"39.9","c":"39.95","v":"1"}]);`
	s := &sources{t: t, now: recorded, over: map[string]string{"getMinK?symbol=DIA&type=60": hours}}
	b := s.backup()
	got, err := b.USMinutes(context.Background(), "US:DIA", "1h")
	if err != nil || len(got) != 3 {
		t.Fatalf("%+v %v", got, err)
	}
	five := bars(t, b, "US:DIA", "5m")
	if got[2].C != five[len(five)-1].C || stamp(got[2].T) != "2026-12-22 10:30" || got[0].C != 42.06 {
		t.Fatalf("%+v, the 5 minutes end at %g", got, five[len(five)-1].C)
	}
	s.over["getMinK?symbol=DIA&type=5"] = ""
	if got, err = s.backup().USMinutes(context.Background(), "US:DIA", "1h"); err != nil || len(got) != 3 || got[2].C != 39.95 {
		t.Fatalf("the hours alone: %+v %v", got, err)
	}
}

func TestCurrencyDaysSayWhatIsMissing(t *testing.T) {
	list := `var _x=("2026-12-18,1.07190,1.06620,1.07450,1.06650,|2026-12-21,1.06700,1.06650,1.07180,1.06970");`
	for _, c := range []struct {
		now  time.Time
		want bool
	}{{recorded, true}, {time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC), false}} {
		b := (&sources{t: t, now: c.now, over: map[string]string{"sinajs": list, "sina.com.cn": list}}).backup()
		days := bars(t, b, "FX:EURUSD", "1d")
		if f, _ := b.Feed("FX:EURUSD", "1d"); f.Missing != c.want || days[len(days)-1].C != 1.0697 {
			t.Errorf("%s: %+v", c.now, f)
		}
	}
}

func TestShareClassesAtSina(t *testing.T) {
	quote := strings.Replace(usQuote(582, 577.74, 582, 584, 580, "Dec 22 11:12AM EST"), "gb_dia", "gb_brk$b", 1)
	s := &sources{t: t, now: recorded, over: map[string]string{"list=gb_brk$b": quote, "getDailyK?symbol=BRK.B": readRecording(t, "sina_days_DIA.js"), "BRK.B_qfq.js": `{"data":[{"d":"1900-01-01","f":"1","c":"0"}]}`}}
	if days := bars(t, s.backup(), "US:BRK-B", "1d"); len(days) != 5 || days[4].C != 582 {
		t.Fatalf("%+v", days)
	}
}

func TestUSCalendar(t *testing.T) {
	// As the NYSE published them: https://www.nyse.com/markets/hours-calendars
	closed := []string{"2025-01-01", "2025-01-20", "2025-02-17", "2025-04-18", "2025-05-26", "2025-06-19", "2025-07-04", "2025-09-01", "2025-11-27", "2025-12-25",
		"2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
		"2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24",
		"2028-01-17", "2028-02-21", "2028-04-14", "2028-05-29", "2028-06-19", "2028-07-04", "2028-09-04", "2028-11-23", "2028-12-25"}
	early := []string{"2025-07-03", "2025-11-28", "2025-12-24", "2026-11-27", "2026-12-24", "2027-11-26", "2028-07-03", "2028-11-24"}
	var gotClosed, gotEarly []string
	for d := time.Date(2025, 1, 1, 12, 0, 0, 0, newYork); d.Year() < 2029; d = d.AddDate(0, 0, 1) {
		if wd := d.Weekday(); wd == time.Saturday || wd == time.Sunday {
			continue
		}
		open, closes, ok := USSessionOf(d.UnixMilli())
		switch {
		case !ok:
			gotClosed = append(gotClosed, d.Format(time.DateOnly))
		case closes-open < 6*3_600_000:
			gotEarly = append(gotEarly, d.Format(time.DateOnly))
		}
	}
	if !slices.Equal(gotClosed, closed) || !slices.Equal(gotEarly, early) {
		t.Fatalf("closed %v\nearly %v", gotClosed, gotEarly)
	}
}
