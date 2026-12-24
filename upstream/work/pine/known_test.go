package pine

import (
	"math"
	"slices"
	"strings"
	"testing"
	"time"

	"candle/market"
)

// Nothing may be on a bar that was not known as it closed. A stock's day ends
// at 16:00, not with the next opening, and what trades on goes on.

var newYorkStock = SymbolInfo{Hours: "0930-1600", Timezone: "America/New_York", Weekdays: true}

func zone(t *testing.T, name string) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation(name)
	if err != nil {
		t.Skip(err)
	}
	return loc
}

// opensAt is a DayOf of days that begin at hour:minute, of the evening before
// from noon on.
func opensAt(loc *time.Location, hour, minute int) func(int64) int64 {
	return func(ms int64) int64 {
		d := time.UnixMilli(ms).In(loc)
		open := time.Date(d.Year(), d.Month(), d.Day(), hour, minute, 0, 0, loc)
		if open.UnixMilli() > ms && hour >= 12 {
			open = open.AddDate(0, 0, -1)
		}
		return open.UnixMilli()
	}
}

func nyStocks(loc *time.Location, tf string, ms int64) Env {
	info := newYorkStock
	return Env{IntervalMs: ms, Period: tf, Ticker: "US:AAA", Loc: loc, LastClosed: true, DayOf: opensAt(loc, 9, 30), Info: &info}
}

// clock is a bar an hour, its close the hours since from: when it ends is
// from plus its close.
func clock(from int64, hours int) []market.Bar {
	bars := make([]market.Bar, hours)
	for i := range bars {
		v := float64(i + 1)
		bars[i] = market.Bar{T: from + int64(i)*hour, O: v, H: v, L: v, C: v, V: 1}
	}
	return bars
}

func on(loc *time.Location, day, hour, minute int) int64 { // of March 2026, whose 2nd is a Monday
	return time.Date(2026, 3, day, hour, minute, 0, 0, loc).UnixMilli()
}

func barsAt(ts ...int64) []market.Bar {
	bars := closes(make([]float64, len(ts))...)
	for i := range bars {
		c := float64(i + 1)
		bars[i] = market.Bar{T: ts[i], O: c, H: c + 1, L: c - 1, C: c, V: 10}
	}
	return bars
}

func TestAStocksDayEndsAtItsClose(t *testing.T) {
	ny := zone(t, "America/New_York")
	midnight := on(ny, 2, 0, 0)
	data := &source{bars: map[string][]market.Bar{"COIN 60": clock(midnight, 24*5)}}
	days := barsAt(on(ny, 2, 9, 30), on(ny, 3, 9, 30), on(ny, 4, 9, 30), on(ny, 5, 9, 30))
	body := `
plot(request.security("COIN", "60", close))
xs = request.security_lower_tf("COIN", "60", close)
plot(xs.size())
plot(xs.last())
plot((time_close - time) / 3600000)
plot((time_close("D") - time) / 3600000)
`
	m := runData(t, body, days, nyStocks(ny, "D", dayMs), data)
	checkPlot(t, m, 0, 16, 24+16, 48+16, 72+16)
	checkPlot(t, m, 1, 6, 24, 24, 24) // the first from its opening, the others since the close before
	checkPlot(t, m, 2, 16, 24+16, 48+16, 72+16)
	checkPlot(t, m, 3, 6.5, 6.5, 6.5, 6.5)
	checkPlot(t, m, 4, 6.5, 6.5, 6.5, 6.5)

	// The last hour is half a one.
	hours := barsAt(on(ny, 2, 14, 30), on(ny, 2, 15, 30), on(ny, 3, 9, 30), on(ny, 3, 10, 30))
	data = &source{bars: map[string][]market.Bar{"COIN 30": nil}}
	for _, b := range clock(midnight, 48*2) {
		b.T = midnight + (b.T-midnight)/2
		data.bars["COIN 30"] = append(data.bars["COIN 30"], b)
	}
	m = runData(t, `
plot(request.security("COIN", "30", close) / 2)
plot((time_close - time) / 3600000)
plot(session.islastbar ? 1 : 0)
`, hours, nyStocks(ny, "60", hour), data)
	checkPlot(t, m, 0, 15.5, 16, 24+10.5, 24+11.5)
	checkPlot(t, m, 1, 1, 0.5, 1, 1)
	checkPlot(t, m, 2, 0, 1, 0, 0)
}

// On the day before Christmas New York closes at 13:00, and on the day itself
// not at all. A symbol that does not keep its calendar is as on other days.
func TestAStocksShortDayEndsAtItsClose(t *testing.T) {
	ny := zone(t, "America/New_York")
	at := func(day, h, m int) int64 { return time.Date(2026, 12, day, h, m, 0, 0, ny).UnixMilli() }
	data := &source{bars: map[string][]market.Bar{"COIN 60": clock(at(23, 0, 0), 24*6), "VIX D": barsAt(at(23, 3, 0), at(24, 3, 0), at(28, 3, 0))},
		info: map[string]SymbolInfo{"VIX": {Trades: "0300-1615", Timezone: "America/New_York", Weekdays: true, Calendar: CalendarUS}}}
	run := func(calendar, tf string, ms int64, body string, ts ...int64) *Machine {
		env := nyStocks(ny, tf, ms)
		env.Info.Calendar = calendar
		return runData(t, body, barsAt(ts...), env, data)
	}
	days := `
plot((time_close - time) / 3600000)
plot(request.security("COIN", "60", close))
plot(request.security("VIX", "D", close))
`
	m := run(CalendarUS, "D", dayMs, days, at(23, 9, 30), at(24, 9, 30), at(28, 9, 30))
	checkPlot(t, m, 0, 6.5, 3.5, 6.5)
	checkPlot(t, m, 1, 16, 24+13, 5*24+16) // not what the coin did until 16:00
	checkPlot(t, m, 2, 1, 2, 3)            // which ends at 13:15 then
	m = run("", "D", dayMs, days, at(23, 9, 30), at(24, 9, 30), at(28, 9, 30))
	checkPlot(t, m, 0, 6.5, 6.5, 6.5)
	checkPlot(t, m, 1, 16, 24+16, 5*24+16)

	hours := `
plot((time_close - time) / 3600000)
plot(session.islastbar_regular ? 1 : 0)
plot((time_close("W") - time) / 3600000)
`
	m = run(CalendarUS, "60", hour, hours, at(23, 12, 30), at(23, 15, 30), at(24, 11, 30), at(24, 12, 30))
	checkPlot(t, m, 0, 1, 0.5, 1, 0.5)
	checkPlot(t, m, 1, 0, 1, 0, 1)
	checkPlot(t, m, 2, 24.5, 21.5, 1.5, 0.5) // the week ends on Thursday at 13:00
	m = run("", "60", hour, hours, at(24, 11, 30), at(24, 12, 30))
	checkPlot(t, m, 0, 1, 1)
	checkPlot(t, m, 1, 0, 0)

	// What trades after 13:00 is the evening's.
	env := nyStocks(ny, "60", hour)
	env.DayOf = opensAt(ny, 4, 0)
	env.Info.Calendar, env.Info.Session, env.Info.Trades = CalendarUS, "extended", "0400-2000"
	m = runData(t, `
plot(session.ismarket ? 1 : session.ispostmarket ? 2 : 0)
plot((time_close - time) / 3600000)
`, barsAt(at(23, 9, 0), at(23, 14, 0), at(23, 19, 0), at(24, 12, 0), at(24, 13, 0), at(24, 16, 0)), env, data)
	checkPlot(t, m, 0, 0, 1, 2, 1, 2, 2)
	checkPlot(t, m, 1, 1, 1, 1, 1, 1, 1)
}

// The day of a market further west is over when that market closes, the day of
// one further east has been for hours, and tomorrow's is not known.
func TestDaysOfOtherMarkets(t *testing.T) {
	ny, tokyo := zone(t, "America/New_York"), zone(t, "Asia/Tokyo")
	chicago := zone(t, "America/Chicago")
	day := func(loc *time.Location, h, m int) []market.Bar {
		return barsAt(on(loc, 2, h, m), on(loc, 3, h, m), on(loc, 4, h, m), on(loc, 5, h, m), on(loc, 6, h, m))
	}
	data := &source{bars: map[string][]market.Bar{
		"US:BBB D": day(ny, 9, 30), "TSE:1 D": day(tokyo, 9, 0), "COIN D": barsAt(on(time.UTC, 2, 0, 0), on(time.UTC, 3, 0, 0), on(time.UTC, 4, 0, 0), on(time.UTC, 5, 0, 0), on(time.UTC, 6, 0, 0)),
		"VIX D": day(ny, 3, 0), "ES D": day(ny, 0, 0),
	}, info: map[string]SymbolInfo{
		"US:BBB": newYorkStock,
		"TSE:1":  {Hours: "0900-1130,1230-1530", Timezone: "Asia/Tokyo", Weekdays: true},
		"COIN":   {Timezone: "Etc/UTC"},
		"VIX":    {Trades: "0300-1615", Timezone: "America/New_York", Weekdays: true},
		"ES":     {Trades: "1700-1600", Timezone: "America/Chicago", Weekdays: true},
	}}
	body := `
plot(request.security("US:BBB", "D", close))
plot(request.security("TSE:1", "D", close))
plot(request.security("COIN", "D", close))
plot(request.security("VIX", "D", close))
plot(request.security("ES", "D", close))
`
	m := runData(t, body, day(ny, 9, 30)[:4], nyStocks(ny, "D", dayMs), data)
	checkPlot(t, m, 0, 1, 2, 3, 4)
	checkPlot(t, m, 1, 1, 2, 3, 4)  // of the same date, closed in our night
	checkPlot(t, m, 2, na, 1, 2, 3) // ends at 19:00 here
	checkPlot(t, m, 3, 1, 2, 3, 4)  // at 16:15, as good as the close
	checkPlot(t, m, 4, na, 1, 2, 3) // at 17:00
	info := data.info["TSE:1"]
	env := Env{IntervalMs: dayMs, Period: "D", Ticker: "TSE:1", Loc: tokyo, LastClosed: true, DayOf: opensAt(tokyo, 9, 0), Info: &info}
	m = runData(t, body, day(tokyo, 9, 0)[:4], env, data)
	checkPlot(t, m, 0, na, 1, 2, 3)
	checkPlot(t, m, 2, na, 1, 2, 3)
	es := data.info["ES"]
	env = Env{IntervalMs: dayMs, Period: "D", Ticker: "ES", Loc: chicago, LastClosed: true, DayOf: opensAt(chicago, 17, 0), Info: &es}
	m = runData(t, body, day(ny, 0, 0)[:4], env, data)
	checkPlot(t, m, 0, 1, 2, 3, 4)
	checkPlot(t, m, 2, na, 1, 2, 3)
	checkPlot(t, m, 4, 1, 2, 3, 4)
}

// A future's week begins on Sunday evening, and its longer bars are stamped at
// midnight in New York, an hour before that of its own clock.
func TestAFuturesWeek(t *testing.T) {
	ny, chicago := zone(t, "America/New_York"), zone(t, "America/Chicago")
	info := SymbolInfo{Trades: "1700-1600", Timezone: "America/Chicago", Weekdays: true}
	env := Env{IntervalMs: 4 * hour, Period: "240", Ticker: "ES", Loc: chicago, LastClosed: true, DayOf: opensAt(chicago, 17, 0), Info: &info}
	var ts []int64
	for _, day := range []int{1, 2, 3, 4, 5, 8, 9, 10, 11, 12} { // the evenings the days begin on
		for k := range 6 {
			ts = append(ts, on(chicago, day, 17, 0)+int64(k)*4*hour)
		}
	}
	data := &source{bars: map[string][]market.Bar{
		"ES W": barsAt(on(ny, 2, 0, 0), on(ny, 9, 0, 0)),
		"ES D": barsAt(on(ny, 2, 0, 0), on(ny, 3, 0, 0), on(ny, 4, 0, 0), on(ny, 5, 0, 0), on(ny, 6, 0, 0), on(ny, 9, 0, 0), on(ny, 10, 0, 0), on(ny, 11, 0, 0), on(ny, 12, 0, 0), on(ny, 13, 0, 0)),
	}}
	m := runData(t, `
plot(request.security("ES", "W", close))
plot(request.security("ES", "D", close))
plot(timeframe.change("W") ? 1 : 0)
`, barsAt(ts...), env, data)
	for i := range ts {
		week, day := math.NaN(), float64((i+1)/6)
		if i >= 29 {
			week = 1
		}
		if i == 59 {
			week = 2
		}
		if day == 0 {
			day = na
		}
		if got := m.Plots[0][i]; !near(got, week) {
			t.Errorf("bar %d: the week's is %v, want %v", i, got, week)
		}
		if got := m.Plots[1][i]; !near(got, day) {
			t.Errorf("bar %d: the day's is %v, want %v", i, got, day)
		}
		if got := m.Plots[2][i] == 1; got != (i == 0 || i == 30) {
			t.Errorf("bar %d: a new week: %v", i, got)
		}
	}
}

// Days, weeks and months joined are counted as the sources join them: 3 days
// from Monday to Friday where there is no trading at the weekend, 2 weeks from
// the Monday of 1969-12-29.
func TestLongerPeriods(t *testing.T) {
	ny := zone(t, "America/New_York")
	env := nyStocks(ny, "D", dayMs)
	m := &Machine{env: env}
	coin := &Machine{env: Env{IntervalMs: dayMs, Period: "D", Loc: time.UTC, DayOf: func(t int64) int64 { return t / dayMs * dayMs }}}
	date := func(loc *time.Location, month time.Month, day, h, minute int) int64 {
		return time.Date(2026, month, day, h, minute, 0, 0, loc).UnixMilli()
	}
	for _, c := range []struct {
		m      *Machine
		tf     string
		starts []int64 // of periods, each by its first bar
	}{
		{m, "3D", []int64{date(ny, 12, 8, 9, 30), date(ny, 12, 11, 9, 30), date(ny, 12, 16, 9, 30), date(ny, 12, 21, 9, 30)}},
		{m, "5D", []int64{date(ny, 12, 7, 9, 30), date(ny, 12, 14, 9, 30), date(ny, 12, 21, 9, 30)}},
		{m, "2W", []int64{date(ny, 11, 30, 9, 30), date(ny, 12, 14, 9, 30)}},
		{m, "3M", []int64{date(ny, 7, 1, 9, 30), date(ny, 10, 1, 9, 30)}},
		{coin, "3D", []int64{date(time.UTC, 12, 12, 0, 0), date(time.UTC, 12, 15, 0, 0), date(time.UTC, 12, 18, 0, 0), date(time.UTC, 12, 21, 0, 0)}},
		{coin, "5D", []int64{date(time.UTC, 12, 8, 0, 0), date(time.UTC, 12, 13, 0, 0), date(time.UTC, 12, 18, 0, 0)}},
		{coin, "2W", []int64{date(time.UTC, 11, 30, 0, 0), date(time.UTC, 12, 14, 0, 0)}},
		{coin, "420", []int64{date(time.UTC, 12, 22, 14, 0), date(time.UTC, 12, 22, 21, 0), date(time.UTC, 12, 23, 0, 0), date(time.UTC, 12, 23, 7, 0)}},
	} {
		for k := range len(c.starts) - 1 {
			from, to := c.starts[k], c.starts[k+1]
			start := c.m.periodOf(c.tf, from)
			step := int64(dayMs)
			if c.tf == "420" {
				step = hour
			}
			for at := from; at < to; at += step {
				if got := c.m.periodOf(c.tf, at); got != start {
					t.Errorf("%s: %v is in another period than %v", c.tf, time.UnixMilli(at).In(c.m.env.Loc), time.UnixMilli(from).In(c.m.env.Loc))
				}
			}
			if c.m.periodOf(c.tf, to) == start {
				t.Errorf("%s: %v begins no period", c.tf, time.UnixMilli(to).In(c.m.env.Loc))
			}
			if end := c.m.periodEnd(c.tf, start); end > to || end <= to-3*dayMs {
				t.Errorf("%s: from %v it ends at %v", c.tf, time.UnixMilli(from).In(c.m.env.Loc), time.UnixMilli(end).In(c.m.env.Loc))
			}
		}
	}
}

// The newest bar, once it is complete, has what it will have in history.
func TestAClosedBarKeepsItsValues(t *testing.T) {
	ny := zone(t, "America/New_York")
	days := barsAt(on(ny, 2, 9, 30), on(ny, 3, 9, 30), on(ny, 4, 9, 30), on(ny, 5, 9, 30), on(ny, 6, 9, 30), on(ny, 9, 9, 30), on(ny, 10, 9, 30))
	data := &source{bars: map[string][]market.Bar{
		"US:AAA W": barsAt(on(ny, 2, 0, 0), on(ny, 9, 0, 0)), "US:BBB W": barsAt(on(ny, 2, 0, 0), on(ny, 9, 0, 0)), "COIN 240": clock(on(ny, 2, 0, 0), 24*9),
	}, info: map[string]SymbolInfo{"US:BBB": newYorkStock}}
	for i := range data.bars["COIN 240"] {
		data.bars["COIN 240"][i].T = on(ny, 2, 0, 0) + int64(i)*4*hour
	}
	body := `
plot(request.security("US:AAA", "W", close))
plot(request.security("US:BBB", "W", close))
plot(request.security("COIN", "240", close))
`
	all := runData(t, body, days, nyStocks(ny, "D", dayMs), data)
	for n := 1; n < len(days); n++ {
		m := runData(t, body, days[:n], nyStocks(ny, "D", dayMs), data)
		for j := range m.Plots {
			if got, want := m.Plots[j][n-1], all.Plots[j][n-1]; !near(got, want) {
				t.Errorf("plot %d: the newest of %d is %v, later %v", j, n, got, want)
			}
		}
	}
	checkPlot(t, all, 0, na, na, na, na, 1, 1, 1)
	checkPlot(t, all, 1, na, na, na, na, 1, 1, 1)
	// While it is going on, it has what there is by then.
	env := nyStocks(ny, "D", dayMs)
	env.LastClosed = false
	env.Now = func() int64 { return on(ny, 10, 12, 0) }
	m := runData(t, body, days, env, data)
	checkPlot(t, m, 0, na, na, na, na, 1, 1, 7)
	checkPlot(t, m, 1, na, na, na, na, 1, 1, 2)
}

// A strategy that looks ahead is told so, unless what it takes is known by then.
func TestLookaheadIsToldOf(t *testing.T) {
	for call, want := range map[string]bool{
		`request.security(syminfo.tickerid, "D", close, lookahead = barmerge.lookahead_on)`:                   true,
		`request.security(syminfo.tickerid, "D", [open, high], lookahead = barmerge.lookahead_on)`:            true,
		`request.security(syminfo.tickerid, "D", ta.sma(close, 3), barmerge.gaps_off, barmerge.lookahead_on)`: true,
		`request.security(syminfo.tickerid, "D", close[1], lookahead = barmerge.lookahead_on)`:                false,
		`request.security(syminfo.tickerid, "D", ta.sma(close, 3)[1], lookahead = barmerge.lookahead_on)`:     false,
		`request.security(syminfo.tickerid, "D", [open, high[1]], lookahead = barmerge.lookahead_on)`:         false,
		`request.security(syminfo.tickerid, "D", open, lookahead = barmerge.lookahead_on)`:                    false,
		`request.security(syminfo.tickerid, "D", close)`:                                                      false,
		`request.security("BBB", timeframe.period, close, lookahead = barmerge.lookahead_on)`:                 false,
	} {
		for _, kind := range []string{"strategy", "indicator"} {
			to := "x"
			if strings.Contains(call, "[open") {
				to = "[x, y]"
			}
			s, err := Compile("//@version=6\n" + kind + "(\"t\")\n" + to + " = " + call + "\nplot(close)\n")
			if err != nil {
				t.Fatal(err)
			}
			told := len(s.Warnings) > 0
			if want := want && kind == "strategy"; told != want {
				t.Errorf("%s: %s: told %v", kind, call, told)
			}
			if told && s.Warnings[0].Line != 3 {
				t.Errorf("at line %d", s.Warnings[0].Line)
			}
		}
	}
	old, err := Compile("//@version=2\nstrategy(\"t\")\nplot(security(tickerid, \"D\", close))\n")
	if err != nil {
		t.Fatal(err)
	}
	if !slices.ContainsFunc(old.Warnings, func(w *Error) bool { return strings.Contains(w.Msg, "lookahead") && w.Line == 3 }) {
		t.Errorf("version 2 looks ahead by itself: %v", old.Warnings)
	}
}
