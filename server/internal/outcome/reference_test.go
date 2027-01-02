package outcome

import (
	"encoding/json"
	"math"
	"os"
	"testing"
)

// The figures of check/cases.json were worked out by check/reference.py in
// another way than here.
func TestReference(t *testing.T) {
	data, err := os.ReadFile("check/cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name    string
		Now     int64
		Symbols map[string]struct {
			Days   [][6]float64
			Splits [][3]float64
		}
		Marks [][4]any
		Cards []struct {
			Days    int
			Results []struct {
				ID         string
				Status     Status
				Until      int64
				Move, Rank float64
			}
			Scored, Moments, Up                                         int
			Verdict                                                     Verdict
			Rank, Bar, Typical, UsualUp, UsualSize, UsualLow, UsualHigh float64
		}
	}
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	worst, seen, verdicts := 0.0, map[Status]int{}, map[Verdict]int{}
	for _, c := range cases {
		series := map[string]Series{}
		for sym, s := range c.Symbols {
			var x Series
			for _, d := range s.Days {
				x.Days = append(x.Days, Day{int64(d[0]), int64(d[1]), d[2], d[3], d[4], d[5]})
			}
			for _, d := range s.Splits {
				x.Splits = append(x.Splits, Split{int64(d[0]), d[1], d[2]})
			}
			series[sym] = x
		}
		var marks []Mark
		for _, m := range c.Marks {
			marks = append(marks, Mark{m[0].(string), m[1].(string), int64(m[2].(float64)), m[3].(float64)})
		}
		for _, want := range c.Cards {
			got := Score(series, marks, Span{want.Days, want.Days}, c.Now)
			near := func(what string, a, b float64) {
				t.Helper()
				off := math.Abs(a - b)
				if worst = max(worst, off); !(off < 1e-9) {
					t.Errorf("%s, %d days: %s is %v, not %v", c.Name, want.Days, what, a, b)
				}
			}
			if len(got.Results) != len(want.Results) {
				t.Fatalf("%s: %d results, not %d", c.Name, len(got.Results), len(want.Results))
			}
			for i, w := range want.Results {
				g := got.Results[i]
				if g.ID != w.ID || g.Status != w.Status || g.Until != w.Until {
					t.Errorf("%s, %d days: %s is %s until %d, not %s %s until %d", c.Name, want.Days, g.ID, g.Status, g.Until, w.ID, w.Status, w.Until)
				}
				near("the move of "+w.ID, g.Move, w.Move)
				near("the rank of "+w.ID, g.Rank, w.Rank)
				seen[w.Status]++
			}
			if got.Scored != want.Scored || got.Moments != want.Moments || got.Up != want.Up || got.Verdict != want.Verdict {
				t.Errorf("%s, %d days: %d scored, %d moments, %d up, %s; not %d, %d, %d, %s", c.Name, want.Days,
					got.Scored, got.Moments, got.Up, got.Verdict, want.Scored, want.Moments, want.Up, want.Verdict)
			}
			near("the rank", got.Rank, want.Rank)
			near("the bar", got.Bar, want.Bar)
			near("the typical size", got.Typical, want.Typical)
			near("the usual share of rises", got.UsualUp, want.UsualUp)
			near("the usual size", got.UsualSize, want.UsualSize)
			near("the lower quarter", got.UsualLow, want.UsualLow)
			near("the upper quarter", got.UsualHigh, want.UsualHigh)
			verdicts[want.Verdict]++
		}
	}
	for _, s := range []Status{Scored, Pending, Overlap, NoDays, BadMark} {
		if seen[s] == 0 {
			t.Errorf("no case has a mark that is %s", s)
		}
	}
	t.Logf("largest error %.1e; marks %v, verdicts %v", worst, seen, verdicts)
}
