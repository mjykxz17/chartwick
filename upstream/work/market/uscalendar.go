package market

import "time"

// usHoliday is whether the New York stock exchanges stay closed on a day that
// is no weekend, by their standing rules (one-off closures are not in it), and
// usEarly whether they close at 13:00.
func usHoliday(d time.Time) bool {
	y, m, n := d.Date()
	nth := func(wd time.Weekday, k int) bool { return d.Weekday() == wd && (n-1)/7+1 == k }
	// One on a Saturday is kept on Friday, one on a Sunday on Monday.
	kept := func(month time.Month, day int) bool {
		h := time.Date(y, month, day, 0, 0, 0, 0, time.UTC)
		switch h.Weekday() {
		case time.Saturday:
			h = h.AddDate(0, 0, -1)
		case time.Sunday:
			h = h.AddDate(0, 0, 1)
		}
		return h.Year() == y && h.Month() == m && h.Day() == n
	}
	// New Year's Day on a Saturday is not made up for: the Friday is the last
	// day of the year, which h.Year() above leaves out.
	switch m {
	case time.January:
		return kept(time.January, 1) || nth(time.Monday, 3)
	case time.February:
		return nth(time.Monday, 3)
	case time.March, time.April:
		em, ed := easter(y)
		f := time.Date(y, em, ed-2, 0, 0, 0, 0, time.UTC)
		return f.Month() == m && f.Day() == n
	case time.May:
		return d.Weekday() == time.Monday && n+7 > 31
	case time.June:
		return y >= 2022 && kept(time.June, 19)
	case time.July:
		return kept(time.July, 4)
	case time.September:
		return nth(time.Monday, 1)
	case time.November:
		return nth(time.Thursday, 4)
	case time.December:
		return kept(time.December, 25)
	}
	return false
}

func usEarly(d time.Time) bool {
	_, m, n := d.Date()
	switch {
	case m == time.July && n == 3, m == time.December && n == 24:
		return true
	case m == time.November && d.Weekday() == time.Friday:
		return (n-2)/7+1 == 4 && n > 1 // the day after the fourth Thursday
	}
	return false
}

// easter is Easter Sunday (Gregorian, after Butcher).
func easter(y int) (time.Month, int) {
	a, b, c := y%19, y/100, y%100
	g := (8*b + 13) / 25
	h := (19*a + b - b/4 - g + 15) % 30
	l := (32 + 2*(b%4) + 2*(c/4) - h - c%4) % 7
	m := (a + 11*h + 19*l) / 433
	month := (h + l - 7*m + 90) / 25
	return time.Month(month), (h + l - 7*m + 33*month + 19) % 32
}

// USSessionOf is the regular session of the New York stock exchanges on the day
// holding t (Unix ms) there: when it opens and closes, false on weekends and
// holidays.
func USSessionOf(t int64) (open, closes int64, ok bool) {
	d := time.UnixMilli(t).In(newYork)
	if wd := d.Weekday(); wd == time.Saturday || wd == time.Sunday || usHoliday(d) {
		return 0, 0, false
	}
	at := func(h, m int) int64 { return time.Date(d.Year(), d.Month(), d.Day(), h, m, 0, 0, newYork).UnixMilli() }
	if usEarly(d) {
		return at(9, 30), at(13, 0), true
	}
	return at(9, 30), at(16, 0), true
}

// USHoliday is whether the day holding t (Unix ms) in New York is a holiday of
// the stock exchanges there, no weekend.
func USHoliday(t int64) bool {
	d := time.UnixMilli(t).In(newYork)
	wd := d.Weekday()
	return wd != time.Saturday && wd != time.Sunday && usHoliday(d)
}

// USExtended is the pre-market or after-hours of the New York stock exchanges
// running at t (Unix ms) and when it begins and ends, false outside of both.
func USExtended(t int64) (s Session, from, to int64, ok bool) {
	open, closes, ok := USSessionOf(t)
	if !ok {
		return 0, 0, 0, false
	}
	d := time.UnixMilli(t).In(newYork)
	pre := time.Date(d.Year(), d.Month(), d.Day(), 4, 0, 0, 0, newYork).UnixMilli()
	end := closes + 4*3_600_000
	switch {
	case t >= pre && t < open:
		return SessionPre, pre, open, true
	case t >= closes && t < end:
		return SessionPost, closes, end, true
	}
	return 0, 0, 0, false
}

// lastUSOpen is the open of the newest regular session that has begun by t.
func lastUSOpen(t int64) int64 {
	for back := range 10 {
		d := time.UnixMilli(t).In(newYork).AddDate(0, 0, -back)
		if open, _, ok := USSessionOf(d.UnixMilli()); ok && open <= t {
			return open
		}
	}
	return 0
}

// LastUSClose is when the newest regular session that is over by t closed.
func LastUSClose(t int64) int64 {
	for back := range 10 {
		d := time.UnixMilli(t).In(newYork).AddDate(0, 0, -back)
		if _, closes, ok := USSessionOf(d.UnixMilli()); ok && closes <= t {
			return closes
		}
	}
	return 0
}
