package alerts

import (
	"bytes"
	"reflect"
	"regexp"
	"slices"
	"strings"
)

// Saved is an alert in a backup file: what was set, not what came of it.
type Saved struct {
	ID        string `json:"id"`
	Stopped   string `json:"stopped,omitempty"`
	CreatedAt int64  `json:"createdAt,omitempty"`
	// NoWebhook marks one whose webhook address was left out of the file.
	NoWebhook bool `json:"webhookLeftOut,omitempty"`
	UpsertInput
}

var savedIDRe = regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,80}$`)

func (a *Alert) saved(webhooks bool) Saved {
	s := Saved{ID: a.ID, Stopped: a.Stopped, CreatedAt: a.CreatedAt, UpsertInput: a.input()}
	if !webhooks && s.Notify.Webhook != nil {
		s.Notify.Webhook, s.NoWebhook = nil, true
	}
	return s
}

// Save returns all alerts for a backup. The address of a webhook may hold a
// secret of its receiver and is left out unless asked for.
func (m *Manager) Save(webhooks bool) []Saved {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]Saved, len(m.alerts))
	for i, a := range m.alerts {
		out[i] = a.saved(webhooks)
	}
	return out
}

// fromSaved makes the alert s says, in place of existing if that is not nil.
// later is whether a script that is not here yet will be when it is needed.
func (m *Manager) fromSaved(s Saved, existing *Alert, later func(id string) bool) (Alert, error) {
	if !savedIDRe.MatchString(s.ID) {
		return Alert{}, bad("invalid id")
	}
	now := m.now().Unix()
	in := s.UpsertInput
	in.Conditions = (&Alert{Conditions: in.Conditions}).clone().Conditions // checking writes to them
	in.later = func(id string) bool { return later != nil && later(id) || m.elsewhere(id) }
	on := in.Enabled == nil || *in.Enabled
	stopped := s.Stopped
	at, timed := (&Alert{Conditions: in.Conditions}).moment()
	if on && (in.ExpiresAt > 0 && in.ExpiresAt <= now || timed && at <= now) {
		on, stopped = false, StatusExpired // it is over since the file was made
	}
	in.Enabled = &on
	if s.NoWebhook && in.Notify != nil && existing != nil {
		n := *in.Notify
		n.Webhook = existing.Notify.Webhook
		in.Notify = &n
	}
	a, err := m.build(in, existing)
	if err != nil {
		return Alert{}, err
	}
	a.ID, a.ArmedAt, a.Stopped = s.ID, now, ""
	if existing != nil {
		a.follows(existing)
	}
	if !a.Enabled && (stopped == StatusTriggered || stopped == StatusExpired) {
		a.Stopped = stopped
	}
	if existing == nil && s.CreatedAt > 0 && s.CreatedAt < now {
		a.CreatedAt = s.CreatedAt
	}
	a.setLegacy()
	return a, nil
}

// elsewhere is whether id is an indicator that another installation has: an
// alert on it is kept, and says that it is missing until it is there. A script
// of the user's would have come with the file.
func (m *Manager) elsewhere(id string) bool {
	kind, name, _ := strings.Cut(id, ":")
	if kind == "" || kind == "user" || name == "" || len(id) > 200 {
		return false
	}
	_, _, here := m.ind.GetSource(id)
	return !here
}

// SavedState is what putting an alert of a file back would do.
type SavedState int

const (
	SavedNew SavedState = iota
	SavedSame
	SavedChanged
)

// CheckSaved is whether s could be put back now, and what that would do.
func (m *Manager) CheckSaved(s Saved, later func(id string) bool) (SavedState, error) {
	existing := m.stored(s.ID)
	if existing == nil {
		_, err := m.fromSaved(s, nil, later)
		return SavedNew, err
	}
	if sameSaved(existing, s) {
		return SavedSame, nil
	}
	_, err := m.fromSaved(s, existing, later)
	return SavedChanged, err
}

func (m *Manager) stored(id string) *Alert {
	m.mu.Lock()
	defer m.mu.Unlock()
	if i := m.index(id); i >= 0 {
		a := m.alerts[i].clone()
		return &a
	}
	return nil
}

// sameSaved is whether s would change nothing about a. An address that was left
// out of the file changes nothing either.
func sameSaved(a *Alert, s Saved) bool {
	now := a.saved(!s.NoWebhook)
	now.CreatedAt, now.NoWebhook = s.CreatedAt, s.NoWebhook
	x, err1 := encode(now)
	y, err2 := encode(s)
	return err1 == nil && err2 == nil && bytes.Equal(x, y)
}

// PutBack adds and replaces alerts by their ids and removes those with an id
// in remove, all in one write. Those that cannot be put back are left as they
// are and named with the reason; an error means that nothing has changed.
func (m *Manager) PutBack(list []Saved, remove []string) (refused map[string]error, err error) {
	m.ioMu.Lock()
	defer m.ioMu.Unlock()
	refused = map[string]error{}
	next := map[string]*Alert{}
	var added []string
	for _, s := range list {
		existing := m.stored(s.ID)
		if existing != nil && sameSaved(existing, s) {
			continue
		}
		a, err := m.fromSaved(s, existing, nil)
		if err != nil {
			refused[s.ID] = err
			continue
		}
		if existing == nil && next[s.ID] == nil {
			added = append(added, s.ID)
		}
		next[s.ID] = &a
	}
	if len(next) == 0 && len(remove) == 0 {
		return refused, nil
	}
	err = m.edit(func() ([]*Alert, error) {
		var out []*Alert
		for _, a := range m.alerts {
			switch {
			case next[a.ID] != nil:
				if !a.Enabled || !reflect.DeepEqual(next[a.ID].Conditions, a.Conditions) {
					m.forget(a.ID)
				}
				out = append(out, next[a.ID])
			case slices.Contains(remove, a.ID):
				m.forget(a.ID)
			default:
				out = append(out, a)
			}
		}
		for _, id := range added {
			if len(out) >= MaxAlerts {
				refused[id] = ErrTooManyAlerts
				continue
			}
			out = append(out, next[id])
		}
		return out, nil
	})
	return refused, err
}

// DrawingDocs are the ids of the documents whose drawings alerts are on.
func (m *Manager) DrawingDocs() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []string
	for _, a := range m.alerts {
		for i := range a.Conditions {
			for _, o := range a.Conditions[i].operands() {
				if o.Drawing != nil && o.Drawing.DocID != "" && !slices.Contains(out, o.Drawing.DocID) {
					out = append(out, o.Drawing.DocID)
				}
			}
		}
	}
	return out
}
