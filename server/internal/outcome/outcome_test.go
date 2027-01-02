package outcome

import (
	"fmt"
	"math"
	"math/rand/v2"
	"testing"
)

const steps = 8 // prices within a session

// walk is a made-up share: each day a gap, then steps prices. Path has them.
func walk(rng *rand.Rand, n int, size func(day int) float64) (s Series, path [][]float64) {
	p := 100.0
	for i := range n {
		v := size(i)
		p *= math.Exp(rng.NormFloat64() * v / 2)
		day := []float64{p}
		for range steps {
			p *= math.Exp(rng.NormFloat64() * v * math.Sqrt(0.75/steps))
			day = append(day, p)
		}
		lo, hi := day[0], day[0]
		for _, x := range day {
			lo, hi = min(lo, x), max(hi, x)
		}
		at := int64(1_700_000_000 + i*86400)
		s.Days = append(s.Days, Day{at, at + steps*3000, day[0], hi, lo, p})
		path = append(path, day)
	}
	return s, path
}

func steady(int) float64 { return 0.02 }

// Marks at random times are no different from the rest, early in the day as
// well as late, and seldom look as if they were.
func TestChanceDoesNotStandOut(t *testing.T) {
	for _, when := range []struct {
		name     string
		from, to int
	}{{"at the open", 0, 0}, {"at the close", steps, steps}, {"any time", 0, steps}} {
		for _, days := range []int{1, 5, 21} {
			t.Run(fmt.Sprintf("%s, %d days", when.name, days), func(t *testing.T) {
				t.Parallel()
				rng := rand.New(rand.NewPCG(1, uint64(days)))
				out, mean := 0, 0.0
				const runs = 200
				for range runs {
					s, path := walk(rng, 1400, steady)
					var marks []Mark
					for i := 300; i < 1370; i += 45 {
						k := when.from + rng.IntN(when.to-when.from+1)
						marks = append(marks, Mark{ID: fmt.Sprint(i), Symbol: "A", At: s.Days[i].Start + int64(k)*3000, Price: path[i][k]})
					}
					c := Score(map[string]Series{"A": s}, marks, Span{days, days}, math.MaxInt64)
					if c.Moments != len(marks) {
						t.Fatalf("%d of %d marks count", c.Moments, len(marks))
					}
					mean += c.Rank / runs
					if c.Verdict == StandsOut {
						out++
					}
				}
				share := float64(out) / runs
				t.Logf("mean rank %.3f, %.1f %% stand out", mean, 100*share)
				if math.Abs(mean-0.5) > 0.02 || share > 0.11 {
					t.Errorf("mean rank %.3f, %.1f %% stand out", mean, 100*share)
				}
			})
		}
	}
}

// Marks before restless days do.
func TestMarksBeforeMovesStandOut(t *testing.T) {
	rng := rand.New(rand.NewPCG(3, 4))
	s, _ := walk(rng, 900, func(day int) float64 {
		if day > 300 && day%30 >= 1 && day%30 <= 5 {
			return 0.06
		}
		return 0.015
	})
	var marks []Mark
	for i := 330; i < 880; i += 30 {
		marks = append(marks, Mark{Symbol: "A", At: s.Days[i].End, Price: s.Days[i].Close})
	}
	if c := Score(map[string]Series{"A": s}, marks, Span{5, 5}, math.MaxInt64); c.Verdict != StandsOut || c.Typical < 1.5*c.UsualSize {
		t.Errorf("%s with rank %.2f over %.2f, typical %.3f, usual %.3f", c.Verdict, c.Rank, c.Bar, c.Typical, c.UsualSize)
	}
}

// Nothing that came after a mark is used for what is usual before it.
func TestNothingOfLaterIsUsed(t *testing.T) {
	s, _ := walk(rand.New(rand.NewPCG(5, 6)), 400, steady)
	m := []Mark{{Symbol: "A", At: s.Days[300].End, Price: s.Days[300].Close}}
	before := Score(map[string]Series{"A": s}, m, Span{5, 5}, math.MaxInt64)
	for i := 306; i < 400; i++ {
		s.Days[i].Close, s.Days[i].High = s.Days[i].Close*3, s.Days[i].High*3
	}
	if after := Score(map[string]Series{"A": s}, m, Span{5, 5}, math.MaxInt64); after.Results[0] != before.Results[0] || after.UsualSize != before.UsualSize {
		t.Errorf("%+v became %+v", before, after)
	}
}

// Many shares of a list that fire on one day are one moment.
func TestAListOnOneDayIsOneMoment(t *testing.T) {
	series, marks := map[string]Series{}, []Mark(nil)
	for i := range 30 {
		sym := fmt.Sprint("S", i)
		s, _ := walk(rand.New(rand.NewPCG(7, uint64(i))), 320, steady)
		series[sym] = s
		marks = append(marks, Mark{Symbol: sym, At: s.Days[300].End, Price: s.Days[300].Close})
	}
	if c := Score(series, marks, Span{5, 5}, math.MaxInt64); c.Scored != 30 || c.Moments != 1 || c.Verdict != TooEarly {
		t.Errorf("%d scored, %d moments, %s", c.Scored, c.Moments, c.Verdict)
	}
}

func TestMarksThatCannotBeScored(t *testing.T) {
	s, _ := walk(rand.New(rand.NewPCG(9, 9)), 200, steady)
	d := s.Days[100]
	s.Days[150].Close = math.NaN() // a day without prices is left out
	for name, x := range map[string]struct {
		series Series
		mark   Mark
		days   int
		now    int64
		want   Status
	}{
		"scored":            {s, Mark{At: d.End, Price: d.Close}, 5, math.MaxInt64, Scored},
		"day not over":      {s, Mark{At: d.End, Price: d.Close}, 5, s.Days[105].End - 1, Pending},
		"just over":         {s, Mark{At: d.End, Price: d.Close}, 5, s.Days[105].End, Scored},
		"no price":          {s, Mark{At: d.End}, 5, math.MaxInt64, BadMark},
		"price not known":   {s, Mark{At: d.End, Price: math.NaN()}, 5, math.MaxInt64, BadMark},
		"before all days":   {s, Mark{At: 1, Price: 100}, 5, math.MaxInt64, NoDays},
		"long after them":   {s, Mark{At: s.Days[199].End + 15*86400, Price: s.Days[199].Close}, 5, math.MaxInt64, NoDays},
		"few days before":   {s, Mark{At: s.Days[64].End, Price: s.Days[64].Close}, 5, math.MaxInt64, NoDays},
		"enough days":       {s, Mark{At: s.Days[65].End, Price: s.Days[65].Close}, 5, math.MaxInt64, Scored},
		"symbol not known":  {Series{}, Mark{At: d.End, Price: d.Close}, 5, math.MaxInt64, NoDays},
		"no length of time": {s, Mark{At: d.End, Price: d.Close}, 0, math.MaxInt64, NoDays},
	} {
		c := Score(map[string]Series{"": x.series}, []Mark{x.mark}, Span{x.days, x.days}, x.now)
		if got := c.Results[0].Status; got != x.want {
			t.Errorf("%s: %s, not %s", name, got, x.want)
		}
	}
	if c := Score(nil, nil, Span{5, 5}, 0); c.Verdict != TooEarly || c.Scored != 0 {
		t.Errorf("of nothing: %+v", c)
	}
}

// A week is five days of a market that closes and seven of one that does not.
func TestSpanOfTwoMarkets(t *testing.T) {
	s, _ := walk(rand.New(rand.NewPCG(3, 9)), 200, steady)
	coin := s
	coin.Daily = true
	marks := []Mark{{Symbol: "A", At: s.Days[100].End, Price: s.Days[100].Close}, {Symbol: "B", At: s.Days[100].End, Price: s.Days[100].Close}}
	c := Score(map[string]Series{"A": s, "B": coin}, marks, Span{Open: 5, Daily: 7}, math.MaxInt64)
	if a, b := c.Results[0], c.Results[1]; a.Until != s.Days[105].End || b.Until != s.Days[107].End || c.Scored != 2 || c.Moments != 1 {
		t.Errorf("%+v", c)
	}
}
