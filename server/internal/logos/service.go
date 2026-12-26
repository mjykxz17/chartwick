package logos

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"chartwick/internal/fetch"
	"chartwick/internal/fsutil"
)

const (
	// edition is of how a picture is made: with a new one all that is kept is
	// looked for again. tables is of known.go and marks.txt: with a new one the
	// pictures stay, but where to look for them is read anew.
	edition = 2
	tables  = 3

	foundAge  = 180 * 24 * time.Hour
	noneAge   = 30 * 24 * time.Hour
	failedAge = 6 * time.Hour // an address that gives no answer

	maxKept  = 30 << 20
	maxItems = 5000
	maxJobs  = 300
	jobTime  = 10 * time.Minute // most of it is waiting for its turn

	iconsHost = "https://icons.duckduckgo.com"
	filesHost = "https://commons.wikimedia.org"
	// Where Commons sends one for a file, and for a smaller picture of it.
	uploadHost = "https://upload.wikimedia.org"
	thumbHost  = "https://thumb.wikimedia.org"
)

// doubts are how long a "not found" is believed the first times: the service
// says it of websites, too, that it has an icon of a moment later.
var doubts = []time.Duration{10 * time.Minute, 6 * time.Hour, 2 * 24 * time.Hour}

// Config is what a Service is made of.
type Config struct {
	Dir string // where the pictures are kept, no one else's
	Now func() time.Time
	// Name is the name a symbol is listed with, and whether it is a fund's; ""
	// for one that is not listed.
	Name func(symbol string) (name string, fund bool, err error)
	// Website is what the company's profile says of it, "" where there is none.
	Website func(ctx context.Context, symbol string) (name, site string, err error)

	hosts map[string]*fetch.Host // by address without the path; for tests
}

// Service is the real Source.
type Service struct {
	conf   Config
	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup

	mu   sync.Mutex
	jobs map[string]chan struct{} // by symbol, closed at the end
	kept index

	coins coinBook
}

type index struct {
	Edition int              `json:"edition"`
	Tables  int              `json:"tables"`
	Plans   map[string]plan  `json:"plans"` // by symbol
	Marks   map[string]*mark `json:"marks"` // by step; many funds have the one of their house
}

type plan struct {
	Steps []string `json:"steps"`
	Until int64    `json:"until"` // Unix ms
}

type mark struct {
	File  string `json:"file,omitempty"` // "" for none; else also the tag
	Bytes int    `json:"bytes,omitempty"`
	From  string `json:"from"` // the last address that was tried
	Why   string `json:"why,omitempty"`
	Later bool   `json:"later,omitempty"` // no answer, which is not a no
	Tries int    `json:"tries,omitempty"` // how often it was "not found"
	Until int64  `json:"until"`
}

var (
	fileName = regexp.MustCompile(`^[0-9a-f]{32}$`)
	hostName = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$`)
	// Pages at somebody else's house have the icon of that house.
	others = regexp.MustCompile(`(^|\.)(facebook|linkedin|twitter|x|instagram|youtube|wordpress|wixsite|blogspot|github|medium|sec|yahoo|weebly|squarespace)\.(com|gov)$`)
	// strangers are pictures that say "no icon", by their hash.
	strangers = map[string]bool{
		"e5db88ea2322863ca17817b99d60006c625a31cff0dad49cf05d3c6d16a75c17": true, // DuckDuckGo's arrow
	}
)

func client() *http.Client {
	hosts := append([]string{iconsHost, filesHost, uploadHost, thumbHost, bitgetPages, bitgetFiles}, sites...)
	return &http.Client{Timeout: 8 * time.Second, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) >= 4 || !slices.Contains(hosts, req.URL.Scheme+"://"+req.URL.Host) {
			return errors.New("redirect to another host")
		}
		return nil
	}}
}

// Open reads what is kept in c.Dir.
func Open(c Config) (*Service, error) {
	if err := os.MkdirAll(c.Dir, 0o700); err != nil {
		return nil, err
	}
	if c.Now == nil {
		c.Now = time.Now
	}
	if c.hosts == nil {
		c.hosts = map[string]*fetch.Host{
			iconsHost: fetch.New(iconsHost, 300*time.Millisecond, 40*time.Minute),
			filesHost: fetch.New(filesHost, 6500*time.Millisecond, time.Hour), // ten a minute are allowed
		}
		for _, site := range sites {
			c.hosts[site] = fetch.New(site, time.Second, time.Hour)
		}
		for name, h := range coinHosts() {
			c.hosts[name] = h
		}
		c.hosts[iconsHost].Patience = 5
		for _, h := range c.hosts {
			h.Client = client()
		}
	}
	s := &Service{conf: c, jobs: map[string]chan struct{}{}}
	s.ctx, s.cancel = context.WithCancel(context.Background())
	data, err := os.ReadFile(s.path("index.json"))
	if err != nil || json.Unmarshal(data, &s.kept) != nil || s.kept.Edition != edition {
		s.kept = index{Edition: edition}
	}
	if s.kept.Tables != tables {
		s.kept.Tables, s.kept.Plans = tables, nil
	}
	if s.kept.Plans == nil {
		s.kept.Plans = map[string]plan{}
	}
	if s.kept.Marks == nil {
		s.kept.Marks = map[string]*mark{}
	}
	for step, m := range s.kept.Marks {
		if m == nil || m.Tries < 0 || m.Bytes < 0 || m.File != "" && !fileName.MatchString(m.File) {
			delete(s.kept.Marks, step)
		}
	}
	s.sweep()
	return s, nil
}

// Close waits for what is being fetched, which it ends.
func (s *Service) Close() {
	s.cancel()
	s.wg.Wait()
}

func (s *Service) path(name string) string { return filepath.Join(s.conf.Dir, name) }

// Logo answers from what is kept, or fetches. What is fetched goes on after ctx
// has ended, for the next question.
func (s *Service) Logo(ctx context.Context, symbol string) Answer {
	a, old := s.look(symbol)
	if !old {
		return a
	}
	done := s.start(symbol)
	if a.State == Found || done == nil {
		return a
	}
	select {
	case <-done:
		a, _ = s.look(symbol)
	case <-ctx.Done():
	}
	return a
}

// look is the answer at hand; old is whether it is time to ask again.
func (s *Service) look(symbol string) (a Answer, old bool) {
	s.mu.Lock()
	now := s.conf.Now().UnixMilli()
	p, ok := s.kept.Plans[symbol]
	if !ok {
		s.mu.Unlock()
		return Answer{}, true
	}
	a.State, old = None, p.Until <= now
	file := ""
	for _, step := range p.Steps {
		m := s.kept.Marks[step]
		if m == nil {
			a.State, old = Later, true
			break
		}
		old = old || m.Until <= now
		if m.File != "" {
			a.State, file = Found, m.File
			break
		}
		if m.Later {
			a.State = Later
		}
	}
	s.mu.Unlock()
	if file == "" {
		return a, old
	}
	png, err := os.ReadFile(s.path(file + ".png"))
	if err != nil {
		s.mu.Lock()
		for step, m := range s.kept.Marks {
			if m.File == file {
				delete(s.kept.Marks, step)
			}
		}
		s.mu.Unlock()
		return Answer{}, true
	}
	return Answer{State: Found, PNG: png, Tag: file}, old
}

// start has symbol looked for, unless it is; nil when there is too much to do.
func (s *Service) start(symbol string) <-chan struct{} {
	s.mu.Lock()
	defer s.mu.Unlock()
	if done := s.jobs[symbol]; done != nil {
		return done
	}
	if len(s.jobs) >= maxJobs || s.ctx.Err() != nil {
		return nil
	}
	done := make(chan struct{})
	s.jobs[symbol] = done
	s.wg.Go(func() {
		ctx, cancel := context.WithTimeout(s.ctx, jobTime)
		defer cancel()
		steps, err := s.find(ctx, symbol)
		if err != nil && ctx.Err() == nil && !errors.Is(err, fetch.ErrResting) {
			log.Printf("logos: %v", err)
		}
		s.mu.Lock()
		if err == nil {
			s.kept.Plans[symbol] = plan{Steps: steps, Until: s.conf.Now().Add(noneAge).UnixMilli()}
		}
		delete(s.jobs, symbol)
		s.trim()
		if err == nil {
			s.write()
		}
		s.mu.Unlock()
		close(done)
	})
	return done
}

// findListed goes through the steps of a share or a fund up to the first that
// has a picture.
func (s *Service) findListed(ctx context.Context, symbol string) ([]string, error) {
	code, us := strings.CutPrefix(symbol, "US:")
	name, fund := "", false
	p := planOf(symbol)
	if p == "" && us {
		var err error
		if name, fund, err = s.conf.Name(symbol); err != nil {
			return nil, err
		}
		if fund {
			p = planOfFund(name)
		}
	}
	steps := []string{}
	for _, step := range strings.Fields(p) {
		if step == "none" {
			return steps, nil
		}
		steps = append(steps, step)
		if ok, err := s.get(ctx, step); ok || err != nil {
			return steps, err
		}
	}
	if !us || fund || own[code] != "" {
		return steps, nil
	}
	if name == "" {
		var err error
		if name, fund, err = s.conf.Name(symbol); err != nil {
			return nil, err
		}
	}
	if name == "" || fund {
		return steps, nil
	}
	called, site, err := s.conf.Website(ctx, symbol)
	if err != nil {
		return nil, err
	}
	u, err := url.Parse(site)
	if err != nil {
		return steps, nil
	}
	host := strings.TrimPrefix(u.Hostname(), "www.")
	// The profile goes by the ticker, so the name has to be the same.
	if !hostName.MatchString(host) || others.MatchString(host) || !sameName(name, called) || slices.Contains(steps, "site:"+host) {
		return steps, nil
	}
	_, err = s.get(ctx, "site:"+host)
	return append(steps, "site:"+host), err
}

// get has the picture of a step at hand and says whether there is one. An
// error is one of the host; the others are kept with the step.
func (s *Service) get(ctx context.Context, step string) (bool, error) {
	s.mu.Lock()
	m := s.kept.Marks[step]
	s.mu.Unlock()
	if m != nil && m.Until > s.conf.Now().UnixMilli() {
		return m.File != "", nil
	}
	var png []byte
	var from string
	var err error
	answered := true
	for _, at := range addresses(step) {
		if png, answered, err = s.fetch(ctx, at); errors.Is(err, fetch.ErrResting) || ctx.Err() != nil {
			return false, err
		}
		if from = at; err == nil || !answered {
			break
		}
	}
	now := s.conf.Now()
	next := &mark{From: from, Until: now.Add(noneAge).UnixMilli()}
	if errors.Is(err, fetch.ErrNotFound) {
		if m != nil {
			next.Tries = m.Tries
		}
		if next.Tries < len(doubts) {
			next.Later, next.Until = true, now.Add(doubts[next.Tries]).UnixMilli()
			next.Tries++
		}
	}
	if !answered {
		next.Later, next.Until = true, now.Add(failedAge).UnixMilli()
	}
	if err != nil {
		next.Why = err.Error()
		if m != nil && m.File != "" { // better an old one than none
			next.File, next.Bytes, next.Later = m.File, m.Bytes, false
		}
	} else {
		sum := sha256.Sum256(png)
		next.File, next.Bytes, next.Until = hex.EncodeToString(sum[:16]), len(png), now.Add(foundAge).UnixMilli()
		if err := fsutil.WriteFileAtomic(s.path(next.File+".png"), png); err != nil {
			return false, errors.New("a picture could not be written")
		}
	}
	s.mu.Lock()
	s.kept.Marks[step] = next
	s.mu.Unlock()
	return next.File != "", nil
}

// fetch makes the picture of one address; answered is whether the host said
// anything about it.
func (s *Service) fetch(ctx context.Context, address string) (png []byte, answered bool, err error) {
	at := strings.Index(address[len("https://"):], "/") + len("https://")
	host := s.conf.hosts[address[:at]]
	if host == nil {
		return nil, true, errors.New("not a host to be asked")
	}
	data, err := host.Get(ctx, address[at:], maxBytes)
	if err != nil {
		return nil, errors.Is(err, fetch.ErrNotFound), err
	}
	sum := sha256.Sum256(data)
	if strangers[hex.EncodeToString(sum[:])] {
		return nil, true, fetch.ErrNotFound
	}
	png, err = Make(data)
	return png, true, err
}

// addresses are where a step's picture may be. A website that has none is tried
// with www, then without or with what it calls the part for investors.
func addresses(step string) []string {
	kind, what, _ := strings.Cut(step, ":")
	if kind == "at" {
		return []string{what}
	}
	if kind == "file" {
		name, _, _ := strings.Cut(what, ";") // the licence
		return []string{filesHost + "/wiki/Special:Redirect/file/" + url.PathEscape(name) + "?width=250"}
	}
	hosts := []string{what, "www." + what}
	if strings.HasPrefix(what, "www.") {
		hosts = hosts[:1]
	}
	if first, rest, _ := strings.Cut(what, "."); strings.Contains(rest, ".") && slices.Contains(parts, first) {
		hosts = append(hosts, rest, "www."+rest)
	} else if len(hosts) == 2 && strings.HasSuffix(what, ".com") {
		hosts = append(hosts, "ir."+what, "investors."+what, "investor."+what)
	}
	for i, h := range hosts {
		hosts[i] = iconsHost + "/ip3/" + h + ".ico"
	}
	return hosts
}

var parts = []string{"ir", "investor", "investors", "news", "newsroom", "corporate", "corp", "about", "global", "en"}

// trim forgets what was looked at longest ago when there is too much. The
// caller holds s.mu.
func (s *Service) trim() {
	for symbol := range s.kept.Plans {
		if len(s.kept.Plans) <= maxItems {
			break
		}
		delete(s.kept.Plans, symbol)
	}
	total := 0
	steps := make([]string, 0, len(s.kept.Marks))
	for step, m := range s.kept.Marks {
		total += m.Bytes
		steps = append(steps, step)
	}
	if total <= maxKept && len(steps) <= maxItems {
		return
	}
	slices.SortFunc(steps, func(a, b string) int { return int((s.kept.Marks[a].Until - s.kept.Marks[b].Until) / 1000) })
	for len(steps) > 0 && (total > maxKept*9/10 || len(steps) > maxItems*9/10) {
		total -= s.kept.Marks[steps[0]].Bytes
		delete(s.kept.Marks, steps[0])
		steps = steps[1:]
	}
	s.sweep()
}

// sweep removes the pictures no step has. The caller holds s.mu, or is alone.
func (s *Service) sweep() {
	used := map[string]bool{"index.json": true}
	for _, m := range s.kept.Marks {
		used[m.File+".png"] = true
	}
	list, _ := os.ReadDir(s.conf.Dir)
	for _, f := range list {
		if stem, ok := strings.CutSuffix(f.Name(), ".png"); ok && fileName.MatchString(stem) && !used[f.Name()] {
			_ = os.Remove(s.path(f.Name()))
		}
	}
}

func (s *Service) write() {
	data, err := json.Marshal(s.kept)
	if err == nil {
		err = fsutil.WriteFileAtomic(s.path("index.json"), data)
	}
	if err != nil {
		log.Print("logos: the index could not be written")
	}
}

// Tried says what became of every step of a symbol, for a look at all of them.
func (s *Service) Tried(symbol string) []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []string
	for _, step := range s.kept.Plans[symbol].Steps {
		if m := s.kept.Marks[step]; m != nil {
			why := "found"
			if m.File == "" {
				why = m.Why
			}
			if _, licence, ok := strings.Cut(step, ";"); ok {
				why += ", " + licence
			}
			out = append(out, m.From+": "+why)
		}
	}
	return out
}
