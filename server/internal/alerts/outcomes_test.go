package alerts

import (
	"context"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"

	"chartwick/internal/outcome"
	"chartwick/internal/provider"
)

// entry is a firing as the log has it.
func entry(id, alert, symbol string, at time.Time, price float64) LogEntry {
	return LogEntry{ID: id, AlertID: alert, Name: "N " + alert, Type: TypePrice, Symbol: symbol, FiredAt: at.Unix(), Price: price}
}

func (b *bench) logs(list ...LogEntry) {
	b.Manager.mu.Lock()
	defer b.Manager.mu.Unlock()
	for _, e := range list {
		b.write(e)
	}
}

func (b *bench) remembered() []past {
	b.Manager.mu.Lock()
	defer b.Manager.mu.Unlock()
	return append([]past(nil), b.Manager.past...)
}

// outcomes is the report once it is ready.
func (b *bench) outcomes() Outcomes {
	b.t.Helper()
	out := b.Outcomes(context.Background(), 20*time.Second)
	if out.Working {
		b.t.Fatalf("not ready: %+v", out)
	}
	return out
}

// daysBefore are n trading days of New York up to the start, stamped with
// midnight there. Their prices, in the shares of today, go up and down by
// 1 %, and by 5 % up on the day after each of jumps.
func daysBefore(t *testing.T, n int, jumps map[int]bool) []provider.Bar {
	t.Helper()
	zone, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	var days []time.Time
	for d := time.Date(2026, 12, 15, 0, 0, 0, 0, zone); len(days) < n; d = d.AddDate(0, 0, -1) {
		if end := time.UnixMilli(BarEnd("US:SPY", "1D", d.UnixMilli())).In(zone); d.Weekday() != 0 && d.Weekday() != 6 && end.Day() == d.Day() {
			days = append([]time.Time{d}, days...)
		}
	}
	out, price := make([]provider.Bar, n), 100.0
	for i, d := range days {
		open := price
		switch {
		case jumps[i-1]:
			price *= 1.05
		case i%2 == 0:
			price *= 1.01
		default:
			price /= 1.01
		}
		out[i] = provider.Bar{T: d.UnixMilli(), O: open, H: max(open, price), L: min(open, price), C: price}
	}
	return out
}

func closeOf(bar provider.Bar) time.Time {
	return time.UnixMilli(BarEnd("US:SPY", "1D", bar.T))
}

// Twelve firings at the close, each with five percent on the day after; the
// shares were split four for one after the sixth.
func TestReportAcrossASplit(t *testing.T) {
	b := newBench(t)
	jumps := map[int]bool{}
	for k := range 12 {
		jumps[300+10*k] = true
	}
	b.bars = daysBefore(t, 440, jumps)
	split := Split{At: b.bars[355].T / 1000, New: 4, Old: 1}
	again := split // another source has it a day later
	again.At += 86_400
	b.splitting(split, again, Split{At: testStart.Unix() + 86_400, New: 10, Old: 1})
	for k := range 12 {
		day, price := b.bars[300+10*k], b.bars[300+10*k].C
		if k < 6 {
			price *= 4
		}
		b.logs(entry(fmt.Sprint("ev-", k), "al-x", "US:SPY", closeOf(day), price))
	}
	out := b.outcomes()
	if len(out.Rows) != 1 || len(out.Missing) != 0 || out.At != testStart.Unix() {
		t.Fatalf("%+v", out)
	}
	row := out.Rows[0]
	if row.State != RowDeleted || row.Name != "N al-x" || row.Moments != 12 || len(row.Symbols) != 1 || row.Results != nil {
		t.Errorf("%+v", row)
	}
	day := row.Spans["day"]
	if day.Scored != 12 || day.Groups != 12 || day.Up != 12 || day.BadMark != 0 || day.Verdict != outcome.StandsOut ||
		math.Abs(day.Typical-0.05) > 1e-9 || math.Abs(day.UsualSize-0.01) > 2e-4 {
		t.Errorf("after a day: %+v", day)
	}
	if week := row.Spans["week"]; week.Scored != 12 || week.Groups != 12 {
		t.Errorf("after a week: %+v", week)
	}
	// Ten days lie between two, so two of three overlap.
	if month := row.Spans["month"]; month.Scored+month.Overlap != 12 || month.Scored != 4 || month.Verdict != outcome.TooEarly {
		t.Errorf("after a month: %+v", month)
	}
	one, err := b.OutcomesOf(context.Background(), time.Second, "al-x", 0)
	if err != nil || len(one.Rows) != 1 || len(one.Rows[0].Results["day"]) != 12 {
		t.Fatalf("%+v, %v", one, err)
	}
	if r := one.Rows[0].Results["day"][11]; r.ID != "ev-0" || r.Status != outcome.Scored || math.Abs(*r.Move-0.05) > 1e-9 || r.Until != closeOf(b.bars[301]).Unix() {
		t.Errorf("the first one: %+v", r)
	}
	if _, err := b.OutcomesOf(context.Background(), time.Second, "al-x", 5); !errors.Is(err, ErrNotFound) {
		t.Errorf("another version: %v", err)
	}

	// Were the split not known, the six before it would not fit to the bars.
	b.splitting()
	b.setClock(testStart.Add(2 * time.Hour))
	if day := b.outcomes().Rows[0].Spans["day"]; day.Scored != 6 || day.BadMark != 6 {
		t.Errorf("without the split: %+v", day)
	}
}

// What the log has dropped stays in the report, also after a start; what is
// deleted from the log goes.
func TestReportOutlivesTheLog(t *testing.T) {
	b := newBench(t)
	b.bars = daysBefore(t, 440, nil)
	b.Manager.maxLog = 3
	at := func(i int) time.Time { return closeOf(b.bars[i]) }
	for i := range 10 {
		id := "al-a"
		if i%2 == 1 {
			id = "al-b"
		}
		b.logs(entry(fmt.Sprint("ev-", i), id, "US:SPY", at(300+i), b.bars[300+i].C))
	}
	b.reopen()
	if n, m := len(b.Log(0)), len(b.remembered()); n != 3 || m != 10 {
		t.Fatalf("%d in the log, %d remembered", n, m)
	}
	if out := b.outcomes(); len(out.Rows) != 2 || out.Rows[0].AlertID != "al-b" || out.Rows[0].Moments != 5 {
		t.Errorf("%+v", out)
	}
	// One entry, then all of an alert, of which the log has one.
	if n, err := b.DeleteLog([]string{"ev-9"}, LogQuery{}); n != 1 || err != nil || len(b.remembered()) != 9 {
		t.Errorf("%d, %v, %d left", n, err, len(b.remembered()))
	}
	if out := b.Outcomes(context.Background(), 0); len(out.Rows) != 0 || !out.Working {
		t.Errorf("what was deleted may still be there: %+v", out)
	}
	if n, err := b.DeleteLog(nil, LogQuery{AlertID: "al-a"}); n != 1 || err != nil || len(b.remembered()) != 4 {
		t.Errorf("%d, %v, %d left", n, err, len(b.remembered()))
	}
	if out := b.outcomes(); len(out.Rows) != 1 || out.Rows[0].Moments != 4 {
		t.Errorf("%+v", out)
	}
	if _, err := b.DeleteLog(nil, LogQuery{Webhook: webhookOK}); err != nil || len(b.remembered()) != 4 {
		t.Errorf("%v, %d left", err, len(b.remembered())) // what came of a webhook only the log knows
	}
	if n, err := b.DeleteLog(nil, LogQuery{Text: "n al-b"}); n != 1 || err != nil || len(b.remembered()) != 0 {
		t.Errorf("%d, %v, %d left", n, err, len(b.remembered()))
	}
	b.reopen()
	if out := b.outcomes(); len(out.Rows) != 0 || len(b.remembered()) != 0 {
		t.Errorf("%+v", out)
	}
}

// Only one of a row of firings is kept, problems and what has no price are none.
func TestWhatIsRemembered(t *testing.T) {
	b := newBench(t)
	at := testStart.Add(-48 * time.Hour)
	for i := range 600 { // ten hours
		b.logs(entry(fmt.Sprint("ev-", i), "al-a", "BTCUSDT", at.Add(time.Duration(i)*time.Minute), 100))
	}
	b.logs(entry("ev-eth", "al-a", "ETHUSDT", at, 100), entry("ev-none", "al-a", "ETHUSDT", at.Add(9*time.Hour), 0))
	failed := entry("ev-bad", "al-a", "ETHUSDT", at.Add(9*time.Hour), 100)
	failed.Problem = &Problem{Code: ErrScript}
	late := entry("ev-late", "al-a", "ETHUSDT", at.Add(20*time.Hour), 100)
	late.DueAt = at.Add(10 * time.Hour).Unix()
	timed := entry("ev-time", "al-t", "ETHUSDT", at.Add(20*time.Hour), 100)
	timed.Type, timed.DueAt = TypeTime, late.DueAt
	b.logs(failed, late, timed)
	var got []string
	for _, x := range b.remembered() {
		got = append(got, fmt.Sprint(x.ID, " ", (x.At-at.Unix())/3600))
	}
	if want := "[ev-0 0 ev-eth 0 ev-180 3 ev-360 6 ev-540 9 ev-late 10 ev-time 20]"; fmt.Sprint(got) != want {
		t.Errorf("%v, not %s", got, want)
	}
	// The next one stands for it then.
	if _, err := b.DeleteLog([]string{"ev-0"}, LogQuery{}); err != nil {
		t.Fatal(err)
	}
	if x := b.remembered()[1]; x.ID != "ev-1" {
		t.Errorf("%+v", x)
	}
	b.Manager.mu.Lock()
	b.maxPast = 4
	b.Manager.mu.Unlock()
	b.logs(entry("ev-new", "al-n", "BTCUSDT", testStart, 100), entry("ev-old", "al-o", "BTCUSDT", at.Add(-time.Hour), 100))
	if list := b.remembered(); len(list) > 7 || list[len(list)-1].ID != "ev-new" || list[0].ID == "ev-old" {
		t.Errorf("%+v", list)
	}
}

// A log from before there was a report, and a file that cannot be read.
func TestReportBeginsWithTheLog(t *testing.T) {
	b := newBench(t)
	a := b.create(on("BTCUSDT", "", TriggerEvery, cond(OpGreater, 5)))
	b.logs(entry("ev-0", a.ID, "BTCUSDT", testStart.Add(-50*time.Hour), 100), entry("ev-1", a.ID, "BTCUSDT", testStart.Add(time.Hour), 100))
	b.Close()
	path := filepath.Join(b.dir, pastName)
	if err := os.WriteFile(path, []byte(`{"version":9,"moments":[{"id":"ev-x"}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	b.open()
	list := b.remembered()
	if len(list) != 2 || list[0].Since != 0 || list[1].Since != a.UpdatedAt {
		t.Errorf("%+v", list)
	}
	if kept := read(t, b.dir, pastBackup); string(kept[:12]) != `{"version":9` {
		t.Errorf("the copy is %s", kept)
	}
	b.Close()
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	b.open()
	if n := len(b.remembered()); n != 2 {
		t.Errorf("%d remembered", n)
	}
}

// An alert that waits for something else is another one; a new name, a pause or
// a split make no difference.
func TestVersionsOfAnAlert(t *testing.T) {
	b, l := waits(t)
	b.bars = nil
	b.splitting(fourForOne())
	a := b.create(on("US:SPY", "", TriggerEvery, cond(OpCrossing, 510)))
	b.goes("US:SPY", 0, 500, 5, 511, splitOpen, 126)
	b.settled()
	l.want(t, "one before, one after", 2)
	b.later.Store(splitOpen + 60)
	for _, raw := range []string{`{"name":"x"}`, `{"enabled":false}`, `{"enabled":true}`} {
		if _, err := b.Patch(a.ID, []byte(raw)); err != nil {
			t.Fatal(err)
		}
	}
	b.reopen()
	if got := b.get(a.ID); got.version() != a.version() || values(got)[0] != 127.5 {
		t.Errorf("since %d, not %d: %v", got.version(), a.version(), values(got))
	}
	rows := b.outcomes().Rows
	if len(rows) != 1 || rows[0].State != RowCurrent || rows[0].Name != "x" || rows[0].Since != a.version() {
		t.Fatalf("%+v", rows)
	}
	if _, err := b.Patch(a.ID, []byte(`{"conditions":[{"left":{"type":"price"},"op":"crossing","right":{"type":"value","value":128}}]}`)); err != nil {
		t.Fatal(err)
	}
	if r := b.outcomes().Rows[0]; r.State != RowChanged || r.Since != a.version() {
		t.Errorf("%+v", r)
	}
	if err := b.Delete(a.ID); err != nil {
		t.Fatal(err)
	}
	if r := b.outcomes().Rows[0]; r.State != RowDeleted {
		t.Errorf("%+v", r)
	}
}

// A symbol without bars is named, tried again soon, and holds nobody up.
func TestReportWithoutBars(t *testing.T) {
	b := newBench(t)
	days := daysBefore(t, 400, nil)
	b.bars = days
	down := true
	b.hold = func(_ context.Context, symbol string) error {
		if down && symbol == "US:AAPL" {
			return errors.New("refused")
		}
		return nil
	}
	b.logs(entry("ev-0", "al-a", "US:AAPL", closeOf(days[350]), days[350].C), entry("ev-1", "al-a", "US:SPY", closeOf(days[350]), days[350].C))
	out := b.outcomes()
	if day := out.Rows[0].Spans["day"]; fmt.Sprint(out.Missing) != "[US:AAPL]" || day.Scored != 1 || day.NoDays != 1 || out.Done != 2 || out.Of != 2 {
		t.Errorf("%+v", out)
	}
	down = false
	b.setClock(testStart.Add(reportMissing + time.Second))
	if out = b.outcomes(); len(out.Missing) != 0 || out.Rows[0].Spans["day"].Scored != 2 || out.Rows[0].Spans["day"].Groups != 1 {
		t.Errorf("%+v", out)
	}

	// Somebody who cannot wait is told so, and a stop waits for no source.
	b.setClock(testStart.Add(3 * time.Hour))
	b.silent = "US:QQQ"
	b.logs(entry("ev-2", "al-a", "US:QQQ", closeOf(days[350]), 100))
	if out := b.Outcomes(context.Background(), 10*time.Millisecond); !out.Working || len(out.Rows) != 1 || out.Rows[0].Moments != 2 {
		t.Errorf("%+v", out)
	}
	began := time.Now()
	b.Close()
	if took := time.Since(began); took > 5*time.Second {
		t.Errorf("it took %v to stop", took)
	}
	b.open()
}

func TestSessions(t *testing.T) {
	at := func(s string) int64 {
		x, err := time.Parse(time.RFC3339, s)
		if err != nil {
			t.Fatal(err)
		}
		return x.UnixMilli()
	}
	for _, c := range []struct{ symbol, stamp, start, end string }{
		{"US:SPY", "2026-12-16T05:00:00Z", "2026-12-16T14:30:00Z", "2026-12-16T21:00:00Z"}, // midnight there
		{"US:SPY", "2026-12-16T14:30:00Z", "2026-12-16T14:30:00Z", "2026-12-16T21:00:00Z"},
		{"US:SPY", "2026-11-27T05:00:00Z", "2026-11-27T14:30:00Z", "2026-11-27T18:00:00Z"}, // a short day
		{"HKEX:00700", "2026-12-15T16:00:00Z", "2026-12-16T01:30:00Z", "2026-12-16T08:00:00Z"},
		{"HKEX:00700", "2026-12-16T01:30:00Z", "2026-12-16T01:30:00Z", "2026-12-16T08:00:00Z"},
		{"CME:NQ", "2026-12-16T05:00:00Z", "2026-12-15T23:00:00Z", "2026-12-16T22:00:00Z"},
		{"CME:NQ", "2026-12-15T23:00:00Z", "2026-12-15T23:00:00Z", "2026-12-16T22:00:00Z"},
		{"BTCUSDT", "2026-12-16T00:00:00Z", "2026-12-16T00:00:00Z", "2026-12-17T00:00:00Z"},
	} {
		if start, end := sessionOf(c.symbol)(at(c.stamp)); start != at(c.start) || end != at(c.end) {
			t.Errorf("%s stamped %s: %v to %v", c.symbol, c.stamp, time.UnixMilli(start).UTC(), time.UnixMilli(end).UTC())
		}
	}
}
