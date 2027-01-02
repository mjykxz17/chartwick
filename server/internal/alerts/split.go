package alerts

import (
	"cmp"
	"context"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"candle/market"
)

// On the day a stock splits four for one its price is a quarter of what it was.
// An alert at 500 would fire although nothing happened, and one at 520 never
// again. So a price that is as far from the last one as by a split waits, as
// after a gap, until the sources were asked for one; the prices of the alerts on
// the stock are turned into those of the new shares then.

// Split is New shares for Old from At on, the midnight before the first day
// they trade as such.
type Split struct {
	At  int64   `json:"at"` // Unix seconds
	New float64 `json:"new"`
	Old float64 `json:"old"`
}

const (
	// leastSplit is the smallest move that is asked about: three for two, less
	// what the price itself may have moved.
	leastSplit = 1.38
	splitAsk   = 5 * time.Minute // between two questions about one stock
	splitDays  = 4               // how far back the day of a split may lie when prices came all the time
)

// HintSplit says that the prices of an alert were turned into others.
const HintSplit = "split"

// splitQuestion is one to the sources about the splits of a stock. Alerts with
// and without the early hours have prices of their own, which come at about the
// same moment: those of both wait for the one answer.
type splitQuestion struct {
	at   time.Time     // the price it is about came then
	list []Split       // the answer, once done is closed
	done chan struct{} // closed when the alerts have been turned as well
}

func (q *splitQuestion) over() bool {
	select {
	case <-q.done:
		return true
	default:
		return false
	}
}

// jumped is whether price is so far from the last one of key that it looks like
// a split, and nobody has answered yet whether it is one. The caller holds m.mu.
func (m *Manager) jumped(key string, p waited) bool {
	symbol := strings.TrimSuffix(key, allDay)
	if m.splits == nil || !market.IsUSStock(symbol) {
		return false
	}
	if q := m.askedSplit[symbol]; q != nil && q.over() && p.at.Sub(q.at) < splitAsk {
		return false
	}
	last, _ := m.leapt(key, p)
	return last > 0
}

// leapt is the last price of key if p is as far from it as after a split, and
// when it was; else 0. The caller holds m.mu.
func (m *Manager) leapt(key string, p waited) (last float64, at int64) {
	at = p.at.AddDate(0, 0, -splitDays).Unix()
	for _, r := range m.quotes[key] {
		if was := r.st.Last; r.st.Seen && !r.st.Done && was > 0 && max(was/p.price, p.price/was) >= leastSplit {
			last, at = was, min(at, r.st.At)
		}
	}
	return last, at
}

// divide asks whether the first price of key that waits is one after a split,
// and carries it out. Where that is being asked for the other hours of the
// stock already, it waits for that answer. The caller holds nothing.
func (m *Manager) divide(key string) {
	symbol := strings.TrimSuffix(key, allDay)
	m.mu.Lock()
	w := m.filling[key]
	if !w.held || !m.jumped(key, w.prices[0]) {
		m.mu.Unlock()
		return
	}
	first := w.prices[0]
	q := m.askedSplit[symbol]
	mine := q == nil || q.over()
	if mine {
		q = &splitQuestion{at: first.at, done: make(chan struct{})}
		m.askedSplit[symbol] = q
	}
	m.mu.Unlock()
	if mine {
		defer close(q.done)
		ctx, cancel := context.WithTimeout(m.ctx, m.gapPatience)
		q.list = m.splits(ctx, symbol, first.at)
		cancel()
	} else {
		select {
		case <-q.done:
		case <-m.ctx.Done():
			return
		}
	}

	m.mu.Lock()
	last, seen := m.leapt(key, first) // none if the other hours have had it carried out
	m.mu.Unlock()
	if last == 0 {
		return
	}
	for _, x := range q.list {
		if x.At > seen && x.At <= first.at.Unix() && x.explains(last, first.price) {
			m.carryOut(symbol, x, first.price)
			return
		}
	}
}

// explains is whether the way from one price to the next is nearer to x than
// to none, with room for half or twice the price at most.
func (x Split) explains(from, to float64) bool {
	f := x.New / x.Old
	return x.New > 0 && x.Old > 0 && finite(f) && math.Abs(math.Log(from/to/f)) < min(math.Abs(math.Log(f))/2, math.Ln2)
}

// carryOut has the alerts on symbol go on in the shares after x, price being
// the first one of them.
func (m *Manager) carryOut(symbol string, x Split, price float64) {
	m.ioMu.Lock()
	defer m.ioMu.Unlock()
	before := map[string]runState{}
	// Where that cannot be written it goes on as after a price like any other;
	// the disk is full or gone.
	_ = m.editThen(func() ([]*Alert, error) {
		m.turned[symbol] = x
		m.runnersOf(symbol, func(r *runner) {
			if r.a.Split == nil || r.a.Split.At != x.At { // else it goes on in the new shares already
				before[stateKey(r.a.ID, symbol)] = r.st.clone()
			}
		})
		out := slices.Clone(m.alerts)
		for i, a := range out {
			if a.Symbol != symbol || a.pricedAt() >= x.At {
				continue
			}
			if c := a.clone(); c.divide(x) {
				c.setLegacy()
				out[i] = &c
			}
		}
		return out, nil
	}, func() {
		m.runnersOf(symbol, func(r *runner) {
			if old, ok := before[stateKey(r.a.ID, symbol)]; ok {
				r.goOn(old, x, price)
			}
		})
	})
}

// runnersOf calls fn for all that judge symbol. The caller holds m.mu.
func (m *Manager) runnersOf(symbol string, fn func(*runner)) {
	call := func(list []*runner) {
		for _, r := range list {
			if r.symbol == symbol {
				fn(r)
			}
		}
	}
	for _, list := range m.quotes {
		call(list)
	}
	for _, g := range m.groups {
		call(g.runners)
	}
}

// pricedAt is of when the prices a waits for are: somebody may have typed them
// then, or they were turned for a split of that day.
func (a *Alert) pricedAt() int64 {
	at := cmp.Or(a.PricedAt, a.UpdatedAt)
	if a.Split != nil {
		at = max(at, a.Split.At)
	}
	return at
}

// touch notes a change of a at now that leaves its conditions as they are.
func (a *Alert) touch(now int64) {
	a.ChangedAt, a.PricedAt, a.UpdatedAt = a.version(), a.pricedAt(), now
}

// priced is whether what c compares with are prices.
func (c *Condition) priced() bool {
	return c.Left.Type == SrcPrice && c.Op != OpMovingUpPct && c.Op != OpMovingDownPct && c.Op != OpMovingPct
}

// divide turns the prices a waits for into those after x, and is whether there
// were any.
func (a *Alert) divide(x Split) bool {
	any := false
	for i := range a.Conditions {
		c := &a.Conditions[i]
		if !c.priced() {
			continue
		}
		for _, o := range []*Operand{c.Right, c.Right2} {
			switch {
			case o == nil:
			case o.Type == SrcValue && o.Value != nil:
				v := x.price(*o.Value)
				o.Value, any = &v, true
			case o.Drawing.priced() && !o.Drawing.standsAfter(x):
				o.Drawing.divide(x)
				o.Drawing.Splits, any = append(o.Drawing.Splits, Lag{Split: x}), true
				o.Drawing.Splits, o.Drawing.Stood = o.Drawing.Splits[max(0, len(o.Drawing.Splits)-maxSplits):], nil
			}
		}
	}
	if any {
		a.Split = &x
	}
	return any
}

// divide turns what was compared last; left is whether the price was still one of before.
func (st *condState) divide(x Split, left bool) {
	if left {
		st.L *= x.Old / x.New
	}
	st.R, st.R2 = st.R*x.Old/x.New, st.R2*x.Old/x.New
}

// priced is whether d has prices of the chart: a moment has none, and an
// anchored VWAP is counted from bars, which are in the shares of today.
func (d *Drawing) priced() bool { return d != nil && d.Shape != ShapeTime && d.Shape != ShapeVWAP }

func (d *Drawing) divide(list ...Split) {
	d.Points = slices.Clone(d.Points)
	for _, x := range list {
		for i := range d.Points {
			d.Points[i].P *= x.Old / x.New
		}
	}
}

// A Lag is a split the prices of an alert's line were turned for by themselves.
// Left is whether the page has marked the line to stay at the prices before it: the
// alert waits there then.
type Lag struct {
	Split
	Left bool `json:"left,omitempty"`
}

// followSplits has d, which has the points of the document now, go on in the shares
// was, the same line of the alert so far, is in. What the page has marked is as it is
// meant to be, for as long as the mark is there. A line without a mark that is stored
// at the new prices is done with those splits, however far it is dragged later.
//
// A line that was put somewhere else by hand is done with its splits, but Undo puts
// it back to where it was, without a mark as before: then it is behind them again.
func (d *Drawing) followSplits(marks any, was *Drawing, now int64) {
	stood := was.Stood
	if stood != nil && (now-stood.At > keepMoves || slices.ContainsFunc(stood.Splits, func(x Split) bool { ok, _ := marked(marks, x); return ok })) {
		stood = nil
	}
	if stood != nil && samePrices(d.Points, stood.Points) {
		back := Drawing{Shape: was.Shape, Points: stood.Points, Splits: slices.Clone(was.Splits)}
		back.divide(stood.Splits...)
		for _, x := range stood.Splits {
			if !slices.ContainsFunc(back.Splits, func(l Lag) bool { return l.Split == x }) {
				back.Splits = append(back.Splits, Lag{Split: x})
			}
		}
		slices.SortStableFunc(back.Splits, func(a, b Lag) int { return cmp.Compare(a.At, b.At) })
		was, stood = &back, nil
	}
	d.Splits, d.Stood = nil, stood
	var open, left []Split
	full := Drawing{Points: was.Points} // was in the newest shares
	for _, x := range was.Splits {
		if x.Left {
			full.divide(x.Split)
		}
		switch ok, stays := marked(marks, x.Split); {
		case !ok:
			open = append(open, x.Split)
		case stays:
			left = append(left, x.Split)
		}
	}
	at := *d
	at.divide(left...)
	behind := at.before(open, full.Points)
	for _, x := range was.Splits {
		ok, stays := marked(marks, x.Split)
		if ok || slices.Contains(behind, x.Split) {
			d.Splits = append(d.Splits, Lag{x.Split, stays})
		}
	}
	d.divide(behind...)
	if len(behind) < len(open) {
		old := Drawing{Points: slices.Clone(was.Points)}
		for _, x := range open {
			old.divide(Split{New: x.Old, Old: x.New})
		}
		d.Stood = &Stood{At: now, Points: old.Points, Splits: open}
	}
}

// A Stood is where the line of the page was while it was behind splits, and which.
type Stood struct {
	At     int64    `json:"at"` // when it was moved from there, Unix seconds
	Points []Anchor `json:"points"`
	Splits []Split  `json:"splits"`
}

// samePrices is whether two lines are at the same prices, but for what is lost in
// dividing them and back.
func samePrices(a, b []Anchor) bool {
	return slices.EqualFunc(a, b, func(x, y Anchor) bool { return math.Abs(x.P-y.P) <= 1e-9*math.Abs(y.P) })
}

// maxSplits is how many splits a drawing can be behind.
const maxSplits = 12

// before are those of list, the last so many, that d as a page has it is still at
// the prices before: divided for them it is nearest to now, where the alert has it.
// A line that was moved to where it belongs by hand is not divided once more.
func (d *Drawing) before(list []Split, now []Anchor) []Split {
	if !d.priced() {
		return nil
	}
	away := func(f float64) (sum float64) {
		for i := range min(len(d.Points), len(now)) {
			if v, w := d.Points[i].P, now[i].P; v > 0 && w > 0 {
				sum += math.Abs(math.Log(v * f / w))
			}
		}
		return sum
	}
	from, least, f := len(list), away(1), 1.0
	for i := len(list) - 1; i >= 0; i-- {
		f *= list[i].Old / list[i].New
		if v := away(f); v < least {
			from, least = i, v
		}
	}
	if from == len(list) {
		return nil
	}
	return list[from:]
}

// standsAfter is whether d has prices of after x already: the page has marked it
// for x, or it was moved since the day of x began, to nearer where x puts it than
// to where it stood. One that was only moved a little is still at the old prices.
func (d *Drawing) standsAfter(x Split) bool {
	if d.Marked != 0 && math.Abs(float64(d.Marked-x.At)) <= sameSplit {
		return true
	}
	i := slices.IndexFunc(d.Moves, func(v Move) bool { return v.At >= x.At })
	if i < 0 {
		return false
	}
	was := Drawing{Shape: d.Shape, Points: d.Moves[i].Points}
	was.divide(x)
	return len(d.before([]Split{x}, was.Points)) == 0
}

// noteMove keeps that d stood at was until now, if its prices are others.
func (d *Drawing) noteMove(was []Anchor, now int64) {
	if !d.priced() || slices.EqualFunc(d.Points, was, func(a, b Anchor) bool { return a.P == b.P }) {
		return
	}
	d.Moves = slices.DeleteFunc(slices.Clone(d.Moves), func(v Move) bool { return v.At < now-keepMoves })
	if n := len(d.Moves); n == 0 || newYorkDate(d.Moves[n-1].At) != newYorkDate(now) {
		d.Moves = append(d.Moves, Move{At: now, Points: slices.Clone(was)})
	}
}

// keepMoves is how long it is known where a drawing stood: longer than a split
// may lie back when its first price comes.
const keepMoves = 10 * 86_400

// sameSplit is how far apart two days of one split may lie, as for paper trading.
const sameSplit = 5 * 86_400

// lastMark is the day of the last split the page has marked a drawing for, 0 for none.
func lastMark(marks any) (last int64) {
	list, _ := marks.([]any)
	for _, m := range list {
		of, _ := m.(map[string]any)
		if at, ok := of["at"].(float64); ok && at > 0 && at < 1e11 {
			last = max(last, int64(at))
		}
	}
	return last
}

// marked is whether the page has marked a drawing for x: then its prices are
// as they are meant to be; left is whether they are those of before.
func marked(marks any, x Split) (ok, left bool) {
	list, _ := marks.([]any)
	for _, m := range list {
		of, _ := m.(map[string]any)
		if at, is := of["at"].(float64); is && math.Abs(at-float64(x.At)) <= sameSplit {
			return true, of["left"] == true
		}
	}
	return false, false
}

// keepSplits has the drawings of in, which a page sent for the alert old, go on in the
// shares old has them in: the page knows them as they are drawn, and a version of a
// drawing it has not stored yet is followed as it will be then. Of a new alert, which
// may be one that comes back, they are in the shares it says.
func keepSplits(in []Condition, old *Alert, now int64) {
	was := map[string]*Drawing{}
	for i := 0; old != nil && i < len(old.Conditions); i++ {
		for _, o := range old.Conditions[i].operands() {
			if d := o.Drawing; d != nil && d.ID != "" {
				was[d.DocID+"/"+d.ID] = d
			}
		}
	}
	for i := range in {
		for _, o := range in[i].operands() {
			d := o.Drawing
			if d == nil {
				continue
			}
			back := *d
			d.Splits, d.Moves, d.Marked, d.Stood = nil, nil, 0, nil
			old := was[d.DocID+"/"+d.ID]
			if old == nil {
				if len(was) == 0 {
					d.putBack(&back, now)
				}
				continue
			}
			d.Moves, d.Marked = slices.Clone(old.Moves), old.Marked
			if d.Mod > old.Mod {
				var left []any
				for _, x := range old.Splits {
					if x.Left {
						left = append(left, map[string]any{"at": float64(x.At), "left": true})
					}
				}
				d.followSplits(left, old, now)
				d.noteMove(old.Points, now)
				continue
			}
			var turned []Split
			for _, x := range old.Splits {
				if !x.Left {
					turned = append(turned, x.Split)
				}
			}
			d.divide(d.before(turned, old.Points)...)
			d.Splits, d.Stood = slices.Clone(old.Splits), old.Stood
		}
	}
}

// oldestSplit is how far back a split may lie that an alert which comes back names.
const oldestSplit = 5 * 366 * 86_400

// putBack takes over what an alert that comes back, by Undo or from a backup, says of
// the splits d is behind; what cannot be so is left out.
func (d *Drawing) putBack(was *Drawing, now int64) {
	if !d.priced() {
		return
	}
	for _, x := range was.Splits {
		f := x.New / x.Old
		if x.New > 0 && x.Old > 0 && f >= 1e-4 && f <= 1e4 && f != 1 && x.At > now-oldestSplit && x.At <= now {
			d.Splits = append(d.Splits, x)
		}
	}
	slices.SortStableFunc(d.Splits, func(a, b Lag) int { return cmp.Compare(a.At, b.At) })
	d.Splits = d.Splits[max(0, len(d.Splits)-maxSplits):]
	for _, v := range was.Moves {
		if v.At > now-keepMoves && v.At <= now && len(v.Points) == len(d.Points) && !slices.ContainsFunc(v.Points, func(p Anchor) bool { return !finite(p.P) }) {
			d.Moves = append(d.Moves, v)
		}
	}
	slices.SortStableFunc(d.Moves, func(a, b Move) int { return cmp.Compare(a.At, b.At) })
	d.Moves = d.Moves[max(0, len(d.Moves)-keepMoves/86_400-1):]
	if was.Marked > 0 && was.Marked <= now {
		d.Marked = was.Marked
	}
}

// price is what one of the old shares is in the new ones, to a hundredth of a cent.
func (x Split) price(v float64) float64 { return math.Round(v*x.Old/x.New*1e4) / 1e4 }

// rounding is more than the prices of a source lose when they are divided.
const rounding = 1e-4

// goOn has r go on from old, how it stood before x was known. What was compared
// with a line of the chart, which nobody has moved, begins anew: the jump of the
// price is no crossing of it.
func (r *runner) goOn(old runState, x Split, price float64) {
	st := r.st
	old.Of, old.since, old.fed = st.Of, time.Time{}, st.fed
	was := old.Last
	for _, c := range old.Conds {
		for _, one := range append([]condState{c}, c.Each...) {
			if was == 0 && one.Init {
				was = one.L // it has had no price of its own yet, and began from the last one
			}
		}
	}
	turned := was > 0 && math.Abs(math.Log(was*x.Old/x.New/price)) < math.Abs(math.Log(was/price)) // else it is a new price already
	if turned {
		for _, v := range []*float64{&old.Last, &old.High, &old.Low} {
			*v *= x.Old / x.New
		}
		if r.onQuote {
			old.At, old.Bar, old.Seen = max(old.At, x.At), 0, false
		} else { // what a source rounds is no new high of the bar it saw last
			old.High, old.Low = old.High*(1+rounding), old.Low*(1-rounding)
		}
	}
	divided := r.a.Split != nil && r.a.Split.At == x.At
	for i := range old.Conds {
		c := &old.Conds[i]
		right := r.a.Conditions[i].Right
		if !divided || right == nil || right.Type != SrcValue && (!right.Drawing.priced() || !slices.Contains(right.Drawing.Splits, Lag{Split: x})) {
			c.Init = !turned && c.Init
			for k := range c.Each {
				c.Each[k].Init = !turned && c.Each[k].Init
			}
			continue
		}
		c.divide(x, turned)
		for k := range c.Each {
			c.Each[k].divide(x, turned)
		}
	}
	*st = old
}

// splitHint tells of the split the prices of a were turned for; not where all it
// waits at are lines that were left at, or taken back to, the prices before.
func (a *Alert) splitHint() *Problem {
	if a.Split == nil || !slices.ContainsFunc(a.Conditions, func(c Condition) bool {
		return slices.ContainsFunc([]*Operand{c.Right, c.Right2}, func(o *Operand) bool {
			switch {
			case o == nil || !c.priced():
				return false
			case o.Type == SrcValue:
				return true
			}
			return o.Drawing.priced() && slices.Contains(o.Drawing.Splits, Lag{Split: *a.Split})
		})
	}) {
		return nil
	}
	num := func(v float64) string { return strconv.FormatFloat(v, 'f', -1, 64) }
	ratio := num(a.Split.New) + ":" + num(a.Split.Old)
	return &Problem{Code: HintSplit, Message: "prices converted for the " + ratio + " split", Zh: "价位已按 " + ratio + " 拆股换算"}
}
