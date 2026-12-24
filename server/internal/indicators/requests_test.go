package indicators

import (
	"context"
	"math"
	"strings"
	"sync"
	"testing"
	"time"

	"candle/pine"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

// markets gives each symbol bars of its own at any size: open and close are
// the hours since 2026 began, by a factor for the symbol.
type markets struct {
	fakeProvider
	factor map[string]float64
	now    int64
	mu     sync.Mutex
	asked  []string
	late   bool // prices adjusted for splits alone have no bar of today yet
}

func (m *markets) Klines(_ context.Context, symbol, interval string, end int64, limit int) ([]provider.Bar, error) {
	m.mu.Lock()
	m.asked = append(m.asked, symbol+" "+interval)
	m.mu.Unlock()
	f, ok := m.factor[symbol]
	if !ok {
		return nil, provider.ErrSymbol
	}
	size := provider.IntervalMs(interval)
	if end == 0 || end > m.now {
		end = m.now
	}
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC).UnixMilli()
	var out []provider.Bar
	for t := max(end/size*size-int64(limit-1)*size, start); t <= end; t += size {
		at := func(t int64) float64 { return f * (1000 + float64(min(t, m.now)-start)/3_600_000) }
		if m.late && provider.SplitsOnly(symbol+" "+interval) && t+size > m.now {
			break
		}
		opens := t
		if size == 86_400_000 && strings.HasPrefix(symbol, "US:") { // a stock's day opens in the morning
			opens = provider.DayStart(symbol, "1d")(t + size/2)
		}
		out = append(out, provider.Bar{T: opens, O: at(t), H: at(t + size), L: at(t), C: at(t + size), V: float64(size) / 60_000})
	}
	return out, nil
}

func marketEngine(t *testing.T, now time.Time) (*Engine, *markets) {
	t.Helper()
	m := &markets{factor: map[string]float64{"BTCUSDT": 1, "ETHUSDT": 0.1}, now: now.UnixMilli()}
	clock := func() time.Time { return now }
	store, err := bars.NewStore(m, bars.Config{Now: clock})
	if err != nil {
		t.Fatal(err)
	}
	mapper, _ := provider.LoadMapper("")
	return NewEngine(store, mapper, nil, Config{Now: clock}), m
}

func plotsOf(t *testing.T, eng *Engine, req RunRequest) *RunResult {
	t.Helper()
	res, serr, err := eng.Run(context.Background(), req)
	if serr != nil || err != nil {
		t.Fatalf("%v %v", serr, err)
	}
	return res
}

func TestScriptsReachOtherBars(t *testing.T) {
	now := time.Date(2026, 1, 20, 10, 30, 0, 0, time.UTC)
	eng, m := marketEngine(t, now)
	src := `//@version=6
indicator("x")
other = input.symbol("BINANCE:ETHUSDT", "Other")
tf = input.timeframe("240", "Interval")
plot(request.security(other, timeframe.period, close), "same")
plot(request.security(other, tf, close), "longer")
plot(array.size(request.security_lower_tf(syminfo.tickerid, "15", close)), "parts")
plot(request.security("NOPE:NOPE", timeframe.period, close, ignore_invalid_symbol = true), "none")
plot(request.dividends(syminfo.tickerid), "paid")
plot(syminfo.type == "crypto" and syminfo.currency == "USDT" and syminfo.basecurrency == "BTC" ? 1 : 0, "info")
`
	req := RunRequest{Symbol: "BTCUSDT", TF: "1h", Source: src, Limit: 100}
	res := plotsOf(t, eng, req)
	last := func(res *RunResult, name string, back int) float64 {
		for _, p := range res.Plots {
			if p.Title == name {
				return p.Values[len(p.Values)-1-back]
			}
		}
		t.Fatalf("no plot %q", name)
		return 0
	}
	hours := now.Sub(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)).Hours() // 466.5
	check := func(name string, got, want float64) {
		t.Helper()
		if got-want > 1e-6 || want-got > 1e-6 || got != got {
			t.Errorf("%s: %v, want %v", name, got, want)
		}
	}
	check("the newest bar", last(res, "same", 0), 0.1*(1000+hours))
	check("the one before", last(res, "same", 1), 0.1*(1000+466))
	check("4 hours, going on", last(res, "longer", 0), 0.1*(1000+hours)) // from 8:00
	check("4 hours, done", last(res, "longer", 3), 0.1*(1000+464))       // the bar of 7:00 ends with it
	check("4 hours, the one before", last(res, "longer", 2), 0.1*(1000+464))
	check("quarters of an hour", last(res, "parts", 1), 4)
	check("quarters so far", last(res, "parts", 0), 3) // 10:00, 10:15, 10:30
	check("what the market is", last(res, "info", 0), 1)
	for _, name := range []string{"none", "paid"} {
		if v := last(res, name, 0); v == v {
			t.Errorf("%s: %v, want na", name, v)
		}
	}

	// Other text in the inputs.
	req.Inputs = map[string]any{"Other": "BTCUSDT", "Interval": "120"}
	changed := plotsOf(t, eng, req)
	if changed.Inputs[0].Value != "BTCUSDT" || changed.Inputs[0].Default != "BINANCE:ETHUSDT" || changed.Inputs[1].Value != "120" {
		t.Errorf("inputs %+v", changed.Inputs)
	}
	check("another symbol", last(changed, "same", 1), 1000+466)
	check("another interval", last(changed, "longer", 1), 1000+466)

	// In replay the bar of 4 hours that goes on then is not known.
	at := time.Date(2026, 1, 15, 13, 0, 0, 0, time.UTC) // hour 349, in the bar from hour 348
	replay := RunRequest{Symbol: "BTCUSDT", TF: "1h", Source: src, Limit: 100, To: at.Unix()}
	res = plotsOf(t, eng, replay)
	check("replay, the last bar", last(res, "same", 0), 0.1*(1000+350))
	check("replay, 4 hours", last(res, "longer", 0), 0.1*(1000+348))
	check("replay, quarters", last(res, "parts", 0), 4)

	// A symbol there is none of stops the script unless it says otherwise.
	_, serr, err := eng.Run(context.Background(), RunRequest{Symbol: "BTCUSDT", TF: "1h", Source: "//@version=6\nindicator(\"x\")\nplot(request.security(\"NOPE:NOPE\", \"D\", close))"})
	if err != nil || serr == nil || !strings.Contains(serr.Message, "NOPE") {
		t.Errorf("%v %v", serr, err)
	}
	// What was fetched is counted and is not fetched again.
	if eng.CacheBytes() < 100*56*2 {
		t.Errorf("%d bytes", eng.CacheBytes())
	}
	m.asked = nil
	plotsOf(t, eng, RunRequest{Symbol: "BTCUSDT", TF: "1h", Source: src + "\n", Limit: 100})
	for _, q := range m.asked {
		if !strings.HasPrefix(q, "NOPE") {
			t.Errorf("asked again for %s", q)
		}
	}
}

func TestSymbolInfoForScripts(t *testing.T) {
	aapl, wide := symbolInfo("US:AAPL", "5m"), symbolInfo("US:AAPL", "5m+eth")
	if aapl.Type != "stock" || aapl.Currency != "USD" || aapl.Timezone != "America/New_York" || aapl.Hours != "0930-1600" || aapl.Session != "" || wide.Session != "extended" {
		t.Errorf("%+v %+v", aapl, wide)
	}
	for symbol, want := range map[string]string{"US:AAPL": pine.CalendarUS, "TVC:SPX": pine.CalendarUS, "CBOE:VIX": pine.CalendarUS,
		"CME:ES": "", "TVC:NI225": "", "TVC:UKX": "", "TVC:DXY": "", "HKEX:00700": "", "FX:EURUSD": "", "BTCUSDT": ""} {
		if got := symbolInfo(symbol, "1d").Calendar; got != want {
			t.Errorf("%s keeps the calendar %q, want %q", symbol, got, want)
		}
	}
	eng, m := marketEngine(t, time.Date(2026, 3, 20, 20, 0, 0, 0, time.UTC))
	m.factor = map[string]float64{"US:AAPL": 1, "US:XYZ": 1, "BTCUSDT": 1}
	eng.about = func(symbol string) About {
		return map[string]About{"US:XYZ": {"Xyz Inc.", "Energy", "Oil", 3e9}}[symbol]
	}
	src := `//@version=6
indicator("x")
plot(syminfo.shares_outstanding_total / 1e9, "shares")
plot(syminfo.sector == "Energy" and syminfo.industry == "Oil" and syminfo.description == "Xyz Inc." ? 1 : 0, "words")
plot(request.security("US:XYZ", "1D", syminfo.shares_outstanding_total / 1e9), "of another")
`
	for symbol, want := range map[string][]float64{"US:XYZ": {3, 1, 3}, "BTCUSDT": {math.NaN(), 0, 3}} {
		res := plotsOf(t, eng, RunRequest{Symbol: symbol, TF: "1D", Source: src, Limit: 9})
		for i, p := range res.Plots {
			if got := p.Values[len(p.Values)-1]; got != want[i] && !(got != got && want[i] != want[i]) {
				t.Errorf("%s, %s: %v, want %v", symbol, p.Title, got, want[i])
			}
		}
	}
	if es := symbolInfo("CME:ES", "5m"); es.Type != "futures" || es.MinTick != 0.25 || es.Hours != "" {
		t.Errorf("%+v", es)
	}
}
