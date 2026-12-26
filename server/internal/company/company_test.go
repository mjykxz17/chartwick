package company

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func reportOf(t *testing.T, name string) Financials {
	t.Helper()
	file, err := os.Open("testdata/facts-" + name + ".json")
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	_, all, err := readFacts(file, tags)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := all["us-gaap:InventoryNet"]; ok {
		t.Error("a tag nobody asked for was kept")
	}
	return all.report()
}

func at(t *testing.T, list []Period, end string) Period {
	t.Helper()
	for _, p := range list {
		if p.End == end {
			return p
		}
	}
	t.Fatalf("no period until %s", end)
	return Period{}
}

func is(v *float64, want float64) bool { return v != nil && math.Abs(*v-want) < 1e-6*math.Abs(want) }

// The figures are those of the companies' own reports.
func TestReportsOfRealCompanies(t *testing.T) {
	f := reportOf(t, "aapl")
	year := at(t, f.Years, "2026-09-26")
	if f.Currency != "USD" || !is(year.Revenue, 478834e6) || !is(year.Income, 132175e6) || !is(year.EPS, 8.98) || !is(year.Assets, 404548e6) || year.Derived {
		t.Errorf("Apple's year %+v", year)
	}
	q := at(t, f.Quarters, "2026-06-27")
	if !is(q.Revenue, 109417e6) || !is(q.EPS, 2.02) || q.Derived {
		t.Errorf("a quarter %+v", q)
	}
	// 478,834 less 364,357 of nine months; its earnings a share are not told.
	q = at(t, f.Quarters, "2026-09-26")
	if !is(q.Revenue, 114477e6) || !is(q.Income, 30711e6) || q.EPS != nil || !q.Derived {
		t.Errorf("the last quarter %+v", q)
	}
	// The cash flow is told from the begin of the year only: 82,627 less 53,925.
	if q = at(t, f.Quarters, "2026-03-28"); !is(q.Cash, 28702e6) || q.Derived {
		t.Errorf("cash of a quarter %+v", q)
	}
	if f.EPS12 == nil || f.EPS12.Value != 8.98 || f.Filed != "2026-11-03" {
		t.Errorf("eps %+v filed %s", f.EPS12, f.Filed)
	}

	// A bank that has one tag for the years and another for the quarters.
	f = reportOf(t, "jpm")
	if y, q := at(t, f.Years, "2025-12-31"), at(t, f.Quarters, "2026-09-30"); !is(y.Revenue, 182447e6) || !is(q.Revenue, 50172e6) {
		t.Errorf("JPMorgan %+v %+v", y, q)
	}
	// 20.02 of 2025, and nine months of 2026 for those of 2025.
	if f.EPS12 == nil || f.EPS12.Date != "2026-09-30" || math.Abs(f.EPS12.Value-23.84) > 0.001 || f.EPS12.Filed != "2026-02-13" {
		t.Errorf("twelve months %+v", f.EPS12)
	}

	// Yearly reports in Taiwan dollars, with some figures in US dollars too.
	f = reportOf(t, "tsm")
	if y := at(t, f.Years, "2024-12-31"); f.Currency != "TWD" || !is(y.Revenue, 2894307700000) || !is(y.Income, 1158380200000) || len(f.Quarters) != 0 || f.EPS12 != nil {
		t.Errorf("TSMC %s %+v %d %+v", f.Currency, y, len(f.Quarters), f.EPS12)
	}
}

func TestAReaderStopsAtNonsense(t *testing.T) {
	for _, s := range []string{"", "[]", `{"facts":[]}`, `{"facts":{"us-gaap":{"Revenues":{"units":7}}}}`, `{"facts":{"us-gaap":{"Revenues":{"un`, "<html>"} {
		if _, _, err := readFacts(strings.NewReader(s), tags); err == nil {
			t.Errorf("%q was read", s)
		}
	}
	bad := 1e300
	s := seriesOf([]fact{{End: "x", Value: &bad, Filed: "2026-01-01"}, {Start: "2026-01-01", End: "2026-03-31", Filed: "2026-05-01"}}, true, false)
	if len(s.days)+len(s.quarters)+len(s.years) != 0 {
		t.Errorf("%+v", s)
	}
}

// web answers from testdata; asked counts.
func web(t *testing.T, answers map[string]string) (*Web, *atomic.Int32) {
	t.Helper()
	var asked atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		if ua := r.Header.Get("User-Agent"); ua != "chartwick/1.0" || r.Header.Get("Cookie") != "" {
			t.Errorf("as %q", ua)
		}
		for part, file := range answers {
			if !strings.Contains(r.URL.Path+"?"+r.URL.RawQuery, part) {
				continue
			}
			var code int
			if n, _ := fmt.Sscanf(file, "status %d", &code); n == 1 {
				w.WriteHeader(code)
				return
			}
			if text, ok := strings.CutPrefix(file, "text "); ok {
				_, _ = io.WriteString(w, text)
				return
			}
			http.ServeFile(w, r, filepath.Join("testdata", file))
			return
		}
		w.WriteHeader(404)
	}))
	t.Cleanup(srv.Close)
	out := NewWeb()
	out.SEC, out.Eastmoney, out.Wikipedia, out.WikipediaZh, out.CoinGecko, out.Google, out.Yahoo = srv.URL, srv.URL, srv.URL, srv.URL, srv.URL, srv.URL, srv.URL
	return out, &asked
}

func TestProfile(t *testing.T) {
	all := map[string]string{"ORGPROFILE": "eastmoney-AAPL.json", "/submissions/CIK0000320193": "submissions-aapl.json", "titles=Apple+Inc.": "wikipedia-Apple.json"}
	w, _ := web(t, all)
	p, err := w.Profile(context.Background(), "AAPL")
	if err != nil || p.Name != "Apple Inc." || p.ShortZh != "苹果" || p.Industry != "Electronic Computers" || p.Employees != 167000 || p.Founded != "1977-01-03" ||
		p.Website != "https://www.apple.com" || p.ISIN != "US0378331005" || p.Receipt || !strings.HasSuffix(p.AboutURL, "/wiki/Apple_Inc.") || p.AboutZhBy != "Eastmoney" ||
		!strings.HasPrefix(p.About, "Apple Inc. is an American") || !strings.HasPrefix(p.AboutZh, "苹果公司") || len(p.Sources) != 3 {
		t.Errorf("%v %+v", err, p)
	}
	// Without Eastmoney there is the SEC's name; the answer is a part.
	all["ORGPROFILE"] = "status 500"
	w, _ = web(t, all)
	var part partError
	if p, err = w.Profile(context.Background(), "AAPL"); !errors.As(err, &part) || p.Name != "Apple Inc." || p.ShortZh != "" || len(p.Sources) != 2 {
		t.Errorf("%v %+v", err, p)
	}
	// The company's filings name another symbol than MSFT.
	w, _ = web(t, map[string]string{"/submissions/": "submissions-aapl.json", "ORGPROFILE": `text {"result":null}`})
	if _, err = w.Profile(context.Background(), "MSFT"); !errors.Is(err, ErrNone) {
		t.Errorf("%v", err)
	}
	// The page now belongs to another item: the title was given away.
	w, _ = web(t, map[string]string{"ORGPROFILE": "eastmoney-AAPL.json", "/submissions/": "submissions-aapl.json",
		"titles=": `text {"query":{"pages":[{"title":"Apple Inc.","extract":"An apple is a round fruit that grows on trees in many parts of the world.","pageprops":{"wikibase_item":"Q89"}}]}}`})
	if p, err = w.Profile(context.Background(), "AAPL"); err != nil || p.About+p.AboutURL != "" || len(p.Sources) != 2 {
		t.Errorf("took %q %v", p.About, err)
	}
	// Without the SEC's word for the number no article is asked for.
	w, asked := web(t, map[string]string{"ORGPROFILE": "eastmoney-AAPL.json", "/submissions/": "status 500", "titles=": "wikipedia-Apple.json"})
	if p, _ = w.Profile(context.Background(), "AAPL"); p.Name == "" || p.About != "" || asked.Load() != 2 {
		t.Errorf("%+v after %d requests", p, asked.Load())
	}
	// In Chinese, where Eastmoney has nothing to say.
	w, _ = web(t, map[string]string{"ORGPROFILE": `text {"result":null}`, "/submissions/": "submissions-aapl.json", "titles=Apple+Inc.": "status 404",
		"variant=zh-cn": `text {"query":{"pages":[{"title":"苹果公司","extract":"苹果公司（ ; ）是一家美国跨国科技公司，总部位于加利福尼亚州库比蒂诺，设计和销售消费电子产品。","pageprops":{"wikibase_item":"Q312"}}]}}`})
	if p, _ = w.Profile(context.Background(), "AAPL"); p.AboutZhBy != "Wikipedia" || !strings.HasPrefix(p.AboutZh, "苹果公司是") || p.AboutZhURL == "" {
		t.Errorf("%+v", p)
	}
}

func TestTheTableOfArticles(t *testing.T) {
	all := articleOf()
	if len(all) < 1000 {
		t.Fatalf("%d companies", len(all))
	}
	for cik, want := range map[int]string{320193: "Apple Inc.", 19617: "JPMorgan Chase", 1046179: "TSMC", 1652044: "Alphabet Inc."} {
		if all[cik].en != want || !strings.HasPrefix(all[cik].item, "Q") {
			t.Errorf("%d: %+v", cik, all[cik])
		}
	}
}

func TestTextsAndLinks(t *testing.T) {
	for in, want := range map[string]string{
		"www.apple.com": "https://www.apple.com", "http://Example.com/ir/": "http://example.com/ir", "": "", "javascript:alert(1)": "", "https://a@example.com": "",
		"127.0.0.1": "", "localhost": "", "https://example.com:81": "",
	} {
		if got := website(in); got != want {
			t.Errorf("website(%q) = %q", in, got)
		}
	}
	for in, want := range map[string]string{
		"https://example.com/a?b=c": "https://example.com/a?b=c", "http://example.com/a": "", "javascript:alert(1)": "", "data:text/html,x": "", "//example.com": "", "https://u:p@example.com/": "",
	} {
		if got := articleURL(in); got != want {
			t.Errorf("articleURL(%q) = %q", in, got)
		}
	}
	for in, want := range map[string]string{
		"Avis Budget Group, Inc.": "Avis Budget Group", "Taiwan Semiconductor Manufacturing Co., Ltd.": "Taiwan Semiconductor Manufacturing", "JPMorgan Chase & Co.": "JPMorgan Chase",
		"Anthropic, PBC": "Anthropic", "Alibaba Group Holding Limited": "Alibaba Group", "Visa Inc.": "Visa",
	} {
		if got := plainName(in); got != want {
			t.Errorf("plainName(%q) = %q", in, got)
		}
	}
	if got := clean("  a\n\tb \u202e\x00c  ", 80); got != "a b c" {
		t.Errorf("%q", got)
	}
	if got := clean("汉字汉字汉字", 4); got != "汉字汉…" {
		t.Errorf("%q", got)
	}
}

func TestNews(t *testing.T) {
	w, _ := web(t, map[string]string{"/rss/search": "google.xml", "/rss/2.0/headline": "yahoo.xml"})
	list, err := w.News(context.Background(), Query{Words: "AAPL stock", Code: "AAPL"})
	if err != nil || len(list) < 4 || list[0].Source != "Google News" {
		t.Fatalf("%v %+v", err, list)
	}
	for i, h := range list {
		if strings.HasSuffix(h.Title, "- "+h.Paper) || h.Paper == "" || !strings.HasPrefix(h.URL, "https://news.google.com/") || i > 0 && h.Time > list[i-1].Time {
			t.Errorf("%+v", h)
		}
	}
	// Chinese papers: these are none, so the second source is asked.
	if list, err = w.News(context.Background(), Query{Words: "苹果", Zh: true, Code: "AAPL"}); err != nil || len(list) != 3 || list[0].Source != "Yahoo Finance" {
		t.Errorf("%v %+v", err, list)
	}
	const odd = `text <rss><channel>
	 <item><title>&lt;script&gt;x&lt;/script&gt; &amp;amp; y</title><link>https://example.com/1</link><pubDate>Tue, 22 Dec 2026 15:33:28 GMT</pubDate></item>
	 <item><title>bad link</title><link>javascript:alert(1)</link><pubDate>Tue, 22 Dec 2026 15:33:28 GMT</pubDate></item>
	 <item><title>no date</title><link>https://example.com/2</link></item>
	 <item><title>Apple (AAPL) Stock Price, Quote, News &amp; History</title><link>https://example.com/3</link><pubDate>Tue, 22 Dec 2026 15:33:28 GMT</pubDate></item></channel></rss>`
	w, _ = web(t, map[string]string{"/rss/search": odd})
	if list, err = w.News(context.Background(), Query{Words: "x"}); err != nil || len(list) != 1 || list[0].Title != "<script>x</script> & y" {
		t.Errorf("%v %+v", err, list)
	}
	w, _ = web(t, map[string]string{"/rss/search": "status 503", "/rss/2.0/headline": "yahoo.xml"})
	if list, err = w.News(context.Background(), Query{Words: "x", Code: "AAPL"}); err != nil || len(list) != 3 {
		t.Errorf("the second source: %v %d", err, len(list))
	}
}

func TestAHostThatRefusesIsLeftAlone(t *testing.T) {
	w, asked := web(t, map[string]string{"/coins/": "status 429"})
	for range 3 {
		if _, err := w.Coins(context.Background()); err == nil {
			t.Error("no error")
		}
	}
	if n := asked.Load(); n != 1 {
		t.Errorf("asked %d times", n)
	}
}

func TestAnAnswerHasALimit(t *testing.T) {
	w, _ := web(t, map[string]string{"/coins/": `text [{"name":"` + strings.Repeat("x", maxReply) + `"}]`})
	if _, err := w.Coins(context.Background()); err == nil || !strings.Contains(err.Error(), "longer than") {
		t.Errorf("%v", err)
	}
}

// Three bytes of an answer can be a fact of 56 in memory, and a stream has no other end.
func TestFactsWithoutEndAreRefused(t *testing.T) {
	names := []string{"Assets", "Liabilities", "NetIncomeLoss", "ProfitLoss", "StockholdersEquity", "SalesRevenueNet", "Revenues", "OperatingIncomeLoss"}
	many := func(n int) string { return strings.TrimSuffix(strings.Repeat("{},", n), ",") }
	small := ""
	for _, tag := range names {
		small += `,"` + tag + `":{"units":{"USD":[` + many(500_000) + `]}}`
	}
	for name, body := range map[string]string{
		"one tag":   `{"facts":{"us-gaap":{"Assets":{"units":{"USD":[` + many(12_000_000) + `]}}}}}`,
		"many tags": `{"facts":{"us-gaap":{` + small[1:] + `}}}`,
		"other tag": `{"facts":{"us-gaap":{"Other":[` + many(12_000_000) + `]}}}`,
	} {
		var a, b runtime.MemStats
		runtime.ReadMemStats(&a)
		_, _, err := readFacts(strings.NewReader(body), tags, moreTags)
		runtime.ReadMemStats(&b)
		took := (b.TotalAlloc - a.TotalAlloc) >> 20
		t.Logf("%s: %d MB for %d, err=%v", name, took, len(body)>>20, err)
		if err == nil || took > 250 {
			t.Errorf("%s: %d MB, err=%v", name, took, err)
		}
	}
}

type mock struct {
	Source
	asked   atomic.Int32
	profile func() (Profile, error)
}

func (m *mock) Profile(context.Context, string) (Profile, error) { m.asked.Add(1); return m.profile() }
func (m *mock) Coins(context.Context) ([]Coin, error) {
	return []Coin{{Code: "BTC", Name: "Bitcoin"}, {Code: "BTC", Name: "Another"}}, nil
}
func (m *mock) News(_ context.Context, q Query) ([]Headline, error) {
	return []Headline{{Title: q.Words}}, nil
}

func TestTheCache(t *testing.T) {
	now := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)
	dir := t.TempDir()
	m := &mock{profile: func() (Profile, error) { return Profile{Name: "A"}, nil }}
	s, err := New(m, dir, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if r := s.Profile(ctx, "US:AAPL"); r.Status != "ok" || r.Data == nil || r.Data.Name != "A" || r.AsOf != now.Unix() {
		t.Fatalf("%+v", r)
	}
	s.Profile(ctx, "US:AAPL")
	if s, _ = New(m, dir, func() time.Time { return now }); s.Profile(ctx, "US:AAPL").Status != "ok" || m.asked.Load() != 1 {
		t.Errorf("asked %d times", m.asked.Load())
	}
	// After a refusal what was known stays, with the date it is of.
	then := now
	now = now.Add(31 * day)
	m.profile = func() (Profile, error) { return Profile{}, errors.New("refused") }
	s.Profile(ctx, "US:AAPL")
	for i := 0; m.asked.Load() < 2 && i < 200; i++ {
		time.Sleep(5 * time.Millisecond)
	}
	time.Sleep(20 * time.Millisecond)
	if r := s.Profile(ctx, "US:AAPL"); r.Data == nil || r.AsOf != then.Unix() || m.asked.Load() != 2 {
		t.Errorf("%+v, asked %d times", r, m.asked.Load())
	}
	if r := s.Profile(ctx, "US:MU"); r.Status != "unavailable" || r.Data != nil {
		t.Errorf("%+v", r)
	}
	m.profile = func() (Profile, error) { return Profile{}, ErrNone }
	if r := s.Profile(ctx, "US:SPY"); r.Status != "none" {
		t.Errorf("%+v", r)
	}
	asked := m.asked.Load()
	if r := s.Profile(ctx, "BITSTAMP:BTCUSD"); r.Status != "none" || m.asked.Load() != asked {
		t.Errorf("%+v", r)
	}
	if r := s.Coin(ctx, "BITSTAMP:BTCUSD", "btc"); r.Data == nil || r.Data.Name != "Bitcoin" || r.Symbol != "BITSTAMP:BTCUSD" {
		t.Errorf("%+v", r)
	}
	if r := s.Coin(ctx, "X:FOOUSD", "FOO"); r.Status != "none" {
		t.Errorf("%+v", r)
	}
	data, _ := json.Marshal(s.Coin(ctx, "X:FOOUSD", "FOO"))
	if strings.Contains(string(data), "data") {
		t.Errorf("%s", data)
	}
}

func TestWaitingForWhatIsNew(t *testing.T) {
	now := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)
	c, err := newCache[int]("test", "", 10, func() time.Time { return now }, ages{whole: time.Minute, none: time.Minute})
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	ask := func(context.Context) (int, error) { n++; return n, nil }
	c.get(context.Background(), "a", ask)
	now = now.Add(2 * time.Minute)
	if r := c.want(context.Background(), "a", true, ask); r.Data == nil || *r.Data != 2 || r.AsOf != now.Unix() {
		t.Errorf("%+v", r)
	}
	// Refused: the old one, with its date.
	then := now
	now = now.Add(2 * time.Minute)
	if r := c.want(context.Background(), "a", true, func(context.Context) (int, error) { return 0, errors.New("refused") }); r.Data == nil || *r.Data != 2 || r.AsOf != then.Unix() {
		t.Errorf("%+v", r)
	}
}

// More are asked for at once than are kept: each has its answer all the same.
func TestManyAtOnce(t *testing.T) {
	for range 50 {
		c, err := newCache[int]("test", "", 10, time.Now, ages{whole: time.Minute, none: time.Minute})
		if err != nil {
			t.Fatal(err)
		}
		var all sync.WaitGroup
		for n := range 40 {
			all.Go(func() {
				r := c.get(context.Background(), fmt.Sprint(n), func(context.Context) (int, error) { return n, nil })
				if r.Data == nil || *r.Data != n {
					t.Errorf("%d: %+v", n, r)
				}
			})
		}
		all.Wait()
	}
}

func TestWhatHeadlinesAreLookedForWith(t *testing.T) {
	m := &mock{profile: func() (Profile, error) { return Profile{Name: "Avis Budget Group, Inc.", ShortZh: "安飞士"}, nil }}
	s, err := New(m, t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	words := func(sub Subject, zh bool) string { return (*s.News(context.Background(), sub, zh).Data)[0].Title }
	for _, x := range []struct {
		sub    Subject
		en, zh string
	}{
		{Subject{Symbol: "US:CAR", Kind: "stock", Code: "CAR"}, `"Avis Budget Group" stock`, "安飞士 股票"},
		{Subject{Symbol: "BITSTAMP:BTCUSD", Kind: "crypto", Code: "BTCUSD", Base: "BTC"}, "Bitcoin crypto", "比特币"},
		{Subject{Symbol: "TVC:SPX", Kind: "index", Code: "SPX", Name: "S&P 500"}, "S&P 500", "标普500"},
		{Subject{Symbol: "FX:EURUSD", Kind: "fx", Code: "EURUSD"}, "EUR/USD", "欧元 美元"},
	} {
		if en, zh := words(x.sub, false), words(x.sub, true); en != x.en || zh != x.zh {
			t.Errorf("%s: %q %q", x.sub.Symbol, en, zh)
		}
	}
}

func TestARefusalRests(t *testing.T) {
	w, asked := web(t, map[string]string{"/rss/search": "status 502"})
	for range 3 {
		if _, err := w.Search(context.Background(), "a", 1, false); !errors.Is(err, ErrRefused) {
			t.Errorf("%v", err)
		}
	}
	if asked.Load() != 1 {
		t.Errorf("asked %d times", asked.Load())
	}
	h := &host{rest: time.Hour}
	for _, want := range []time.Duration{1, 2, 4, 8, 12, 12} {
		h.refuse()
		if got := time.Until(h.until).Round(time.Minute); got != want*time.Hour {
			t.Errorf("%v, want %d hours", got, want)
		}
	}
}

func TestReadFeed(t *testing.T) {
	const feed = `<?xml version="1.0"?><rss><channel><title>x</title>
	<item><title><![CDATA[ Rates &amp; <b>more</b> ]]></title><link>https://bank.example/a</link><pubDate>Wed, 16 Dec 2026 15:00:00 +0100</pubDate></item>
	<item><title>Newer</title><link>https://bank.example/b</link><pubDate>Wed, 16 Dec 2026 15:00:00 GMT</pubDate></item>
	<item><title>Not safe</title><link>javascript:alert(1)</link><pubDate>Wed, 16 Dec 2026 15:00:00 GMT</pubDate></item>
	<item><title>No time</title><link>https://bank.example/c</link></item></channel></rss>`
	list, err := ReadFeed(strings.NewReader(feed), "Bank", "Bank")
	if err != nil || len(list) != 2 || list[0].Title != "Newer" || list[0].Paper != "Bank" || list[1].Time != list[0].Time-3600 {
		t.Errorf("%v %+v", err, list)
	}
	for _, bad := range []string{"", "<html><item></item></html>", feed[:300]} {
		if _, err := ReadFeed(strings.NewReader(bad), "Bank", "Bank"); err == nil {
			t.Errorf("%.20q was read", bad)
		}
	}
}
