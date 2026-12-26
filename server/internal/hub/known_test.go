package hub

import (
	"context"
	"encoding/json"
	"slices"
	"sync"
	"testing"
	"time"

	"chartwick/internal/alerts"
	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

// played gives the quotes and the bars a test sends, one after the other.
type played struct {
	scripted
	bars chan provider.Bar
}

func (p *played) Stream(ctx context.Context, _, _ string, fn func(provider.Bar, bool, int64)) error {
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case b := <-p.bars:
			fn(b, false, b.T)
			p.taken <- struct{}{}
		}
	}
}

func (p *played) Klines(context.Context, string, string, int64, int) ([]provider.Bar, error) {
	return nil, nil // the feeds are all there is
}

// As a day begins, the feed of a chart sends the bar of the day before once
// more. Its close is not the price of now: an alert that is changed at that
// moment hands every alert on the symbol the price that is known. The clock is
// the test's own: a bar said to be 30 hours old opens, at a weekend, after the
// last close, and then rightly counts as the one of the session to come.
func TestYesterdaysCloseFiresNothingWhenAnAlertIsChanged(t *testing.T) {
	at := func(day, hour, minute int) time.Time { return time.Date(2026, 12, day, hour, minute, 0, 0, time.UTC) }
	for name, c := range map[string]struct {
		symbol    string
		timed     bool      // the source says when a price was traded
		yesterday time.Time // when its bar opens, as the source has it
		now       time.Time
	}{
		"a source without times":           {"SSE:600519", false, at(21, 1, 30), at(22, 1, 31)},
		"a source with times":              {"US:TEST", true, at(21, 14, 30), at(22, 14, 31)},
		"after a weekend, without times":   {"SSE:600519", false, at(18, 1, 30), at(21, 1, 31)},
		"after a weekend":                  {"US:TEST", true, at(18, 14, 30), at(21, 14, 31)},
		"after half a day and a holiday":   {"US:TEST", true, at(24, 14, 30), at(28, 14, 31)},
		"a day that opens at New York's 0": {"US:TEST", true, at(24, 5, 0), at(28, 14, 31)},
		"a day that opens at London's 0":   {"US:TEST", true, at(24, 0, 0), at(28, 14, 31)},
		"on the Saturday after":            {"US:TEST", true, at(24, 14, 30), at(26, 5, 58)},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			clock := func() time.Time { return c.now }
			prov := &played{scripted{quotes: make(chan provider.Ticker), taken: make(chan struct{})}, make(chan provider.Bar)}
			mapper, err := provider.LoadMapper("")
			if err != nil {
				t.Fatal(err)
			}
			store, err := bars.NewStore(prov, bars.Config{Now: clock})
			if err != nil {
				t.Fatal(err)
			}
			m, err := alerts.Open(alerts.Config{DataDir: t.TempDir(), Mapper: mapper, Bars: store, Now: clock})
			if err != nil {
				t.Fatal(err)
			}
			defer m.Close()
			h := New(prov, mapper, store, Config{Alerts: m, ReconnectBase: time.Millisecond, Now: clock})
			defer h.Close()
			h.PinQuotes([]string{c.symbol})
			page := &client{hub: h, send: make(chan []byte, 64), closed: make(chan struct{}), charts: map[string]*clientChart{}, quoteSymbols: map[string]struct{}{c.symbol: {}}, pendingQ: map[string]QuoteItem{}}
			var traded []float64 // what paper trading fills by
			h.ListenQuotes(func(_ string, last float64) { traded = append(traded, last) })
			h.mu.Lock()
			h.clients[page] = struct{}{}
			h.mu.Unlock()

			quote := func(price float64) {
				t.Helper()
				q := provider.Ticker{Symbol: c.symbol, Last: price, Open: 90}
				if c.timed {
					q.At = c.now.UnixMilli()
				}
				select {
				case prov.quotes <- q:
					<-prov.taken
				case <-time.After(10 * time.Second):
					t.Fatal("nobody watches")
				}
			}
			bar := func(b provider.Bar) {
				t.Helper()
				select {
				case prov.bars <- b:
					<-prov.taken
				case <-time.After(10 * time.Second):
					t.Fatal("nobody follows the chart")
				}
			}
			alert := func(tf, trigger string, level float64) alerts.Alert {
				t.Helper()
				a, err := m.Create(alerts.UpsertInput{Symbol: c.symbol, TF: tf, Trigger: trigger, Conditions: []alerts.Condition{{
					Left: alerts.Operand{Type: alerts.SrcPrice}, Op: alerts.OpCrossing, Right: &alerts.Operand{Type: alerts.SrcValue, Value: &level},
				}}})
				if err != nil {
					t.Fatal(err)
				}
				return a
			}
			yesterday := provider.Bar{T: c.yesterday.UnixMilli(), O: 90, H: 91, L: 89, C: 90, V: 1}

			alert("1D", alerts.TriggerBarClose, 1000) // has the bars of the day come
			bar(yesterday)
			time.Sleep(settle + 100*time.Millisecond)
			quote(100)
			ordinary := alert("", alerts.TriggerOnce, 95) // between yesterday's close and the price
			other := alert("", alerts.TriggerOnce, 2000)
			bar(yesterday)
			if _, err := m.Bulk("pause", []string{other.ID}); err != nil {
				t.Fatal(err)
			}
			for _, a := range m.List() {
				if a.ID == ordinary.ID && a.TriggerCount > 0 {
					t.Errorf("fired: %s", m.Log(1)[0].Message)
				}
			}
			h.mu.Lock()
			if q := h.lastQuotes[c.symbol]; q.Last != 100 {
				t.Errorf("%g is kept as the price", q.Last)
			}
			h.mu.Unlock()
			h.flushAllQuotes()
			for len(page.send) > 0 {
				var msg QuotesMsg
				if err := json.Unmarshal(<-page.send, &msg); err != nil {
					t.Fatal(err)
				}
				for _, q := range msg.Quotes {
					if q.Last != 100 {
						t.Errorf("the page is told %g", q.Last)
					}
				}
			}
			if !slices.Equal(traded, []float64{100}) {
				t.Errorf("paper trading heard %v", traded)
			}
		})
	}
}

// The first price after a split waits until somebody has said that it is one.
// The alerts are changed then, and hear the known price once more: that must be
// the new one, though the chart has just sent the old shares' last bar.
func TestASplitWhileTheChartBeginsItsDay(t *testing.T) {
	const symbol = "US:TEST"
	var mu sync.Mutex
	now := time.Date(2027, 1, 26, 15, 0, 0, 0, time.UTC) // ten in New York
	clock := func() time.Time { mu.Lock(); defer mu.Unlock(); return now }
	prov := &played{scripted{quotes: make(chan provider.Ticker), taken: make(chan struct{})}, make(chan provider.Bar)}
	mapper, err := provider.LoadMapper("")
	if err != nil {
		t.Fatal(err)
	}
	store, err := bars.NewStore(prov, bars.Config{Now: clock})
	if err != nil {
		t.Fatal(err)
	}
	asked, answer := make(chan struct{}), make(chan struct{})
	m, err := alerts.Open(alerts.Config{DataDir: t.TempDir(), Mapper: mapper, Bars: store, Now: clock,
		Splits: func(context.Context, string, time.Time) []alerts.Split {
			close(asked)
			<-answer
			return []alerts.Split{{At: time.Date(2027, 1, 27, 5, 0, 0, 0, time.UTC).Unix(), New: 4, Old: 1}}
		}})
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	h := New(prov, mapper, store, Config{Alerts: m, ReconnectBase: time.Millisecond, Now: clock})
	defer h.Close()
	h.PinQuotes([]string{symbol})
	quote := func(price float64) {
		prov.quotes <- provider.Ticker{Symbol: symbol, Last: price, Open: 600}
		<-prov.taken
	}
	quote(600)
	value := func(v float64) *alerts.Operand { return &alerts.Operand{Type: alerts.SrcValue, Value: &v} }
	for _, c := range []alerts.Condition{
		{Op: alerts.OpCrossing, Right: value(660)},
		{Op: alerts.OpExiting, Right: value(560), Right2: value(680)},
		{Op: alerts.OpCrossing, Right: value(9000)},
	} {
		c.Left = alerts.Operand{Type: alerts.SrcPrice}
		in := alerts.UpsertInput{Symbol: symbol, Trigger: alerts.TriggerOnce, Conditions: []alerts.Condition{c}}
		if *c.Right.Value == 9000 { // has the bars of the day come
			in.TF, in.Trigger = "1D", alerts.TriggerBarClose
		}
		if _, err := m.Create(in); err != nil {
			t.Fatal(err)
		}
	}
	old := provider.Bar{T: time.Date(2027, 1, 26, 5, 0, 0, 0, time.UTC).UnixMilli(), O: 600, H: 604, L: 600, C: 604, V: 1}
	prov.bars <- old
	<-prov.taken
	time.Sleep(settle + 100*time.Millisecond)
	quote(604)
	mu.Lock()
	now = now.Add(24*time.Hour + 5*time.Second)
	mu.Unlock()
	quote(151.5)
	<-asked
	prov.bars <- old
	<-prov.taken
	close(answer)

	for end := time.Now().Add(30 * time.Second); ; time.Sleep(5 * time.Millisecond) {
		turned := 0
		for _, a := range m.List() {
			if a.Split != nil {
				turned++
			}
		}
		if turned >= 2 {
			break
		}
		if time.Now().After(end) {
			t.Fatalf("not turned: %+v", m.List())
		}
	}
	// Prices may still wait for the minutes before them: these are behind.
	quote(152)
	quote(171)
	for end := time.Now().Add(30 * time.Second); len(m.Log(10)) < 2; time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("not fired at 171: %+v", m.Log(10))
		}
	}
	for _, e := range m.Log(10) {
		if e.Price != 171 {
			t.Errorf("%s: fired at %g", e.Message, e.Price)
		}
	}
}

// A price of the day before is shown, but nothing happens at it: neither to an
// alert that is there, nor to one that is made while it is all that is known.
func TestAnOutdatedPriceIsNoneForANewAlert(t *testing.T) {
	const symbol = "US:TEST"
	now := time.Date(2027, 1, 26, 15, 0, 0, 0, time.UTC) // Tuesday, ten in New York
	prov := &played{scripted{quotes: make(chan provider.Ticker), taken: make(chan struct{})}, make(chan provider.Bar)}
	mapper, err := provider.LoadMapper("")
	if err != nil {
		t.Fatal(err)
	}
	clock := func() time.Time { return now }
	store, err := bars.NewStore(prov, bars.Config{Now: clock})
	if err != nil {
		t.Fatal(err)
	}
	m, err := alerts.Open(alerts.Config{DataDir: t.TempDir(), Mapper: mapper, Bars: store, Now: clock})
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	h := New(prov, mapper, store, Config{Alerts: m, ReconnectBase: time.Millisecond, Now: clock})
	defer h.Close()
	h.PinQuotes([]string{symbol})
	quote := func(price float64, at time.Time) {
		q := provider.Ticker{Symbol: symbol, Last: price, Open: 100}
		if !at.IsZero() {
			q.At = at.UnixMilli()
		}
		prov.quotes <- q
		<-prov.taken
	}
	above := func(level float64) func() int {
		t.Helper()
		a, err := m.Create(alerts.UpsertInput{Symbol: symbol, Trigger: alerts.TriggerOnce, Conditions: []alerts.Condition{{
			Left: alerts.Operand{Type: alerts.SrcPrice}, Op: alerts.OpGreater, Right: &alerts.Operand{Type: alerts.SrcValue, Value: &level},
		}}})
		if err != nil {
			t.Fatal(err)
		}
		return func() int {
			a, _ := m.Get(a.ID)
			return a.TriggerCount
		}
	}
	there := above(100)
	quote(110, now.Add(-18*time.Hour)) // yesterday's close
	fresh := above(101)
	if there() != 0 || fresh() != 0 {
		t.Fatalf("yesterday's close: the one there fired %d times, the new one %d", there(), fresh())
	}
	list := m.List()
	if hint := list[len(list)-1].Hint; hint != nil {
		t.Errorf("half an hour into the session a price is late: %+v", hint)
	}
	quote(102, now.Add(-time.Second))
	if there() != 1 || fresh() != 1 {
		t.Errorf("a price of now: %d and %d", there(), fresh())
	}
	if another := above(101.5); another() != 1 {
		t.Error("the price of now is where a new one begins")
	}
	quote(103, time.Time{}) // from a source that does not say when
	if another := above(102.5); another() != 1 {
		t.Error("so is one without a time")
	}
}
