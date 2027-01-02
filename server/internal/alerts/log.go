package alerts

import (
	"encoding/csv"
	"fmt"
	"io"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// LogEntry is one firing.
type LogEntry struct {
	ID      string `json:"id"`
	AlertID string `json:"alertId"`
	Name    string `json:"name,omitempty"`
	Type    string `json:"type"`
	Symbol  string `json:"symbol"`
	TF      string `json:"tf,omitempty"`
	Message string `json:"message"` // as it was sent

	Price float64 `json:"price"`
	// Value and Level are the two sides of the first condition; for an order
	// its size and price.
	Value   *float64 `json:"value,omitempty"`
	Level   float64  `json:"level"`
	BarTime int64    `json:"barTime,omitempty"` // Unix seconds
	FiredAt int64    `json:"firedAt"`
	// DueAt is the moment an alert on a time waited for: long before FiredAt
	// if the server was off then.
	DueAt int64 `json:"dueAt,omitempty"`
	// Since is since when the alert waited for what it did, see Alert.version.
	Since int64 `json:"since,omitempty"`
	// Parts are the prices of a position that were crossed: entry, target, stop.
	Parts []string `json:"parts,omitempty"`
	URL   string   `json:"url,omitempty"` // where to read of an event

	Notify  *Notify        `json:"notify,omitempty"` // for the page; the webhook's address is left out
	Webhook *WebhookResult `json:"webhook,omitempty"`
	Email   *WebhookResult `json:"email,omitempty"`   // the same of the e-mail; Code is what the mail server said
	Quiet   bool           `json:"quiet,omitempty"`   // it fired at a quiet time: Notify is what was left
	Problem *Problem       `json:"problem,omitempty"` // it did not fire: its script fails
	// Unsent: it would have gone out by push, webhook or e-mail, but this
	// installation sends nothing.
	Unsent bool `json:"unsent,omitempty"`

	// As version 1 had them.
	Kind        string `json:"kind"`
	Condition   string `json:"condition"`
	IndicatorID string `json:"indicatorId,omitempty"`
	PlotTitle   string `json:"plotTitle,omitempty"`
	Note        string `json:"note,omitempty"`
}

const (
	webhookPending = "pending"
	webhookOK      = "ok"
	webhookFailed  = "failed"
)

// WebhookResult is what became of the webhook of a firing.
type WebhookResult struct {
	Status string `json:"status"`          // pending, ok, failed
	Code   int    `json:"code,omitempty"`  // the HTTP status of the reply
	Error  string `json:"error,omitempty"` // a class of safehttp's
	Tries  int    `json:"tries,omitempty"` // up to 4 when it is answered 5xx
	Ms     int64  `json:"ms,omitempty"`    // how long it took
}

func (e *LogEntry) fromV1() {
	if e.Type == "" {
		e.Type = e.Kind
	}
	if e.Message == "" {
		e.Message = e.Note
	}
}

// LogQuery picks entries; the zero value is all of them.
type LogQuery struct {
	Limit, Offset int
	AlertID       string
	Symbol, TF    string
	Type          string
	Text          string // in the name, the message or the symbol
	From, To      int64  // FiredAt, both included
	Webhook       string // pending, ok, failed
}

// match is without the text, whose words are looked for apart: they take
// longer than all else.
func (q LogQuery) match(e *LogEntry) bool {
	switch {
	case q.AlertID != "" && e.AlertID != q.AlertID,
		q.Symbol != "" && !strings.EqualFold(e.Symbol, q.Symbol),
		q.TF != "" && e.TF != q.TF,
		q.Type != "" && e.Type != q.Type,
		q.From > 0 && e.FiredAt < q.From,
		q.To > 0 && e.FiredAt > q.To,
		q.Webhook != "" && (e.Webhook == nil || e.Webhook.Status != q.Webhook):
		return false
	}
	return true
}

const (
	maxSearch      = 200 // characters
	maxSearchWords = 10
)

// CheckSearch refuses a text that is too long to look for.
func CheckSearch(text string) error {
	if utf8.RuneCountInString(text) > maxSearch || len(strings.Fields(text)) > maxSearchWords {
		return fmt.Errorf("%w: search for at most %d words of %d characters together", ErrInvalidAlert, maxSearchWords, maxSearch)
	}
	return nil
}

// words are those of a text to look for.
type words []string

func wordsOf(text string) words {
	all := strings.Fields(strings.ToLower(text))
	return all[:min(len(all), maxSearchWords)]
}

// in is whether every word is in one of fields.
func (w words) in(fields ...string) bool {
	if len(w) == 0 {
		return true
	}
	for i, f := range fields {
		fields[i] = strings.ToLower(f)
	}
	for _, word := range w {
		if !slices.ContainsFunc(fields, func(f string) bool { return strings.Contains(f, word) }) {
			return false
		}
	}
	return true
}

// picked are copies of the entries q picks. The text is looked for without the
// lock: prices wait for that.
func (m *Manager) picked(q LogQuery) []LogEntry {
	m.mu.Lock()
	out := make([]LogEntry, 0, len(m.log))
	for i := range m.log {
		if q.match(&m.log[i]) {
			out = append(out, m.log[i])
		}
	}
	m.mu.Unlock()
	w := wordsOf(q.Text)
	return slices.DeleteFunc(out, func(e LogEntry) bool { return !w.in(e.Name, e.Message, e.Symbol) })
}

// Search returns the entries q picks, the newest first, and how many there
// are beyond its limit.
func (m *Manager) Search(q LogQuery) (entries []LogEntry, total int) {
	all := m.picked(q)
	entries = all[min(max(q.Offset, 0), len(all)):]
	if q.Limit > 0 {
		entries = entries[:min(len(entries), q.Limit)]
	}
	return slices.Clip(entries), len(all)
}

// Log returns the newest entries, all for limit 0.
func (m *Manager) Log(limit int) []LogEntry {
	entries, _ := m.Search(LogQuery{Limit: limit})
	return entries
}

// DeleteLog removes the entries with the given ids, or those q picks if ids is
// nil, and returns how many. What the report knows of them goes too, of a query
// also that of entries the log no longer has.
func (m *Manager) DeleteLog(ids []string, q LogQuery) (int, error) {
	gone := map[string]bool{}
	for _, id := range ids {
		gone[id] = true
	}
	var asked *LogQuery
	if ids == nil {
		asked = &q
	}
	if ids == nil && q.Text != "" { // of those there are now
		ids = []string{}
		for _, e := range m.picked(q) {
			gone[e.ID] = true
		}
	}
	m.ioMu.Lock()
	m.mu.Lock()
	kept := make([]LogEntry, 0, len(m.log))
	for i := range m.log {
		e := &m.log[i]
		if ids == nil && q.match(e) || e.ID != "" && gone[e.ID] {
			gone[e.ID] = true
			continue
		}
		kept = append(kept, *e)
	}
	before := m.log
	n := len(before) - len(kept)
	var err error
	if n > 0 {
		m.log = kept
		if err = m.writeLog(); err != nil {
			m.log = before
		}
	}
	if err == nil {
		if m.forgetPast(gone, asked); m.dirtyPast && m.writePast() == nil { // else with the next things to save
			m.dirtyPast = false
		}
	}
	m.mu.Unlock()
	m.ioMu.Unlock()
	if err != nil {
		return 0, err
	}
	if n > 0 {
		m.changed()
	}
	return n, nil
}

// ClearLog empties the log.
func (m *Manager) ClearLog() error {
	_, err := m.DeleteLog(nil, LogQuery{})
	return err
}

// WriteCSV writes entries as a table, times in UTC.
func WriteCSV(w io.Writer, entries []LogEntry) error {
	out := csv.NewWriter(w)
	_ = out.Write([]string{"time", "alert_id", "name", "type", "symbol", "tf", "message", "price", "value", "level", "bar_time", "webhook", "webhook_code", "webhook_error", "email", "email_error"})
	for _, e := range entries {
		row := []string{
			csvTime(e.FiredAt), e.AlertID, csvText(e.Name), e.Type, e.Symbol, e.TF, csvText(e.Message),
			formatNumber(e.Price), "", formatNumber(e.Level), csvTime(e.BarTime), "", "", "", "", "",
		}
		if e.Value != nil {
			row[8] = formatNumber(*e.Value)
		}
		if h := e.Webhook; h != nil {
			row[11], row[13] = h.Status, h.Error
			if h.Code > 0 {
				row[12] = strconv.Itoa(h.Code)
			}
		}
		if h := e.Email; h != nil {
			row[14], row[15] = h.Status, h.Error
		}
		_ = out.Write(row)
	}
	out.Flush()
	return out.Error()
}

func csvTime(sec int64) string {
	if sec == 0 {
		return ""
	}
	return isoTime(time.Unix(sec, 0))
}

// csvText keeps a spreadsheet from taking text for a formula.
func csvText(s string) string {
	if s != "" && strings.ContainsRune("=+-@\t\r", rune(s[0])) {
		return "'" + s
	}
	return s
}
