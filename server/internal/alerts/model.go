// Package alerts keeps the user's alerts, judges them on live prices and bars
// whether or not a browser is open, and says when one fires: to the open
// pages, to its log and to a webhook.
package alerts

import (
	"errors"
	"slices"

	"chartwick/internal/indicators"
)

const (
	MaxAlerts           = 400
	MaxConditions       = 5
	MaxLogEntries       = 2000
	MaxWatchlistSymbols = 200
	MaxSeries           = 100 // rows of bars all alerts together may need
	MaxNameLen          = 200
	MaxMessageLen       = 4000
	MaxNoteLen          = 500
	MaxCooldown         = 365 * 24 * 3600
	MaxMovingBars       = 500
	maxInputsBytes      = 8 << 10
)

// Operators.
const (
	OpCrossing      = "crossing"
	OpCrossingUp    = "crossing_up"
	OpCrossingDown  = "crossing_down"
	OpGreater       = "greater"
	OpLess          = "less"
	OpEntering      = "entering"
	OpExiting       = "exiting"
	OpInside        = "inside"
	OpOutside       = "outside"
	OpMovingUp      = "moving_up"
	OpMovingDown    = "moving_down"
	OpMovingUpPct   = "moving_up_pct"
	OpMovingDownPct = "moving_down_pct"
	OpMovingPct     = "moving_pct" // up or down
	// OpFires goes with what a script says itself: alertcondition(), alert()
	// and orders of a strategy.
	OpFires = "fires"
	// OpReaches goes with a time: the clock is there.
	OpReaches = "reaches"
	// OpHappens goes with an event.
	OpHappens = "happens"
)

// Kinds of Operand.
const (
	SrcValue     = "value"
	SrcPrice     = "price"
	SrcPlot      = "plot"
	SrcDrawing   = "drawing"
	SrcCondition = "condition" // an alertcondition()
	SrcAlert     = "alert"     // alert() calls
	SrcOrder     = "order"     // a strategy's fills
	SrcTime      = "time"      // on the left the clock, on the right a moment
	SrcEvent     = "event"     // something that is told: a story, a report, a filing
	SrcFigure    = "figure"    // of a company: its P/E, its market value, a margin
	SrcReport    = "report"    // what a company reports: earnings a share, revenue
	SrcForecast  = "forecast"  // on the right of a report
)

// Triggers.
const (
	TriggerOnce      = "once"
	TriggerPerBar    = "once_per_bar"
	TriggerBarClose  = "once_per_bar_close"
	TriggerPerMinute = "once_per_minute"
	TriggerEvery     = "every"
)

// Statuses.
const (
	StatusActive    = "active"
	StatusPaused    = "paused"
	StatusTriggered = "triggered"
	StatusExpired   = "expired"
	StatusError     = "error"
)

// What an alert is about, for lists.
const (
	TypePrice     = "price"
	TypeIndicator = "indicator"
	TypeDrawing   = "drawing"
	TypeScript    = "script"
	TypeStrategy  = "strategy"
	TypeWatchlist = "watchlist"
	TypeTime      = "time"
	TypeEvent     = "event"
	TypeCompany   = "company"
)

var (
	ErrNotFound      = errors.New("alert not found")
	ErrTooManyAlerts = errors.New("maximum number of alerts reached")
	// ErrNoRoom is for one on news: a page knows it by its text.
	ErrNoRoom       = errors.New("no room for this alert: those on news and filings are about too many symbols")
	ErrInvalidAlert = errors.New("invalid alert")
)

// Alert fires when all its conditions hold together.
type Alert struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Symbol    string `json:"symbol"`              // "" with Watchlist, and with the news flow of an event
	Watchlist string `json:"watchlist,omitempty"` // the id of a list: judged for each of its symbols
	// TF is the size of the bars it is judged on; "" for an alert on prices
	// alone, whose bars are minutes.
	TF         string      `json:"tf,omitempty"`
	Session    string      `json:"session,omitempty"` // "" is the symbol's own
	Adj        string      `json:"adj,omitempty"`     // "splits": older prices with the dividends in them; "back": without the jumps between contract months
	Conditions []Condition `json:"conditions"`

	Trigger     string `json:"trigger"`
	CooldownSec int    `json:"cooldownSec,omitempty"` // with TriggerEvery
	ExpiresAt   int64  `json:"expiresAt,omitempty"`   // Unix seconds, 0 for never
	Message     string `json:"message"`               // with {{placeholders}}
	Notify      Notify `json:"notify"`

	Enabled bool `json:"enabled"`
	// Stopped is why Enabled went off by itself: StatusTriggered or
	// StatusExpired.
	Stopped         string `json:"stopped,omitempty"`
	CreatedAt       int64  `json:"createdAt"`
	UpdatedAt       int64  `json:"updatedAt"`
	PricedAt        int64  `json:"pricedAt,omitempty"`  // when its conditions were last changed, where that was not at UpdatedAt
	ChangedAt       int64  `json:"changedAt,omitempty"` // since when it waits for what it does, a split aside: see version
	ArmedAt         int64  `json:"armedAt"`             // when it was last switched on
	LastTriggeredAt int64  `json:"lastTriggeredAt,omitempty"`
	TriggerCount    int    `json:"triggerCount,omitempty"`

	// Split is the one its prices were turned for by themselves.
	Split *Split `json:"split,omitempty"`

	// Worked out for each reply, never stored.
	Status  string            `json:"status,omitempty"`
	Type    string            `json:"type,omitempty"`
	Error   *Problem          `json:"error,omitempty"`
	Symbols map[string]string `json:"symbolErrors,omitempty"` // of a watchlist: the code of each symbol in trouble
	Hint    *Problem          `json:"hint,omitempty"`         // nothing is wrong, but its maker should know
	Now     []Side            `json:"now,omitempty"`          // where its conditions stand, one for each

	Legacy
}

// Legacy is how version 1 said the same, for old pages and for going back to
// an old server; an alert version 1 did not have is of kind "other", which it
// leaves alone.
type Legacy struct {
	Kind        string         `json:"kind,omitempty"`      // price, indicator
	Condition   string         `json:"condition,omitempty"` // crossing, crossing_up, crossing_down
	Level       float64        `json:"level,omitempty"`
	IndicatorID string         `json:"indicatorId,omitempty"`
	Inputs      map[string]any `json:"inputs,omitempty"`
	PlotIndex   int            `json:"plotIndex,omitempty"`
	PlotTitle   string         `json:"plotTitle,omitempty"`
	Frequency   string         `json:"frequency,omitempty"` // once, every
	Note        string         `json:"note,omitempty"`
}

// Condition compares two sources. Right and Right2 are the bounds of a
// channel, in any order; a drawing with two sides is both by itself.
type Condition struct {
	Left   Operand  `json:"left"`
	Op     string   `json:"op"`
	Right  *Operand `json:"right,omitempty"`
	Right2 *Operand `json:"right2,omitempty"`
	Bars   int      `json:"bars,omitempty"` // how far back moving looks
	// TF is the size of the bars its indicators run on, where that is longer
	// than the alert's.
	TF string `json:"tf,omitempty"`
}

// Operand is one side of a condition.
type Operand struct {
	Type  string   `json:"type"`
	Value *float64 `json:"value,omitempty"`
	Field string   `json:"field,omitempty"` // of a price: close (""), open, high, low
	At    int64    `json:"at,omitempty"`    // of a moment: Unix seconds

	IndicatorID string         `json:"indicatorId,omitempty"`
	Inputs      map[string]any `json:"inputs,omitempty"`
	// Strategy are the properties changed of a strategy() script.
	Strategy *indicators.StrategyProps `json:"strategy,omitempty"`
	// Plot is the index of a plot, or of an alertcondition(); the title finds
	// it where the script has changed since.
	Plot      int    `json:"plot,omitempty"`
	PlotTitle string `json:"plotTitle,omitempty"`

	Drawing *Drawing `json:"drawing,omitempty"`
	Event   *Event   `json:"event,omitempty"`
	Figure  string   `json:"figure,omitempty"` // the id of a figure of a company or a report
}

// Notify is what happens beside the log when an alert fires.
type Notify struct {
	Popup   bool     `json:"popup"`
	Push    bool     `json:"push,omitempty"`  // to devices without an open page
	Email   bool     `json:"email,omitempty"` // where the server has a mail server set
	Sound   *Sound   `json:"sound,omitempty"`
	Webhook *Webhook `json:"webhook,omitempty"`
	// Loud lets it make noise at any time, whatever Quiet says.
	Loud bool `json:"loud,omitempty"`
	// Again has one that fires "once" stay on when that was in a quiet time, see again.go.
	Again bool `json:"again,omitempty"`
}

// Sound names a tone the page makes.
type Sound struct {
	ID      string `json:"id"`
	Seconds int    `json:"seconds,omitempty"` // 0 plays it once
}

type Webhook struct {
	URL string `json:"url"`
}

// Problem is why an alert that is on cannot be judged.
type Problem struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Zh      string `json:"zh,omitempty"` // Message in Chinese, where the engine has it
}

// Codes of problems.
const (
	ErrScript        = "script_error"
	ErrNoIndicator   = "indicator_missing"
	ErrNoPlot        = "plot_missing"
	ErrNoData        = "no_data"
	ErrTooManySeries = "too_many_series"
	ErrNoWatchlist   = "watchlist_missing"
	ErrEmptyList     = "watchlist_empty"
	ErrDrawingEnded  = "drawing_ended"
	ErrTimePassed    = "time_passed"
)

func number(v float64) *Operand { return &Operand{Type: SrcValue, Value: &v} }

// operands are all sources of c.
func (c *Condition) operands() []*Operand {
	out := []*Operand{&c.Left}
	for _, o := range []*Operand{c.Right, c.Right2} {
		if o != nil {
			out = append(out, o)
		}
	}
	return out
}

// isEvent is whether op is a moment, not a state that lasts.
func isEvent(op string) bool {
	switch op {
	case OpCrossing, OpCrossingUp, OpCrossingDown, OpEntering, OpExiting:
		return true
	}
	return false
}

func isChannel(op string) bool {
	return op == OpEntering || op == OpExiting || op == OpInside || op == OpOutside
}

func isMoving(op string) bool {
	return op == OpMovingUp || op == OpMovingDown || op == OpMovingUpPct || op == OpMovingDownPct || op == OpMovingPct
}

func (a *Alert) typeOf() string {
	if a.event() != nil {
		return TypeEvent
	}
	if a.company() != nil {
		return TypeCompany
	}
	if a.Watchlist != "" {
		return TypeWatchlist
	}
	has := func(kinds ...string) bool {
		return slices.ContainsFunc(a.Conditions, func(c Condition) bool {
			return slices.ContainsFunc(c.operands(), func(o *Operand) bool { return slices.Contains(kinds, o.Type) })
		})
	}
	switch {
	case has(SrcTime):
		return TypeTime
	case has(SrcOrder):
		return TypeStrategy
	case has(SrcCondition, SrcAlert):
		return TypeScript
	case has(SrcDrawing):
		return TypeDrawing
	case has(SrcPlot, SrcLevel, SrcFootprint):
		return TypeIndicator
	}
	return TypePrice
}

// clone is a deep copy; inputs and properties are never written to and stay
// shared.
func (a *Alert) clone() Alert {
	out := *a
	out.Conditions = slices.Clone(a.Conditions)
	for i := range out.Conditions {
		c := &out.Conditions[i]
		c.Left = c.Left.clone()
		for _, p := range []**Operand{&c.Right, &c.Right2} {
			if *p != nil {
				o := (*p).clone()
				*p = &o
			}
		}
	}
	if a.Notify.Sound != nil {
		s := *a.Notify.Sound
		out.Notify.Sound = &s
	}
	if a.Notify.Webhook != nil {
		w := *a.Notify.Webhook
		out.Notify.Webhook = &w
	}
	return out
}

func (o Operand) clone() Operand {
	if o.Value != nil {
		v := *o.Value
		o.Value = &v
	}
	if o.Drawing != nil {
		d := *o.Drawing
		// The points of a move never change.
		d.Points, d.Levels, d.Moves, d.Splits = slices.Clone(d.Points), slices.Clone(d.Levels), slices.Clone(d.Moves), slices.Clone(d.Splits)
		d.Texts = slices.Clone(d.Texts)
		o.Drawing = &d
	}
	if o.Event != nil {
		e := *o.Event
		e.Forms = slices.Clone(e.Forms)
		o.Event = &e
	}
	return o
}
