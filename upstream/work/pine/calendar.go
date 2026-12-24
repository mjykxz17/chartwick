package pine

import (
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"candle/market"
)

// The calendar: which period a time is in, sessions, and time() and
// time_close().

const dayMs = 86_400_000

// compileTimeFn is time(timeframe, session, timezone, bars_back,
// timeframe_bars_back) and time_close: a number in the place of session or
// timezone is bars_back.
func compileTimeFn(closeTime bool) func(c *compiler, a []cx, x *callX) (cx, error) {
	return func(c *compiler, a []cx, x *callX) (cx, error) {
		tfV, sess, zoneV, back, tfBack := a[0], a[1], a[2], a[3], a[4]
		if given(sess) && sess.k == kFloat && !isNaX(sess) {
			sess, zoneV, back, tfBack = cx{k: kMissing}, cx{k: kMissing}, sess, zoneV
		} else if given(zoneV) && zoneV.k == kFloat && !isNaX(zoneV) {
			zoneV, back, tfBack = cx{k: kMissing}, zoneV, back
		}
		if given(tfV) && tfV.k != kStr {
			return cx{}, errAt(tfV.tok, "time() 的周期要是文字，如 \"D\"")
		}
		for _, v := range []cx{back, tfBack} {
			if given(v) && v.k != kFloat {
				return cx{}, errAt(v.tok, "%s 的参数 %s 要是数值", x.fn, "bars_back")
			}
		}
		text := func(v cx) func(*Machine) string {
			if given(v) && v.k == kStr {
				return v.text()
			}
			return func(*Machine) string { return "" }
		}
		tfFn, sessFn, zone := text(tfV), text(sess), zoneArg(zoneV)
		back, tfBack = or(back, 0), or(tfBack, 0)
		return numX(func(m *Machine) float64 {
			bt, ok := m.barTime(int(nzOr(back.f(m), 0)))
			if !ok {
				return nan
			}
			if s := m.session(sessFn(m)); s.given && !s.has(time.UnixMilli(bt).In(zone(m))) {
				return nan
			}
			tf := shortTF(tfFn(m))
			start := bt
			if tf != "" && tf != m.env.Period {
				start = m.periodOf(tf, bt)
			} else {
				tf = m.env.Period
			}
			for k := int(nzOr(tfBack.f(m), 0)); k != 0; {
				m.step() // a script can ask for any number
				if k > 0 {
					start = m.periodOf(tf, start-1)
					k--
				} else {
					start = m.periodEnd(tf, start)
					k++
				}
			}
			if closeTime {
				return float64(m.closing(tf, start))
			}
			return float64(start)
		}), nil
	}
}

// barTime is when the bar back bars before this one opens, or, back below
// 0, one to come; ok is false before the first bar.
func (m *Machine) barTime(back int) (t int64, ok bool) {
	i := m.i - back
	if i < 0 {
		return 0, false
	}
	return int64(m.timeOfBar(i)), true
}

// session is a session as scripts write it, 0930-1600, on the days after a
// colon, 1 Sunday to 7 Saturday; several with commas between.
type session struct {
	spec  string
	given bool // there is one
	hours [][2]int
	rest  bool   // after hours comes what is no hours, as 24x7: always
	days  string // "" for all
}

func readSession(spec string) session {
	out := session{spec: spec}
	text := strings.TrimSpace(spec)
	out.given = text != ""
	hours, days, _ := strings.Cut(text, ":")
	out.days = days
	for part := range strings.SplitSeq(hours, ",") {
		s, e, ok := sessionHours(part)
		if !ok {
			out.rest = true
			break
		}
		out.hours = append(out.hours, [2]int{s, e})
	}
	return out
}

// has is whether at is in s.
func (s *session) has(at time.Time) bool {
	today := func(back int) bool {
		return s.days == "" || strings.ContainsRune(s.days, rune('1'+(int(at.Weekday())+7-back)%7))
	}
	cur := at.Hour()*60 + at.Minute()
	for _, h := range s.hours {
		from, to := h[0], h[1]
		switch {
		case from < to && cur >= from && cur < to && today(0):
			return true
		case from >= to && (cur >= from && today(0) || cur < to && today(1)): // over midnight, by the day it starts
			return true
		}
	}
	return s.rest
}

// session is spec read. The first ones of a run are kept: nearly every
// script asks for the same few on every bar.
func (m *Machine) session(spec string) *session {
	for i := range m.sessions {
		if s := &m.sessions[i]; s.spec == spec {
			return s
		}
	}
	s := readSession(spec)
	if len(m.sessions) < keptTexts {
		m.sessions = append(m.sessions, s)
	}
	return &s
}

// sessionHours reads 0930-1600 as minutes of the day.
func sessionHours(s string) (from, to int, ok bool) {
	a, b, ok := strings.Cut(strings.TrimSpace(s), "-")
	if !ok || len(a) != 4 || len(b) != 4 {
		return 0, 0, false
	}
	x, err1 := strconv.Atoi(a)
	y, err2 := strconv.Atoi(b)
	return x/100*60 + x%100, y/100*60 + y%100, err1 == nil && err2 == nil
}

// dayNotes are the days the times a script asked for are in. Nearly all ask
// for the bar's own time, or one near it.
type dayNotes struct {
	late   []dayNote // by time
	others map[int64]int64
}

type dayNote struct{ t, day int64 }

func (d *dayNotes) note(t, day int64) {
	at := len(d.late)
	for at > 0 && d.late[at-1].t >= t {
		if at--; len(d.late)-at > 16 {
			if d.others == nil {
				d.others = map[int64]int64{}
			}
			d.others[t] = day
			return
		}
	}
	if at < len(d.late) && d.late[at].t == t {
		d.late[at].day = day
		return
	}
	if len(d.late) == cap(d.late) {
		d.late = slices.Grow(d.late, max(64, len(d.late)))
	}
	d.late = slices.Insert(d.late, at, dayNote{t, day})
}

func (d *dayNotes) clear() {
	d.late = d.late[:0]
	clear(d.others)
}

// periodOf is when the period tf ("D", "W", "M", or minutes) the bar
// opening at t is in starts. Minutes are counted from the start of the
// trading day.
func (m *Machine) periodOf(tf string, t int64) int64 {
	n, u, ok := parseTF(tf)
	if !ok {
		return t
	}
	switch u {
	case 'S', 0:
		span := tfMillis(tf, m.env)
		if d := m.dayOf(t); d <= t && t-d < 2*dayMs {
			return d + (t-d)/span*span
		}
		return t / span * span
	case 'D':
		if n == 1 {
			return m.dayOf(t)
		}
	}
	first, _ := m.span(n, u, m.dateOf(t))
	return first.UnixMilli()
}

// periodEnd is when the period tf starting at start ends.
func (m *Machine) periodEnd(tf string, start int64) int64 {
	n, u, ok := parseTF(tf)
	switch {
	case !ok:
		return start + m.env.IntervalMs
	case u == 'D' && n == 1:
		at, day := time.UnixMilli(start).In(m.env.Loc), m.dateOf(start)
		if at.Hour() < 12 {
			day = day.AddDate(0, 0, 1)
		}
		return time.Date(day.Year(), day.Month(), day.Day(), at.Hour(), at.Minute(), at.Second(), 0, m.env.Loc).UnixMilli()
	case u == 'D' || u == 'W' || u == 'M':
		_, next := m.span(n, u, m.dateOf(start))
		return next.UnixMilli()
	}
	end := start + tfMillis(tf, m.env)
	if span := end - start; dayMs%span != 0 && span < dayMs { // the day's last one is shorter
		end = min(end, m.periodEnd("D", m.dayOf(start)))
	}
	return end
}

// dateOf is 0:00 of the trading day t is in: the day its session ends on, for
// one that starts the evening before.
func (m *Machine) dateOf(t int64) time.Time {
	d := time.UnixMilli(m.dayOf(t)).In(m.env.Loc)
	day := d.Day()
	if d.Hour() >= 12 {
		if day++; d.Weekday() == time.Friday && m.info().Weekdays {
			day += 2
		}
	}
	return time.Date(d.Year(), d.Month(), day, 0, 0, 0, 0, m.env.Loc)
}

// span is the first day of the n days, weeks or months that d is in, and the
// first after them, counted as the sources join them: days from 1970-01-01, or
// of those from Monday to Friday alone where there is no trading at the
// weekend; weeks from the Monday before it; months from January.
func (m *Machine) span(n int, u byte, d time.Time) (first, next time.Time) {
	day := func(k int) time.Time { return time.Date(1970, 1, 1+k, 0, 0, 0, 0, m.env.Loc) }
	days := int(time.Date(d.Year(), d.Month(), d.Day(), 0, 0, 0, 0, time.UTC).Unix() / 86_400)
	switch {
	case u == 'W':
		k := (days + 3) / 7 / n * n
		return day(k*7 - 3), day((k+n)*7 - 3)
	case u == 'M':
		k := (d.Year()*12 + int(d.Month()) - 1) / n * n
		month := func(k int) time.Time { return time.Date(k/12, time.Month(k%12+1), 1, 0, 0, 0, 0, m.env.Loc) }
		return month(k), month(k + n)
	case m.info().Weekdays && n > 1:
		k := ((days+3)/7*5 + min((days+3)%7, 4)) / n * n
		on := func(k int) time.Time { return day(k/5*7 + k%5 - 3) }
		return on(k), on(k + n)
	}
	k := days / n * n
	return day(k), day(k + n)
}

// tradingDay is 0:00 UTC of the day the session t is in ends on.
func (m *Machine) tradingDay(t int64) float64 {
	d := m.dateOf(t)
	return float64(time.Date(d.Year(), d.Month(), d.Day(), 0, 0, 0, 0, time.UTC).UnixMilli())
}

// Where a bar is in its day, by the exchange's hours: before them, in them
// or after. Without hours of a market, every bar is in them.
const (
	hoursPre = iota
	hoursRegular
	hoursPost
)

func (m *Machine) hours(i int) int {
	spec := m.info().Hours
	hours, _, _ := strings.Cut(spec, ":")
	if spec == "" || m.env.IntervalMs >= dayMs {
		return hoursRegular
	}
	if keepsUS(&m.env) { // on a short day the evening begins at 13:00
		if _, closes, ok := market.USSessionOf(m.bars[i].T); ok && m.bars[i].T >= closes {
			return hoursPost
		}
	}
	at := time.UnixMilli(m.bars[i].T).In(m.env.Loc)
	cur, first := at.Hour()*60+at.Minute(), math.MaxInt
	for part := range strings.SplitSeq(hours, ",") {
		s, e, ok := sessionHours(part)
		if !ok || s < e && cur >= s && cur < e || s >= e && (cur >= s || cur < e) {
			return hoursRegular
		}
		first = min(first, s)
	}
	if cur < first {
		return hoursPre
	}
	return hoursPost
}

// edge is whether bar i is the first, or with step 1 the last, of its
// day, of those in the exchange's hours when regular.
func (m *Machine) edge(i, step int, regular bool) bool {
	if regular && m.hours(i) != hoursRegular {
		return false
	}
	for j := i + step; j >= 0 && j < len(m.bars); j += step {
		if m.dayOf(m.bars[j].T) != m.dayOf(m.bars[i].T) {
			return true
		}
		if !regular || m.hours(j) == hoursRegular {
			return false
		}
	}
	if step < 0 {
		return true
	}
	z, t := m.trades(), m.bars[i].T
	if hours := readHours(m.info().Hours, m.env.Loc, keepsUS(&m.env)); regular && hours.on {
		z = &hours
	}
	if z.on { // the next one is still to come, but the clock tells
		return m.barClose(t) >= z.nextClose(t)
	}
	return m.env.LastClosed && m.periodOf("D", t+m.env.IntervalMs) != m.dayOf(t)
}

func init() {
	params := []string{"timeframe", "session", "timezone", "bars_back", "timeframe_bars_back"}
	builtinFuncs["time"] = &bfn{params: params, compile: compileTimeFn(false)}
	builtinFuncs["time_close"] = &bfn{params: params, compile: compileTimeFn(true)}

	atBar := func(f func(m *Machine, i int) float64) func(*compiler) cx {
		return func(*compiler) cx {
			v := numX(func(m *Machine) float64 { return f(m, m.i) })
			v.hist = func(m *Machine, k int) float64 {
				if k > m.i {
					return nan
				}
				return f(m, m.i-k)
			}
			return v
		}
	}
	builtinVars["time_tradingday"] = atBar(func(m *Machine, i int) float64 { return m.tradingDay(m.bars[i].T) })
	builtinVars["session.isfirstbar"] = atBar(func(m *Machine, i int) float64 { return boolF(m.edge(i, -1, false)) })
	builtinVars["session.isfirstbar_regular"] = atBar(func(m *Machine, i int) float64 { return boolF(m.edge(i, -1, true)) })
	builtinVars["session.islastbar"] = atBar(func(m *Machine, i int) float64 { return boolF(m.edge(i, 1, false)) })
	builtinVars["session.islastbar_regular"] = atBar(func(m *Machine, i int) float64 { return boolF(m.edge(i, 1, true)) })
	builtinVars["session.ismarket"] = atBar(func(m *Machine, i int) float64 { return boolF(m.hours(i) == hoursRegular) })
	builtinVars["session.ispremarket"] = atBar(func(m *Machine, i int) float64 { return boolF(m.hours(i) == hoursPre) })
	builtinVars["session.ispostmarket"] = atBar(func(m *Machine, i int) float64 { return boolF(m.hours(i) == hoursPost) })
}

// ordered are the names of m in order.
func ordered[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	slices.Sort(out)
	return out
}
