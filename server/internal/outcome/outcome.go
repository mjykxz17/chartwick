// Package outcome says what prices did after moments that were picked, an
// alert that fired for example, and whether that is more than they usually do.
// It is given everything and asks for nothing. The rules are in
// docs/OUTCOMES.md.
package outcome

import (
	"cmp"
	"math"
	"slices"
)

const (
	// Least is how many independent moments a verdict needs.
	Least = 10
	// usualMoves is how many earlier moves one is compared with, and
	// leastUsual how many there have to be.
	usualMoves = 250
	leastUsual = 60
	// strange is how far from the range of its day a price may be. After the
	// close it may well be outside; beyond this the price and the bars are
	// more likely of different shares.
	strange = 1.3
	// longAgo is how old the last day before a moment may be, in seconds.
	longAgo = 14 * 24 * 3600
	// oneInTwenty is what a normal variable exceeds one time in twenty.
	oneInTwenty = 1.6448536269514722
)

// Day is a day's bar, its prices in the shares of today. Times are Unix seconds.
type Day struct {
	Start, End             int64 // of its session
	Open, High, Low, Close float64
}

func (d Day) good() bool {
	for _, p := range []float64{d.Open, d.High, d.Low, d.Close} {
		if !(p > 0) || math.IsInf(p, 0) {
			return false
		}
	}
	return d.End > d.Start
}

// Split turns Old shares into New from At on, the start of that day's session.
type Split struct {
	At       int64
	New, Old float64
}

// Series is what is known of a symbol: its days, oldest first, and its splits.
type Series struct {
	Days   []Day
	Splits []Split
	// Daily is whether its market is open every day, as those of coins are.
	Daily bool
}

// Span is a length of time, in days of a market: a week is five of one that
// closes and seven of one that does not.
type Span struct{ Open, Daily int }

func (s Span) of(x Series) int {
	if x.Daily {
		return s.Daily
	}
	return s.Open
}

// Mark is a moment, with the price as it was then, in the shares of then.
type Mark struct {
	ID     string
	Symbol string
	At     int64
	Price  float64
}

// Status is what became of a mark.
type Status string

const (
	Scored  Status = "scored"
	Pending Status = "pending" // the days after it are not over
	Overlap Status = "overlap" // the one before it, of the same symbol, was still being measured
	NoDays  Status = "no_days" // too few days are known before it, or none near it
	BadMark Status = "price"   // its price cannot be one of that day
)

// Result is one mark after so many days.
type Result struct {
	Mark
	Status Status
	// The rest is for Scored alone.
	Until int64   // the end of the last day
	Move  float64 // 0.05 is up 5 %
	// Rank is the share of the usual moves that were smaller, whichever way:
	// 0.5 on average for moments picked at random.
	Rank float64
}

// Verdict is what can be said of all marks together.
type Verdict string

const (
	TooEarly    Verdict = "too_early"
	NoDifferent Verdict = "no_different"
	StandsOut   Verdict = "stands_out"
)

// Card sums up the marks for one length of time.
type Card struct {
	Results []Result // by time
	Scored  int
	// Moments is how many of them are independent: marks of several symbols
	// within one stretch of time are one.
	Moments int
	Verdict Verdict
	Rank    float64 // the mean of the moments
	Bar     float64 // what Rank has to exceed to stand out

	Up                  int     // how many scored marks were followed by a higher price
	Typical             float64 // the median size of the moves
	UsualUp             float64 // the share of usual moves that were up
	UsualSize           float64 // their median size
	UsualLow, UsualHigh float64 // half of them lie between these
}

// Score measures marks over span. What is not over at now is pending.
func Score(series map[string]Series, marks []Mark, span Span, now int64) Card {
	marks = slices.Clone(marks)
	slices.SortStableFunc(marks, func(a, b Mark) int {
		return cmp.Or(cmp.Compare(a.At, b.At), cmp.Compare(a.Symbol, b.Symbol), cmp.Compare(a.ID, b.ID))
	})
	clean := map[string]Series{}
	for sym, s := range series {
		s.Days = slices.DeleteFunc(slices.Clone(s.Days), func(d Day) bool { return !d.good() })
		clean[sym] = s
	}
	c := Card{Results: make([]Result, 0, len(marks))}
	busy := map[string]int64{}
	var ranks []float64 // of the moments
	var sum float64     // of the ranks of the moment going on
	var n int
	var until int64
	var sizes []float64
	for _, m := range marks {
		x := clean[m.Symbol]
		r, u := x.measure(m, span.of(x), now, busy[m.Symbol])
		if r.Status == Scored {
			busy[m.Symbol] = r.Until
			if n > 0 && m.At >= until {
				ranks, sum, n = append(ranks, sum/float64(n)), 0, 0
			}
			if n == 0 {
				until = r.Until
			}
			sum, n = sum+r.Rank, n+1
			c.Scored++
			if r.Move > 0 {
				c.Up++
			}
			sizes = append(sizes, math.Abs(r.Move))
			c.UsualUp += u.up()
			c.UsualSize += u.sizes().quantile(0.5)
			c.UsualLow += u.quantile(0.25)
			c.UsualHigh += u.quantile(0.75)
		}
		c.Results = append(c.Results, r)
	}
	if n > 0 {
		ranks = append(ranks, sum/float64(n))
		k := float64(c.Scored)
		c.UsualUp, c.UsualSize, c.UsualLow, c.UsualHigh = c.UsualUp/k, c.UsualSize/k, c.UsualLow/k, c.UsualHigh/k
		c.Typical = median(sizes)
	}
	c.Moments = len(ranks)
	c.Verdict, c.Rank, c.Bar = Judge(ranks)
	return c
}

// Judge says whether independent ranks, each anywhere from 0 to 1 by chance
// alone, are higher than chance makes them one time in twenty: their mean, and
// what it has to exceed.
func Judge(ranks []float64) (v Verdict, mean, bar float64) {
	n := float64(len(ranks))
	if n == 0 {
		return TooEarly, 0, 0
	}
	for _, r := range ranks {
		mean += r / n
	}
	bar = 0.5 + oneInTwenty/math.Sqrt(12*n)
	switch {
	case len(ranks) < Least:
		return TooEarly, mean, bar
	case mean > bar:
		return StandsOut, mean, bar
	}
	return NoDifferent, mean, bar
}

// measure looks at one mark; busy is until when the one before it lasts.
func (s Series) measure(m Mark, days int, now, busy int64) (Result, sample) {
	r := Result{Mark: m}
	no := func(why Status) (Result, sample) { r.Status = why; return r, nil }

	// The day it fell on, or the last one before it.
	after, _ := slices.BinarySearchFunc(s.Days, m.At, func(d Day, at int64) int {
		if d.Start <= at {
			return -1
		}
		return 1
	})
	i := after - 1
	if days < 1 || i < 0 || m.At-s.Days[i].End > longAgo {
		return no(NoDays)
	}
	day := s.Days[i]
	price := m.Price
	for _, x := range s.Splits {
		if x.At > m.At && x.New > 0 && x.Old > 0 {
			price *= x.Old / x.New
		}
	}
	if !(price >= day.Low/strange && price <= day.High*strange) {
		return no(BadMark)
	}
	if m.At < busy {
		return no(Overlap)
	}

	// How much of its day was over. What was left of it is part of the move, so
	// the usual ones are counted from opens as far as it was and from closes
	// for the rest; else any alert in the morning would seem to move more.
	gone := min(float64(m.At-day.Start)/float64(day.End-day.Start), 1)
	var usual sample
	for k := i - 1 - days; k >= max(0, i-days-usualMoves); k-- { // over before its day began
		to := s.Days[k+days].Close
		usual = append(usual, weighted{to/s.Days[k].Open - 1, 1 - gone}, weighted{to/s.Days[k].Close - 1, gone})
	}
	if len(usual) < 2*leastUsual {
		return no(NoDays)
	}
	if i+days >= len(s.Days) || s.Days[i+days].End > now {
		return no(Pending)
	}
	r.Status, r.Until = Scored, s.Days[i+days].End
	r.Move = s.Days[i+days].Close/price - 1
	r.Rank = usual.sizes().below(math.Abs(r.Move))
	return r, usual
}
