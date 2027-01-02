package alerts

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/fsutil"
	"chartwick/internal/happening"
	"chartwick/internal/indicators"
	"chartwick/internal/provider"
	"chartwick/internal/safehttp"
)

const (
	// freshQuote is how old a price may be for a new alert to begin from it.
	freshQuote = 2 * time.Minute
	// quietQuotes is how long quotes must have been silent for the prices of
	// a chart to stand in for them. Two sources at once would take turns on
	// both sides of a level.
	quietQuotes = 30 * time.Second
	// patience is how long data may be missing before it counts as an error.
	patience  = 2 * time.Minute
	saveEvery = time.Minute // of how far judging got, between firings
	reloadGap = 30 * time.Second
)

// Config configures the Manager.
type Config struct {
	DataDir string
	SeedDir string
	SeedFS  fs.FS
	// OwnSeed is an alerts.json for a first start that goes before those of the
	// seed, nil for none. Problem is told what is wrong with it.
	OwnSeed    []byte
	Problem    func(error)
	Mapper     *provider.Mapper
	Bars       *bars.Store
	Indicators *indicators.Engine
	// Watchlist is the symbols of a list, false if there is none of that id.
	Watchlist func(id string) ([]string, bool)
	// Ticker is a symbol with the exchange it is listed on, "NASDAQ:AAPL". It
	// must not wait for anyone; nil for what the symbol itself tells.
	Ticker   func(symbol string) string
	Webhooks *safehttp.Client // nil sends none
	// Silent marks in the log what would have left this installation, whose
	// senders all refuse.
	Silent bool
	// Push sends an entry to devices without an open page. Several are of one
	// alert, for one message in place of that about the first. It must not
	// wait for the devices.
	Push func([]LogEntry)
	// Email sends one letter about the entries to the owner's address, and
	// tells done what became of it. It must not wait; nil where no mail server
	// is set.
	Email func(list []LogEntry, done func(WebhookResult))
	// Events tells what has happened of what an alert on events waits for. It
	// has the sources asked when that is due and waits for none of them; nil
	// where there is nothing of the kind.
	Events func(ctx context.Context, w happening.Watch) happening.Found
	// Companies knows what companies are worth and report; nil where nothing
	// does.
	Companies Companies
	// EventRoom says for which of all that is waited for there is room, the
	// first ones first, and keeps it for them if keep; nil for all.
	EventRoom func(list []happening.Watch, keep bool) []bool
	// Splits are those of a stock, as known not before a time; nil where
	// nothing knows of them.
	Splits func(ctx context.Context, symbol string, asOf time.Time) []Split
	MaxLog int
	Now    func() time.Time // the market clock

	quiet bool // a test looks at the figures and events itself, and at gaps

	Callbacks
}

// Callbacks tell of what happens; any may be nil. They may ask the Manager
// for anything, but not change it.
type Callbacks struct {
	OnFired   func(entry LogEntry, alert Alert)
	OnChanged func()         // of the list: alerts, their statuses or the log
	OnLog     func(LogEntry) // the webhook of an entry is done
}

type lastPrice struct {
	price float64
	at    time.Time
	heard time.Time // by the clock of the manager, which a test may set
}

// Manager keeps the alerts and judges them on what the hub hears.
type Manager struct {
	dir       string
	mapper    *provider.Mapper
	bars      *bars.Store
	ind       *indicators.Engine
	watchlist func(string) ([]string, bool)
	closes    closer
	ticker    func(string) string
	maxLog    int
	silent    bool
	now       func() time.Time

	cbMu sync.RWMutex
	cb   Callbacks

	events  func(context.Context, happening.Watch) happening.Found // may be nil
	room    func(list []happening.Watch, keep bool) []bool         // may be nil
	lookNow chan struct{}                                          // the events are to be looked for now
	lookMu  sync.Mutex                                             // held while that is done

	companies     Companies     // may be nil
	figuresNow    chan struct{} // alerts on companies are to be judged now
	lookFiguresMu sync.Mutex    // held while that is done
	following     bool          // Companies follows some stocks

	splits func(context.Context, string, time.Time) []Split // may be nil

	push     func([]LogEntry)                      // may be nil
	email    func([]LogEntry, func(WebhookResult)) // nil for none
	gather   gatherer
	hooks    *safehttp.Client
	hookJobs chan hookJob

	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup
	wake   chan struct{} // the saver's

	gapPatience, gapAgain time.Duration // the constants, but in tests

	ioMu    sync.Mutex       // held to write files; taken before mu
	docRevs map[string]int64 // the newest revision seen of each document of drawings; under ioMu
	mu      sync.Mutex       // everything below

	alerts     []*Alert
	log        []LogEntry           // newest first
	past       []past               // oldest first
	maxPast    int                  // the constant, but in tests
	pastRev    int                  // counts their changes
	pastCut    int                  // and those that took some away
	states     map[string]*runState // by stateKey
	members    map[string][]string  // the symbols of each alert that is on
	quotes     map[string][]*runner // by symbol
	groups     map[provider.Series]*group
	problems   map[string]*Problem // of alerts that could not be planned at all
	last       map[string]lastPrice
	filling    map[string]*waiting       // what is looked at after a gap, by key of quotes; nil in tests
	restored   map[string][]heldPrice    // what waited when the program stopped, until it waits again
	filled     map[string]time.Time      // when that was last done
	askedSplit map[string]*splitQuestion // the last one about each stock
	turned     map[string]Split          // the last one carried out for each since the start
	outdated   map[string]bool           // symbols whose first price since the start was one of a session before
	gaps       chan struct{}             // has room for as many as may be looked at together
	told       string                    // the troubles the pages know of
	timing     map[string]bool           // alerts whose time has come and that are being told of
	pricing    chan struct{}             // has room for as many as may ask for a price for them

	heard         map[string]*remembered // by alert on events
	eventProblems map[string]*Problem
	eventsKept    bool    // there is an events file; guarded by ioMu, as are all alerts on disk
	eventsSaved   []Alert // that are in it

	quiet    Quiet
	wasQuiet bool // what the pages were told

	figures      map[string]*figured // of the alerts on companies, by stateKey
	figuresKept  bool                // there is a file of them
	figuresSaved []Alert             // that are in it

	alertsKept  bool // there is the file of the others
	alertsSaved []Alert

	writeFile func(path string, data []byte) error // a test has it fail

	dirtyAlerts, dirtyLog, dirtyPast, dirtyStates, dirtyEvents, dirtyFigures bool

	levels levelBook

	report reporter

	seriesMu sync.Mutex
	seriesOf map[provider.Series]*seriesLock
}

// seriesLock keeps two rounds on one row of bars from overtaking each other.
type seriesLock struct {
	sync.Mutex
	reloaded time.Time
	// The newest bar, its end, when it counts as complete, and whether it
	// does; the end of the one before. Unix ms.
	newest, end, due, before int64
	over                     bool
	whole                    bool // the source has no bars before those it was last asked for
	open                     *openings
}

// Open loads the alerts of the data directory, or the seed's on a first start,
// and begins to look after them.
func Open(cfg Config) (*Manager, error) {
	if err := os.MkdirAll(cfg.DataDir, 0o700); err != nil {
		return nil, fmt.Errorf("alerts mkdir: %w", err)
	}
	m := newManager(cfg)
	if err := m.load(cfg); err != nil {
		m.cancel()
		return nil, err
	}
	m.rebuild()
	m.resume()
	for _, a := range m.alerts {
		if a.Symbol == "" {
			continue
		}
		m.ticker(a.Symbol) // has the list of exchanges read before the first firing
	}
	m.wg.Add(4 + hookWorkers)
	go m.saver()
	go m.eventClock()
	go m.figureClock()
	go m.clock()
	for range hookWorkers {
		go m.hookWorker()
	}
	return m, nil
}

func newManager(cfg Config) *Manager {
	m := &Manager{
		dir: cfg.DataDir, mapper: cfg.Mapper, bars: cfg.Bars, ind: cfg.Indicators, watchlist: cfg.Watchlist, ticker: cfg.Ticker,
		maxLog: cfg.MaxLog, silent: cfg.Silent, now: cfg.Now, cb: cfg.Callbacks, push: cfg.Push, email: cfg.Email, events: cfg.Events, room: cfg.EventRoom, splits: cfg.Splits, askedSplit: map[string]*splitQuestion{}, turned: map[string]Split{}, outdated: map[string]bool{}, lookNow: make(chan struct{}, 1),
		companies: cfg.Companies, figuresNow: make(chan struct{}, 1), figures: map[string]*figured{},
		heard: map[string]*remembered{}, eventProblems: map[string]*Problem{}, hooks: cfg.Webhooks,
		hookJobs: make(chan hookJob, hookQueue), wake: make(chan struct{}, 1),
		states: map[string]*runState{}, last: map[string]lastPrice{}, filling: map[string]*waiting{}, filled: map[string]time.Time{}, docRevs: map[string]int64{}, gaps: make(chan struct{}, gapsAtOnce), timing: map[string]bool{}, pricing: make(chan struct{}, pricesAtOnce), seriesOf: map[provider.Series]*seriesLock{},
	}
	m.writeFile = fsutil.WriteFileAtomic
	m.maxPast = maxPast
	m.gapPatience, m.gapAgain, m.gather.pause = gapPatience, gapAgain, gatherFor
	if cfg.quiet {
		m.figuresNow, m.lookNow, m.filling = nil, nil, nil
	}
	if m.maxLog <= 0 {
		m.maxLog = MaxLogEntries
	}
	if m.ticker == nil {
		m.ticker = func(symbol string) string { return provider.TickerOf(symbol, "") }
	}
	if m.now == nil {
		m.now = time.Now
	}
	m.closes = onTime{}
	if m.ind != nil {
		m.closes = m.ind
	}
	if m.hooks == nil {
		m.hooks = safehttp.New(nil, safehttp.Config{})
	}
	m.ctx, m.cancel = context.WithCancel(context.Background())
	return m
}

// SetCallbacks replaces the callbacks.
func (m *Manager) SetCallbacks(cb Callbacks) {
	m.cbMu.Lock()
	m.cb = cb
	m.cbMu.Unlock()
}

func (m *Manager) callbacks() Callbacks {
	m.cbMu.RLock()
	defer m.cbMu.RUnlock()
	return m.cb
}

func (m *Manager) changed() {
	if fn := m.callbacks().OnChanged; fn != nil {
		fn()
	}
}

// Close stops the work in the background and writes everything to disk.
func (m *Manager) Close() {
	m.cancel()
	m.report.close()
	m.wg.Wait()
	m.TellGathered()
	if err := m.Flush(); err != nil {
		log.Printf("alerts: save: %v", err)
	}
}

// Flush writes what changed to disk.
func (m *Manager) Flush() error {
	m.ioMu.Lock()
	defer m.ioMu.Unlock()
	m.mu.Lock()
	var files []*alertFile
	if m.dirtyAlerts || m.dirtyEvents || m.dirtyFigures {
		files = m.alertFiles(true)
	}
	m.dirtyAlerts, m.dirtyEvents, m.dirtyFigures = false, false, false
	part := func(name string, dirty *bool, encode func() ([]byte, error)) *alertFile {
		f := &alertFile{name: name, disk: new([]Alert), there: new(bool), dirty: dirty, write: *dirty}
		if *dirty {
			data, err := encode()
			f.encode = func([]Alert) ([]byte, error) { return data, err }
			*dirty = false
		}
		return f
	}
	// The log goes after the alerts that say how often they fired, and before
	// what others were told.
	files = slices.Insert(files, min(1, len(files)), part(logName, &m.dirtyLog, func() ([]byte, error) { return encode(logFile{Version: fileVersion, Entries: m.log}) }), part(pastName, &m.dirtyPast, m.encodePast))
	states := part(stateName, &m.dirtyStates, func() ([]byte, error) {
		return encode(stateFile{Version: fileVersion, States: m.states, Waiting: m.heldPrices()})
	})
	m.mu.Unlock()

	// How far judging got goes last: were it on disk without the firing it
	// tells of, that would be lost; the other way round "once" still holds.
	err := m.writeAlertFiles(files)
	if !slices.ContainsFunc(files, func(f *alertFile) bool { return f.write }) {
		err = errors.Join(err, m.writeAlertFiles([]*alertFile{states}))
	}
	if err != nil {
		m.mu.Lock()
		for _, f := range append(files, states) {
			*f.dirty = *f.dirty || f.write || f.broken
		}
		m.mu.Unlock()
	}
	return err
}

func (m *Manager) saveSoon() {
	select {
	case m.wake <- struct{}{}:
	default:
	}
}

func (m *Manager) saver() {
	defer m.wg.Done()
	t := time.NewTicker(saveEvery)
	defer t.Stop()
	for {
		select {
		case <-m.ctx.Done():
			return
		case <-m.wake:
		case <-t.C:
		}
		if err := m.Flush(); err != nil {
			log.Printf("alerts: save: %v", err)
		}
	}
}

// clock does what no price sets off: alerts expire, bars are over, data fails
// to come.
func (m *Manager) clock() {
	defer m.wg.Done()
	t := time.NewTicker(time.Second)
	defer t.Stop()
	for {
		select {
		case <-m.ctx.Done():
			return
		case <-t.C:
			m.tick()
		}
	}
}

// tick gives what to wait for: the series are judged side by side, so that a
// slow script of one does not hold up the others.
func (m *Manager) tick() *sync.WaitGroup {
	var judged sync.WaitGroup
	m.moments(&judged)
	m.SweepExpired()
	now := m.now().UnixMilli()
	var due []provider.Series
	m.mu.Lock()
	for series, g := range m.groups {
		if g.due > 0 && now >= g.due {
			g.due = 0
			due = append(due, series)
		}
	}
	troubles := m.troubles()
	news := m.quietTurned() || troubles != m.told
	m.told = troubles
	m.mu.Unlock()
	for _, series := range due {
		m.wg.Add(1)
		judged.Add(1)
		go func() {
			defer m.wg.Done()
			defer judged.Done()
			m.OnBars(m.ctx, series, 0)
		}()
	}
	if news {
		m.changed()
	}
	return &judged
}

// SweepExpired switches off the alerts whose time is over.
func (m *Manager) SweepExpired() {
	now := m.now().Unix()
	m.mu.Lock()
	n := 0
	for _, a := range m.alerts {
		if a.Enabled && !a.on(now) && !a.due(now) {
			a.Enabled, a.Stopped = false, StatusExpired
			a.touch(now)
			n++
		}
	}
	if n > 0 {
		m.dirtyAlerts = true
		m.rebuild()
	}
	m.mu.Unlock()
	if n > 0 {
		m.saveSoon()
		m.changed()
	}
}

// RequiredFeeds are the quotes and the rows of bars the alerts are judged on:
// the hub keeps them coming when no page is open.
func (m *Manager) RequiredFeeds() (quotes []string, charts []provider.Series) {
	m.mu.Lock()
	defer m.mu.Unlock()
	symbols := map[string]bool{}
	for key := range m.quotes {
		symbols[strings.TrimSuffix(key, allDay)] = true
	}
	m.companyQuotes(func(symbol string) { symbols[symbol] = true })
	for symbol := range symbols {
		quotes = append(quotes, symbol)
	}
	seen := map[provider.Series]bool{}
	add := func(s provider.Series) {
		if !seen[s] {
			seen[s] = true
			charts = append(charts, s)
		}
	}
	for key, list := range m.quotes {
		if strings.HasSuffix(key, allDay) { // another source than the quotes', which stands in for it
			add(list[0].series)
		}
	}
	for s, g := range m.groups {
		add(s)
		for _, j := range g.jobs {
			add(j.series)
		}
		for _, j := range g.levels {
			add(j.series)
		}
		for _, j := range g.prints {
			add(j.series)
		}
	}
	return quotes, charts
}
