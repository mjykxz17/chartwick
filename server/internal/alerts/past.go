package alerts

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"reflect"
	"slices"
)

// The report on what prices did after alerts needs to know more firings than
// the log keeps, but little of each: those are the moments, in a file of their
// own. The log is the source of them. What is in it and not among them is added
// at the start, so the first start with this file has all of the log, and a file
// that is lost has that much again.

const (
	pastName    = "alerts_past.json"
	pastBackup  = "alerts_past.bad.json"
	pastVersion = 1
	maxPast     = 10_000
	// apart is how long after one moment the next of the same alert on the same
	// symbol is kept, in seconds: an alert that fires each minute would push out
	// all others. Less than the shortest time from an opening to the close, so
	// that it only leaves out what is still being measured for the one before.
	apart = 3 * 3600
)

// past is what is kept of a firing.
type past struct {
	ID      string  `json:"id"` // of the log entry
	AlertID string  `json:"alert"`
	Name    string  `json:"name,omitempty"`
	Type    string  `json:"type"`
	Symbol  string  `json:"symbol"`
	TF      string  `json:"tf,omitempty"`
	At      int64   `json:"at"` // when the price was the one below
	Fired   int64   `json:"fired"`
	Price   float64 `json:"price"`           // in the shares of then
	Since   int64   `json:"since,omitempty"` // LogEntry.Since
}

type pastFile struct {
	Version int    `json:"version"`
	Moments []past `json:"moments"`
}

// version tells an alert from what it was before somebody changed what it waits
// for: since when it is as it is. A split, another name or a line that was
// dragged on the chart leave it the same.
func (a *Alert) version() int64 {
	switch {
	case a.ChangedAt > 0:
		return a.ChangedAt
	case a.PricedAt > 0:
		return a.PricedAt
	}
	return a.UpdatedAt
}

// sameRule is whether a waits for what b does, looking at the same bars.
func (a *Alert) sameRule(b *Alert) bool {
	return a.Symbol == b.Symbol && a.Watchlist == b.Watchlist && a.TF == b.TF && a.Session == b.Session && a.Adj == b.Adj &&
		reflect.DeepEqual(withoutMods(a.Conditions), withoutMods(b.Conditions))
}

// follows sets since when a, which takes the place of was, is as it is.
func (a *Alert) follows(was *Alert) {
	a.ChangedAt = a.UpdatedAt
	if a.sameRule(was) {
		a.ChangedAt = was.version()
	}
}

// pastOf is what is kept of e, false for what was no firing at a price.
func (m *Manager) pastOf(e *LogEntry) (past, bool) {
	if e.Problem != nil || e.ID == "" || e.AlertID == "" || e.Symbol == "" || !(e.Price > 0) {
		return past{}, false
	}
	x := past{ID: e.ID, AlertID: e.AlertID, Name: e.Name, Type: e.Type, Symbol: e.Symbol, TF: e.TF, At: e.FiredAt, Fired: e.FiredAt, Price: e.Price, Since: e.Since}
	if e.DueAt > 0 && e.Type != TypeTime { // its price is of then; that of a time is of when it was told
		x.At = e.DueAt
	}
	if i := m.index(e.AlertID); x.Since == 0 && i >= 0 && m.alerts[i].version() <= e.FiredAt {
		x.Since = m.alerts[i].version() // an entry from before it was written down
	}
	return x, true
}

// remember keeps the moment of e in its place by time, unless it is there or
// another stands for it. The caller holds m.mu, or is alone.
func (m *Manager) remember(e *LogEntry) {
	x, ok := m.pastOf(e)
	if !ok {
		return
	}
	at, _ := slices.BinarySearchFunc(m.past, x.At, func(b past, t int64) int {
		if b.At <= t {
			return -1
		}
		return 1
	})
	for i := at - 1; i >= 0 && m.past[i].At > x.At-apart; i-- {
		if b := &m.past[i]; b.ID == x.ID || b.AlertID == x.AlertID && b.Symbol == x.Symbol && b.Since == x.Since {
			return
		}
	}
	if len(m.past) >= m.maxPast {
		if at == 0 {
			return
		}
		m.past = slices.Delete(m.past, 0, 1)
		at--
	}
	m.past = slices.Insert(m.past, at, x)
	m.pastRev++
	m.dirtyPast = true
}

// rememberLog does so for all of the log.
func (m *Manager) rememberLog() {
	for i := len(m.log) - 1; i >= 0; i-- {
		m.remember(&m.log[i])
	}
}

// forgetPast takes out those of the entries that are gone from the log, and
// those q picks that are older than it if there is a q. The log is what is left of
// it by now. The caller holds m.mu.
func (m *Manager) forgetPast(gone map[string]bool, q *LogQuery) {
	n := len(m.past)
	here := map[string]bool{}
	var w words
	if q != nil {
		w = wordsOf(q.Text)
		for i := range m.log {
			here[m.log[i].ID] = true
		}
	}
	m.past = slices.DeleteFunc(m.past, func(x past) bool {
		if gone[x.ID] {
			return true
		}
		if q == nil || here[x.ID] {
			return false
		}
		e := LogEntry{AlertID: x.AlertID, Symbol: x.Symbol, TF: x.TF, Type: x.Type, FiredAt: x.Fired}
		return q.match(&e) && w.in(x.Name, x.Symbol)
	})
	if len(m.past) == n {
		return
	}
	m.pastRev++
	m.pastCut++
	m.dirtyPast = true
	m.rememberLog() // one that is gone may have stood for others
}

// loadPast reads them and adds what only the log has.
func (m *Manager) loadPast() error {
	raw, err := os.ReadFile(m.path(pastName))
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("read %s: %w", pastName, err)
	}
	if err == nil {
		var f pastFile
		if err := json.Unmarshal(raw, &f); err != nil || f.Version != pastVersion {
			// The alerts do not need it. It is not written over without a copy.
			if err := backup(m.path(pastBackup), raw); err != nil {
				return err
			}
			log.Printf("alerts: %s cannot be read (version %d, %v), the report begins anew with the log", pastName, f.Version, err)
			f.Moments = nil
		}
		m.past = f.Moments
		slices.SortStableFunc(m.past, func(a, b past) int { return cmp.Compare(a.At, b.At) })
		m.past = m.past[max(0, len(m.past)-m.maxPast):]
	}
	m.rememberLog()
	return nil
}

func (m *Manager) encodePast() ([]byte, error) {
	return json.Marshal(pastFile{Version: pastVersion, Moments: m.past})
}

func (m *Manager) writePast() error {
	b, err := m.encodePast()
	if err != nil {
		return err
	}
	return m.writeFile(m.path(pastName), b)
}
