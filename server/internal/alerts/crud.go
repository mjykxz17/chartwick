package alerts

import (
	"encoding/json"
	"reflect"
	"slices"
	"strings"
	"time"
)

// view is a as replies show it, with its status. The caller holds m.mu.
func (m *Manager) view(a *Alert) Alert {
	out := a.clone()
	out.Type = a.typeOf()
	out.Status, out.Error, out.Symbols = m.status(a)
	out.Now = m.standing(a)
	if out.Status == StatusActive && a.company() != nil {
		_, _, out.Hint, _ = m.companyStatus(a)
	}
	if out.Hint == nil {
		out.Hint = m.sessionHint(a)
	}
	if out.Hint == nil {
		out.Hint = m.againHint(a)
	}
	if out.Hint == nil {
		out.Hint = a.splitHint()
	}
	return out
}

func (m *Manager) status(a *Alert) (status string, problem *Problem, symbols map[string]string) {
	switch {
	case !a.Enabled && a.Stopped != "":
		return a.Stopped, nil, nil
	case !a.Enabled:
		return StatusPaused, nil, nil
	case !a.on(m.now().Unix()):
		return StatusExpired, nil, nil
	}
	if p := m.problems[a.ID]; p != nil {
		return StatusError, p, nil
	}
	if a.event() != nil {
		if p := m.eventProblems[a.ID]; p != nil {
			return StatusError, p, nil
		}
		return StatusActive, nil, nil
	}
	if a.company() != nil {
		status, problem, _, symbols = m.companyStatus(a)
		return status, problem, symbols
	}
	members := m.members[a.ID]
	for _, symbol := range members {
		st := m.states[stateKey(a.ID, symbol)]
		if st == nil {
			continue
		}
		p := st.problem
		if p == nil && !st.fed && time.Since(st.since) > patience && !m.nextSession(symbol, m.now()) {
			p = &Problem{Code: ErrNoData, Message: "no prices have come for this symbol", Zh: "这个品种还没有价格"}
		}
		if p == nil {
			continue
		}
		problem = p
		if a.Watchlist != "" {
			if symbols == nil {
				symbols = map[string]string{}
			}
			symbols[symbol] = p.Code
		}
	}
	// A list works while some of its symbols do.
	if problem == nil || a.Watchlist != "" && len(symbols) < len(members) {
		return StatusActive, nil, symbols
	}
	return StatusError, problem, symbols
}

// troubles sums up what is wrong with which alert.
func (m *Manager) troubles() string {
	var b strings.Builder
	for _, a := range m.alerts {
		if !a.Enabled {
			continue
		}
		_, p, symbols := m.status(a)
		hint := m.sessionHint(a)
		if a.company() != nil {
			_, _, hint, _ = m.companyStatus(a)
		}
		if p != nil || symbols != nil || hint != nil {
			line, _ := json.Marshal([]any{a.ID, p, symbols, hint})
			b.Write(line)
		}
	}
	return b.String()
}

// Filter picks alerts; the zero value is all of them.
type Filter struct {
	Symbol    string `json:"symbol,omitempty"`
	Watchlist string `json:"watchlist,omitempty"`
	Status    string `json:"status,omitempty"`
	Type      string `json:"type,omitempty"`
	Text      string `json:"q,omitempty"` // in the name, the message or the symbol
}

// match is without the text.
func (f Filter) match(a *Alert) bool {
	return (f.Symbol == "" || strings.EqualFold(f.Symbol, a.Symbol)) && (f.Watchlist == "" || f.Watchlist == a.Watchlist) &&
		(f.Status == "" || f.Status == a.Status) && (f.Type == "" || f.Type == a.Type)
}

// List returns all alerts, the oldest first.
func (m *Manager) List() []Alert { return m.Find(Filter{}) }

// Find returns the alerts f picks.
func (m *Manager) Find(f Filter) []Alert {
	m.mu.Lock()
	out := make([]Alert, 0, len(m.alerts))
	for _, a := range m.alerts {
		if v := m.view(a); f.match(&v) {
			out = append(out, v)
		}
	}
	m.mu.Unlock()
	w := wordsOf(f.Text)
	return slices.DeleteFunc(out, func(a Alert) bool { return !w.in(a.Name, a.Message, a.Symbol) })
}

// Get returns one alert.
func (m *Manager) Get(id string) (Alert, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if i := m.index(id); i >= 0 {
		return m.view(m.alerts[i]), true
	}
	return Alert{}, false
}

func (m *Manager) index(id string) int {
	return slices.IndexFunc(m.alerts, func(a *Alert) bool { return a.ID == id })
}

// edit lets change replace the list, writes it and plans the alerts anew; on
// an error everything stays as it was, and files that have the new list
// already get the old one back. The caller holds m.ioMu.
func (m *Manager) edit(change func() ([]*Alert, error)) error {
	return m.editThen(change, func() {})
}

// editThen is edit, and has then set right what the alerts remember, before any
// price is judged by them as they are now. It is called with m.mu held.
func (m *Manager) editThen(change func() ([]*Alert, error), then func()) error {
	m.mu.Lock()
	before, got := m.alerts, m.judged()
	after, err := change()
	if err == nil {
		m.alerts = after
		if err = m.writeAlerts(); err != nil {
			m.allDirty()
			m.saveSoon()
		}
	}
	if err != nil {
		m.alerts, m.states, m.figures = before, got.states, got.figures
		m.mu.Unlock()
		return err
	}
	m.dirtyAlerts, m.dirtyFigures, m.dirtyStates = false, true, true
	m.rebuild()
	then()
	m.mu.Unlock()
	m.saveSoon()
	m.lookSoon()
	m.figuresSoon()
	m.changed()
	return nil
}

// forget lets the judging of an alert begin anew.
func (m *Manager) forget(id string) {
	for _, symbol := range m.members[id] {
		delete(m.states, stateKey(id, symbol))
		delete(m.figures, stateKey(id, symbol))
	}
}

func (m *Manager) add(a Alert) (Alert, error) {
	a.setLegacy()
	err := m.edit(func() ([]*Alert, error) {
		if len(m.alerts) >= MaxAlerts {
			return nil, ErrTooManyAlerts
		}
		return append(slices.Clone(m.alerts), &a), nil
	})
	if err != nil {
		return Alert{}, err
	}
	out, _ := m.Get(a.ID)
	return out, nil
}

// Create makes an alert.
func (m *Manager) Create(in UpsertInput) (Alert, error) {
	a, err := m.build(in, nil)
	if err != nil {
		return Alert{}, err
	}
	m.ioMu.Lock()
	defer m.ioMu.Unlock()
	if err := m.hasRoom(&a); err != nil {
		return Alert{}, err
	}
	return m.add(a)
}

// Clone makes another alert like the one with id, switched on or off as that
// is.
func (m *Manager) Clone(id string) (Alert, error) {
	m.ioMu.Lock()
	defer m.ioMu.Unlock()
	m.mu.Lock()
	i := m.index(id)
	if i < 0 {
		m.mu.Unlock()
		return Alert{}, ErrNotFound
	}
	a := m.alerts[i].clone()
	m.mu.Unlock()
	now := m.now().Unix()
	a.touch(now)
	a.ID, a.CreatedAt, a.ArmedAt = newID("al"), now, now
	a.LastTriggeredAt, a.TriggerCount = 0, 0
	if a.Stopped == StatusTriggered {
		a.Stopped = "" // that one was, not this
	}
	if err := m.hasRoom(&a); err != nil {
		return Alert{}, err
	}
	return m.add(a)
}

// Update replaces an alert by what in says.
func (m *Manager) Update(id string, in UpsertInput) (Alert, error) {
	return m.modify(id, func(*Alert) (UpsertInput, error) { return in, nil })
}

// Patch changes the fields of an alert that raw, a JSON object, has.
func (m *Manager) Patch(id string, raw []byte) (Alert, error) {
	return m.modify(id, func(a *Alert) (UpsertInput, error) {
		in := a.input()
		in.Conditions, in.Notify = nil, nil // not to be merged into
		if err := json.Unmarshal(raw, &in); err != nil {
			return in, bad("%s", "not a JSON object of an alert")
		}
		old := a.clone()
		if in.Conditions == nil {
			in.Conditions = old.Conditions
		}
		if in.Notify == nil {
			in.Notify = &old.Notify
		}
		return in, nil
	})
}

func (m *Manager) modify(id string, input func(*Alert) (UpsertInput, error)) (Alert, error) {
	m.ioMu.Lock()
	defer m.ioMu.Unlock()
	m.mu.Lock()
	i := m.index(id)
	if i < 0 {
		m.mu.Unlock()
		return Alert{}, ErrNotFound
	}
	existing := m.alerts[i].clone()
	m.mu.Unlock()

	in, err := input(&existing)
	if err != nil {
		return Alert{}, err
	}
	a, err := m.build(in, &existing)
	if err != nil {
		return Alert{}, err
	}
	now := m.now().Unix()
	if a.Enabled && a.ExpiresAt > 0 && a.ExpiresAt <= now {
		return Alert{}, bad("expiresAt is in the past")
	}
	same := a.Symbol == existing.Symbol && a.Watchlist == existing.Watchlist && a.TF == existing.TF && a.Session == existing.Session && a.Adj == existing.Adj &&
		a.Trigger == existing.Trigger && reflect.DeepEqual(a.Conditions, existing.Conditions)
	if !same {
		a.Split = nil
	}
	if a.Symbol == existing.Symbol && reflect.DeepEqual(withoutMods(a.Conditions), withoutMods(existing.Conditions)) {
		a.PricedAt = existing.pricedAt()
	}
	a.follows(&existing)
	switch {
	case a.Enabled && (!existing.Enabled || !same):
		if err := m.hasRoom(&a); err != nil {
			return Alert{}, err
		}
		a.ArmedAt, a.Stopped = now, ""
	case !a.Enabled && (existing.Enabled || !same):
		a.Stopped = ""
	}
	a.setLegacy()
	err = m.edit(func() ([]*Alert, error) {
		if a.Enabled && (!existing.Enabled || !same) {
			m.forget(id)
		}
		i := m.index(id) // still there: ioMu is held
		if cur := m.alerts[i]; cur.TriggerCount != existing.TriggerCount {
			// It fired while this was worked out.
			a.TriggerCount, a.LastTriggeredAt = cur.TriggerCount, cur.LastTriggeredAt
			if in.Enabled == nil {
				a.Enabled, a.Stopped = cur.Enabled, cur.Stopped
			}
		}
		list := slices.Clone(m.alerts)
		list[i] = &a
		return list, nil
	})
	if err != nil {
		return Alert{}, err
	}
	out, _ := m.Get(id)
	return out, nil
}

// Delete removes an alert.
func (m *Manager) Delete(id string) error {
	n, err := m.Bulk(ActionDelete, []string{id})
	if err == nil && n.Done == 0 {
		return ErrNotFound
	}
	return err
}

// Actions on several alerts.
const (
	ActionPause   = "pause"
	ActionResume  = "resume"
	ActionRestart = "restart"
	ActionDelete  = "delete"
	ActionPush    = "push" // also to devices without an open page
	ActionNoPush  = "no_push"
	ActionEmail   = "email"
	ActionNoEmail = "no_email"
	ActionLoud    = "loud" // also at quiet times
	ActionNoLoud  = "no_loud"
)

// BulkResult is how many alerts an action changed; those that are as it
// wants them already are not counted.
type BulkResult struct {
	Done    int      `json:"done"`
	Missing []string `json:"missing,omitempty"` // ids there is no alert of
}

// Bulk does action to the alerts with ids.
func (m *Manager) Bulk(action string, ids []string) (BulkResult, error) {
	res := BulkResult{}
	switch action {
	case ActionPause, ActionResume, ActionRestart, ActionDelete, ActionPush, ActionNoPush, ActionEmail, ActionNoEmail, ActionLoud, ActionNoLoud:
	default:
		return res, bad("unknown action %q", action)
	}
	want := map[string]bool{}
	for _, id := range ids {
		want[id] = true
	}
	m.ioMu.Lock()
	defer m.ioMu.Unlock()
	m.mu.Lock()
	for id := range want {
		if m.index(id) < 0 {
			res.Missing = append(res.Missing, id)
		}
	}
	m.mu.Unlock()
	slices.Sort(res.Missing)
	if len(res.Missing) == len(want) {
		return res, nil
	}
	now := m.now().Unix()
	err := m.edit(func() ([]*Alert, error) {
		var list []*Alert
		for _, a := range m.alerts {
			if !want[a.ID] {
				list = append(list, a)
				continue
			}
			if action == ActionDelete {
				res.Done++
				continue
			}
			next := a.clone()
			mark := &next.Notify.Push
			switch action {
			case ActionLoud, ActionNoLoud:
				mark = &next.Notify.Loud
			case ActionEmail, ActionNoEmail:
				mark = &next.Notify.Email
			}
			switch action {
			case ActionPush, ActionNoPush, ActionEmail, ActionNoEmail, ActionLoud, ActionNoLoud:
				if on := action == ActionPush || action == ActionEmail || action == ActionLoud; *mark != on {
					*mark = on
					next.touch(now)
					res.Done++
				}
				list = append(list, &next)
				continue
			}
			if next.switchTo(action, now) {
				m.forget(a.ID)
				res.Done++
				list = append(list, &next)
			} else {
				list = append(list, a)
			}
		}
		return list, nil
	})
	if err != nil {
		return BulkResult{}, err
	}
	return res, nil
}

// switchTo pauses, resumes or restarts a and says whether that changed it.
func (a *Alert) switchTo(action string, now int64) bool {
	if action == ActionPause {
		if !a.Enabled {
			return false
		}
		a.Enabled, a.Stopped = false, ""
		a.touch(now)
		return true
	}
	if action == ActionResume && a.on(now) {
		return false
	}
	if at, ok := a.moment(); ok && at <= now {
		return false // it needs another time first
	}
	if a.ExpiresAt > 0 && a.ExpiresAt <= now {
		// It gets as long again as it had.
		a.ExpiresAt = now + max(a.ExpiresAt-a.ArmedAt, 3600)
	}
	a.Enabled, a.Stopped, a.ArmedAt = true, "", now
	a.touch(now)
	if action == ActionRestart {
		a.TriggerCount, a.LastTriggeredAt = 0, 0
	}
	return true
}

// WatchlistsChanged plans the alerts on lists anew if their symbols changed.
func (m *Manager) WatchlistsChanged() {
	now := m.now().Unix()
	m.mu.Lock()
	stale := slices.ContainsFunc(m.alerts, func(a *Alert) bool {
		if a.Watchlist == "" || !a.on(now) {
			return false
		}
		symbols, problem := m.symbolsOf(a)
		return !slices.Equal(symbols, m.members[a.ID]) || (problem == nil) != (m.problems[a.ID] == nil)
	})
	if stale {
		m.rebuild()
	}
	m.mu.Unlock()
	if stale {
		m.changed()
	}
}
