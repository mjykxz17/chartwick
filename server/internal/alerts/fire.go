package alerts

import (
	"context"
	"strings"
	"time"

	"chartwick/internal/provider"
	"chartwick/internal/safehttp"
)

const (
	hookWorkers = 12 // each may wait a while for a server that answers 5xx
	hookQueue   = 256
)

type firing struct {
	entry LogEntry
	alert Alert
	hook  *hookJob
}

type hookJob struct {
	entry             string // id
	url, body, format string
}

// fire writes down that r fired for h. The caller holds m.mu.
func (m *Manager) fire(r *runner, h hit, now time.Time) firing {
	a := r.a
	a.LastTriggeredAt = now.Unix()
	a.TriggerCount++
	if a.Trigger == TriggerOnce && m.allDone(a) {
		a.Enabled, a.Stopped = false, StatusTriggered
	}

	f := facts{symbol: r.symbol, ticker: m.ticker(r.symbol), interval: a.TF, bar: h.bar, now: now, name: a.Name, plots: h.plots, at: h.at, order: h.order, parts: r.partNames(h.parts), event: h.event, figure: h.figure}
	f.words, f.onLevel = r.levelWords(h.parts)
	if info, err := provider.StaticInfo(r.symbol); err == nil {
		f.currency = info.Currency
		if info.Kind == "crypto" {
			f.base = strings.TrimSuffix(info.Code, info.Currency)
		}
	}
	template, final, scripts := a.Message, false, false
	switch {
	case template != "":
	case h.text != nil: // alert() has put its values in itself; other texts have placeholders
		scripts = r.conds[0].left.Type == SrcAlert
		template, final = *h.text, scripts
	default:
		template, final = m.describe(r, h), true
	}
	message, body, format := "", "", "text/plain; charset=utf-8"
	if final {
		message = cut(printable(template), maxRendered)
		// Only a script writes JSON of its own; a headline that looks like it is
		// somebody else's.
		if body = message; scripts && looksJSON(body) {
			format = "application/json; charset=utf-8"
		}
	} else {
		message = f.render(template, false)
		body, format = f.webhookBody(template)
	}

	notify, quiet := m.hush(a.Notify, now)
	e := LogEntry{
		ID: newID("ev"), AlertID: a.ID, Name: a.Name, Type: a.typeOf(), Symbol: r.symbol, TF: a.TF, Message: message,
		Price: h.bar.C, Parts: r.partNames(h.parts), BarTime: h.bar.T / 1000, FiredAt: now.Unix(), Since: a.version(),
		Kind: a.Kind, Condition: a.Conditions[0].Op, IndicatorID: a.Conditions[0].script(), PlotTitle: a.Legacy.PlotTitle,
		Note:   cut(message, MaxNoteLen),
		Notify: &Notify{Popup: notify.Popup, Push: notify.Push, Email: notify.Email && m.email != nil, Sound: notify.Sound}, Quiet: quiet,
	}
	if finite(h.value) {
		v := h.value
		e.Value = &v
	}
	if finite(h.level) {
		e.Level = h.level
	}
	if !finite(e.Price) {
		e.Price = 0 // no price has come of a time
	}
	if at, ok := a.moment(); ok {
		e.DueAt, e.BarTime = at, at
	}
	if h.due > 0 {
		e.DueAt = h.due
	}
	if h.event != nil {
		e.BarTime, e.URL = h.event.At, h.event.URL
	}
	out := firing{}
	if w := notify.Webhook; w != nil && !r.hooked(quiet) {
		e.Webhook = &WebhookResult{Status: webhookPending}
		out.hook = &hookJob{entry: e.ID, url: w.URL, body: body, format: format}
	}
	if e.Notify.Email {
		e.Email = &WebhookResult{Status: webhookPending}
	}
	e.Unsent = m.silent && (e.Notify.Push || e.Webhook != nil || e.Email != nil)
	m.write(e)
	m.dirtyAlerts, m.dirtyStates = true, true
	out.entry, out.alert = e, m.view(a)
	return out
}

// failedAgain is how long the log is silent on a script that goes on failing,
// whatever it says: a text with the price in it is another one each time, and
// would push all that fired out of the log.
const failedAgain = 3600

// failed writes down that r's script fails, for whoever wonders why the alert
// is quiet. The caller holds m.mu.
func (m *Manager) failed(r *runner, now time.Time) {
	st, p := r.st, r.st.problem
	if p == nil || p.Code != ErrScript || now.Unix()-st.FailedAt < failedAgain {
		return
	}
	st.FailedAt = now.Unix()
	a := r.a
	m.write(LogEntry{
		ID: newID("ev"), AlertID: a.ID, Name: a.Name, Type: a.typeOf(), Symbol: r.symbol, TF: a.TF,
		Message: cut("script error: "+p.Message, maxRendered), FiredAt: now.Unix(), Problem: p, Notify: &Notify{},
		Kind: a.Kind, Condition: a.Conditions[0].Op, IndicatorID: a.Conditions[0].script(), PlotTitle: a.Legacy.PlotTitle,
	})
}

func (m *Manager) write(e LogEntry) {
	m.log = append([]LogEntry{e}, m.log[:min(len(m.log), m.maxLog-1)]...)
	m.dirtyLog = true
	m.remember(&e)
}

// allDone is whether a has fired on all its symbols.
func (m *Manager) allDone(a *Alert) bool {
	if a.company() != nil {
		return m.companyDone(a)
	}
	for _, symbol := range m.members[a.ID] {
		if st := m.states[stateKey(a.ID, symbol)]; st == nil || !st.Done {
			return false
		}
	}
	return true
}

func (c *Condition) script() string {
	for _, o := range c.operands() {
		if o.IndicatorID != "" {
			return o.IndicatorID
		}
	}
	return ""
}

func looksJSON(s string) bool {
	_, format := (&facts{}).webhookBody(s)
	return strings.HasPrefix(format, "application/json")
}

var opWords = map[string]string{
	OpCrossing: "crossing", OpCrossingUp: "crossing up", OpCrossingDown: "crossing down",
	OpGreater: "greater than", OpLess: "less than",
	OpEntering: "entering channel", OpExiting: "exiting channel", OpInside: "inside channel", OpOutside: "outside channel",
	OpMovingUp: "moving up", OpMovingDown: "moving down", OpMovingUpPct: "moving up", OpMovingDownPct: "moving down", OpMovingPct: "moving up or down",
}

// describe is the message of an alert without one: "SPX crossing 7123.45".
func (m *Manager) describe(r *runner, h hit) string {
	_, code, ok := strings.Cut(r.symbol, ":")
	if !ok {
		code = r.symbol
	}
	if h.event != nil {
		return h.event.Text
	}
	if h.figure != nil {
		return h.figure.text
	}
	if o := h.order; o != nil {
		return code + ": " + o.Action + " " + formatNumber(o.Contracts) + " @ " + formatNumber(o.Price) +
			", position " + formatNumber(o.Position)
	}
	if at, ok := r.a.moment(); ok {
		text := code + " reached " + m.localTime(r.symbol, at)
		if late := m.now().Unix() - at; late > lateAfter {
			text += ", told " + strings.TrimSuffix((time.Duration(late)*time.Second).Round(time.Minute).String(), "0s") + " late"
		}
		return text
	}
	if len(h.parts) > 0 {
		var words []string
		for i, name := range r.partNames(h.parts) {
			words = append(words, name+" "+formatNumber(r.conds[0].plan[h.parts[i]].P))
		}
		if r.conds[0].ratios != nil {
			for i, name := range r.partNames(h.parts) {
				words[i] = name + " (" + shownPrice(r.symbol, r.conds[0].plan[h.parts[i]].P) + ")"
			}
			return code + " crossing Fibonacci level " + strings.Join(words, " and ")
		}
		return code + " crossing " + strings.Join(words, " and ") + " of the position"
	}
	var parts []string
	for i := range r.a.Conditions {
		c := &r.a.Conditions[i]
		words := []string{m.operandName(&c.Left, code)}
		if c.Op != OpFires {
			words = append(words, opWords[c.Op], m.operandName(c.Right, code))
			if strings.HasSuffix(c.Op, "_pct") {
				words[len(words)-1] += "%"
			}
			if c.Right2 != nil {
				words = append(words, "to", m.operandName(c.Right2, code))
			}
			if c.Bars == 1 {
				words = append(words, "in 1 bar")
			} else if c.Bars > 0 {
				words = append(words, "in", formatNumber(float64(c.Bars)), "bars")
			}
		}
		parts = append(parts, strings.Join(words, " "))
	}
	text := strings.Join(parts, ", ")
	if !strings.HasPrefix(text, code) {
		text = code + " " + text
	}
	return text
}

func (m *Manager) operandName(o *Operand, code string) string {
	switch o.Type {
	case SrcValue:
		return formatNumber(*o.Value)
	case SrcPrice:
		if o.Field != "" {
			return code + " " + o.Field
		}
		return code
	case SrcDrawing:
		if o.Drawing.Shape == ShapeLevel {
			return formatNumber(o.Drawing.Points[0].P)
		}
		return "drawing"
	case SrcLevel:
		return levelName(o)
	case SrcFootprint:
		return printName(o)
	}
	if o.PlotTitle != "" {
		return o.PlotTitle
	}
	return o.IndicatorID
}

func (m *Manager) enqueue(j hookJob) {
	select {
	case m.hookJobs <- j:
	default:
		m.hookDone(j.entry, WebhookResult{Status: webhookFailed, Error: "queue_full"})
	}
}

func (m *Manager) hookWorker() {
	defer m.wg.Done()
	for {
		select {
		case <-m.ctx.Done():
			return
		case j := <-m.hookJobs:
			res := m.hooks.Post(m.ctx, j.url, j.format, []byte(j.body))
			if m.ctx.Err() != nil {
				return // told as interrupted after the next start
			}
			m.hookDone(j.entry, webhookResult(res))
		}
	}
}

func webhookResult(r safehttp.Result) WebhookResult {
	out := WebhookResult{Status: webhookFailed, Code: r.Status, Error: r.Error, Tries: r.Attempts, Ms: r.Ms}
	if r.OK {
		out.Status = webhookOK
	}
	return out
}

func (m *Manager) hookDone(id string, res WebhookResult) {
	m.sent(id, func(e *LogEntry) { e.Webhook = &res })
}

// sent has set write down what became of the entry with id.
func (m *Manager) sent(id string, set func(*LogEntry)) {
	m.mu.Lock()
	var entry *LogEntry
	for i := range m.log {
		if m.log[i].ID == id {
			set(&m.log[i]) // a new result: entries handed out keep theirs
			e := m.log[i]
			entry = &e
			m.dirtyLog = true
			break
		}
	}
	m.mu.Unlock()
	if entry == nil {
		return
	}
	m.saveSoon()
	if fn := m.callbacks().OnLog; fn != nil {
		fn(*entry)
	}
}

// TestWebhook sends a message to url the way a firing does, with an example
// in place of the facts.
func (m *Manager) TestWebhook(ctx context.Context, url, message string) (WebhookResult, error) {
	if err := safehttp.CheckURL(url); err != nil {
		return WebhookResult{}, bad("webhook: %v", err)
	}
	if len(message) > MaxMessageLen {
		return WebhookResult{}, bad("the message is longer than %d characters", MaxMessageLen)
	}
	if strings.TrimSpace(message) == "" {
		message = "Test of a Chartwick alert: {{ticker}} at {{close}}, {{timenow}}"
	}
	now := m.now()
	f := facts{
		symbol: "US:TEST", currency: "USD", interval: "1m", now: now, name: "Test", at: -1,
		bar: provider.Bar{T: now.Truncate(time.Minute).UnixMilli(), O: 100, H: 101, L: 99, C: 100.5, V: 1000},
	}
	body, format := f.webhookBody(message)
	// Somebody is waiting: no more than one further try.
	ctx, cancel := context.WithTimeout(ctx, 9*time.Second)
	defer cancel()
	return webhookResult(m.hooks.Post(ctx, url, format, []byte(body))), nil
}
