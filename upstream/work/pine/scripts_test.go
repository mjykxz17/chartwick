package pine

import (
	"context"
	"math"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"candle/market"
)

// The scripts of testdata/scripts are of the kinds people write. Each reckons
// what it can a second way and logs "FAIL …" where the two differ.

// walks are bars of a minute around the clock for 40 days, by the symbol's name.
// A run asks for several at a time.
type walks struct {
	mu   sync.Mutex
	bars map[string][]market.Bar
}

func newWalks() *walks { return &walks{bars: map[string][]market.Bar{}} }

func (w *walks) of(symbol string) []market.Bar {
	name := symbol[strings.LastIndexByte(symbol, ':')+1:]
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.bars[name] != nil {
		return w.bars[name]
	}
	seed := 0.0
	for _, r := range name {
		seed += float64(r)
	}
	start := time.Date(2026, 1, 5, 0, 0, 0, 0, time.UTC).UnixMilli()
	p := 100 + math.Mod(seed, 50)
	out := make([]market.Bar, 40*1440)
	for i := range out {
		x := float64(i)
		c := p * (1 + 0.0009*math.Sin(x*0.37+seed) + 0.0007*math.Cos(x*0.0113+seed) + 0.0004*math.Sin(x*x*0.001))
		c = math.Round(c*100) / 100
		out[i] = market.Bar{T: start + int64(i)*60_000, O: p, C: c, H: max(p, c) + 0.02, L: min(p, c) - 0.03, V: 10 + math.Mod(x, 7)}
		p = c
	}
	w.bars[name] = out
	return out
}

func (w *walks) Bars(_ context.Context, symbol, tf string, from, to int64, _ BarOptions) ([]market.Bar, SymbolInfo, error) {
	if strings.Contains(symbol, "NONE") {
		return nil, SymbolInfo{}, ErrNoSymbol
	}
	var out []market.Bar
	for _, b := range AggregateBars(w.of(symbol), tf, Env{Loc: time.UTC, Period: "1", IntervalMs: 60_000}) {
		if b.T >= from && b.T < to {
			out = append(out, b)
		}
	}
	return out, SymbolInfo{Currency: "USD", Type: "crypto", Timezone: "Etc/UTC", Description: symbol}, nil
}

func (*walks) Values(context.Context, ValueQuery) ([]Value, error) { return nil, ErrNoSource }

// script reads one of testdata/scripts, with the functions that check.
func script(t *testing.T, file string) *Script {
	t.Helper()
	read := func(name string) string {
		b, err := os.ReadFile(filepath.Join("testdata/scripts", name))
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	src := strings.Replace(read(file), "// check\n", read("lib/check.txt"), 1)
	s, err := CompileWith(src, Options{Resolve: func(_, name string, _ int) (string, error) { return read("lib/" + name + ".pine"), nil }})
	if err != nil {
		for _, e := range Errors(err) {
			t.Errorf("%d:%d %s", e.Line, e.Col, e.Msg)
		}
		t.FailNow()
	}
	return s
}

func scriptEnv() Env {
	return Env{IntervalMs: 3_600_000, Period: "60", Ticker: "TEST:AAA", Loc: time.UTC, Tick: 0.01, LastClosed: true,
		Info: &SymbolInfo{Currency: "USD", Type: "crypto", Description: "Test"}, DayOf: func(t int64) int64 { return t / dayMs * dayMs }}
}

func sound(t *testing.T, m *Machine) {
	t.Helper()
	if m.Err != nil {
		t.Fatal(m.Err)
	}
	said := 0
	for _, l := range m.Logs {
		if strings.HasPrefix(l.Msg, "FAIL") {
			if said++; said <= 5 {
				t.Errorf("bar %d: %s", l.Bar, l.Msg)
			}
		}
	}
}

func TestScriptsOfEveryKind(t *testing.T) {
	files, _ := filepath.Glob("testdata/scripts/*.pine")
	if len(files) < 20 {
		t.Fatalf("%d scripts", len(files))
	}
	w := newWalks()
	bars := AggregateBars(w.of("AAA"), "60", Env{Loc: time.UTC, Period: "1", IntervalMs: 60_000})[:300]
	for _, f := range files {
		t.Run(filepath.Base(f), func(t *testing.T) {
			s := script(t, filepath.Base(f))
			m := s.RunData(context.Background(), nil, bars, nil, 0, scriptEnv(), Requests{Data: w})
			sound(t, m)
			drawn := false
			for i := range s.Plots {
				for _, v := range m.Plots[i] {
					drawn = drawn || !math.IsNaN(v)
				}
			}
			if !drawn {
				t.Error("nothing but na is plotted")
			}
			if s.IsStrategy && (m.Strategy == nil || len(m.Strategy.Trades) == 0) {
				t.Error("no trade")
			}
		})
	}
}

// A varip variable goes on through the ticks of a bar, a var one starts each
// of them from the bar before.
func TestVaripThroughLiveTicks(t *testing.T) {
	s := script(t, "07_varip.pine")
	w := newWalks()
	bars := AggregateBars(w.of("AAA"), "60", Env{Loc: time.UTC, Period: "1", IntervalMs: 60_000})[:50]
	env := scriptEnv()
	env.LastClosed = false
	var m *Machine
	live := bars[49]
	for tick := 1; tick <= 4; tick++ {
		b := live
		b.V = live.V * float64(tick) / 4
		list := append(bars[:49:49], b)
		m = s.RunData(context.Background(), m, list, nil, 0, env, Requests{Data: w})
		sound(t, m)
		if got := m.Plots[0][49]; got != float64(tick) {
			t.Errorf("tick %d: counted %v", tick, got)
		}
		if got := m.Plots[1][49]; live.C > live.O && math.Abs(got-b.V) > 1e-9 {
			t.Errorf("tick %d: bought %v of %v", tick, got, b.V)
		}
	}
}
