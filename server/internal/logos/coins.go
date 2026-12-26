package logos

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"candle/market"

	"chartwick/internal/fetch"
	"chartwick/internal/fsutil"
)

// The pictures of coins are those of the exchange a pair is on, where it has
// some that can be read; else Binance's, then MEXC's. MEXC also has shares.
const (
	bitgetHost  = "https://api.bitget.com"
	bitgetPages = "https://www.bitget.com"
	bitgetFiles = "https://img.bgstatic.com"
	binanceHost = "https://www.binance.com"
	mexcHost    = "https://contract.mexc.com"

	listAge   = 7 * 24 * time.Hour
	listAgain = time.Hour // after a failure
)

var pictureHosts = []string{bitgetFiles, "https://bin.bnbstatic.com", "https://ex.bnbstatic.com", "https://public.mocortech.com"}

// listed is something by code or symbol, and until when it is good.
type listed struct {
	Items map[string]string `json:"items"`
	Until int64             `json:"until"`
}

type coinBook struct {
	mu    sync.Mutex
	lists map[string]listed // by the names in readers
}

var (
	errNoHost = errors.New("not a host to be asked")
	errNoList = errors.New("logos: a list of an exchange is missing")
	// bitgetCoin is in the page of a pair, which has it as text within text.
	bitgetCoin = regexp.MustCompile(`"bgSymbol":"([^"]+)"[^{}]*?"logo":"(https://img\.bgstatic\.com/[^"\s]+)"`)
)

var readers = map[string]func(*Service, context.Context) (map[string]string, error){
	"binance": (*Service).binanceCoins,
	"mexc":    (*Service).mexcAll,
	"bitget":  (*Service).bitgetShares,
}

// notShares are perpetuals of Bitget's that are something else than the US
// ticker of that name: crude oil is no Colgate, and BYD no Boyd Gaming.
var notShares = map[string]bool{"CL": true, "BZ": true, "BYD": true, "ANT": true, "LT": true, "ITC": true, "TCS": true, "KIA": true}

// isCoin is whether symbol is a pair or a perpetual of a crypto exchange.
func isCoin(symbol string) bool {
	return !market.IsListed(symbol) && !market.IsBiquote(symbol) && !market.IsOanda(symbol)
}

// find goes through the steps of a symbol up to the first that has a picture.
func (s *Service) find(ctx context.Context, symbol string) ([]string, error) {
	if isCoin(symbol) {
		return s.findCoin(ctx, symbol)
	}
	steps, err := s.findListed(ctx, symbol)
	code, us := strings.CutPrefix(symbol, "US:")
	if err != nil || !us || s.anyFound(steps) {
		return steps, err
	}
	if name, _, err := s.conf.Name(symbol); name == "" || err != nil {
		return steps, err
	}
	all, err := s.list(ctx, "mexc")
	if errors.Is(err, errNoHost) {
		return steps, nil
	}
	if err != nil {
		return nil, err
	}
	return s.try(ctx, steps, all["us:"+strings.ReplaceAll(code, "-", "")])
}

// findCoin has for a pair that stands for a share the logo of the share, never
// that of a coin with the same name.
func (s *Service) findCoin(ctx context.Context, symbol string) ([]string, error) {
	base := baseOf(market.Code(symbol))
	mexc, err := s.list(ctx, "mexc")
	if err != nil {
		return nil, err
	}
	keys := []string{strings.ToUpper(base), withoutThousands(base)}
	first := ""
	switch {
	case strings.HasPrefix(symbol, "BITGET:"):
		shares, err := s.list(ctx, "bitget")
		if err != nil {
			return nil, err
		}
		if code := shares[symbol]; code != "" {
			return s.findShare(ctx, code, market.IsPerp(symbol), mexc)
		}
		if first, err = s.bitgetPicture(ctx, base); ctx.Err() != nil {
			return nil, err
		}
	case strings.HasPrefix(symbol, "MEXC:"):
		if at := mexc["share:"+strings.TrimSuffix(keys[0], "STOCK")]; at != "" && mexc["coin:"+keys[0]] == "" {
			return s.try(ctx, []string{}, at)
		}
		first = mexc["coin:"+keys[0]]
	}
	binance, err := s.list(ctx, "binance")
	if err != nil && first == "" {
		return nil, err
	}
	tries := []string{first}
	for _, k := range keys {
		tries = append(tries, binance[k])
	}
	for _, k := range keys {
		tries = append(tries, mexc["coin:"+k])
	}
	return s.try(ctx, []string{}, tries...)
}

func (s *Service) findShare(ctx context.Context, code string, perp bool, mexc map[string]string) ([]string, error) {
	code = strings.TrimSuffix(code, "STOCK")
	steps := []string{}
	if !perp || !notShares[code] {
		us := code
		if us == "BRKA" || us == "BRKB" {
			us = us[:3] + "-" + us[3:]
		}
		name, _, err := s.conf.Name("US:" + us)
		if err != nil {
			return nil, err
		}
		if name != "" {
			if steps, err = s.find(ctx, "US:"+us); err != nil || s.anyFound(steps) {
				return steps, err
			}
		}
	}
	if !perp { // a spot pair has a US ticker
		return steps, nil
	}
	return s.try(ctx, steps, mexc["share:"+code])
}

// try adds addresses to steps up to the first with a picture.
func (s *Service) try(ctx context.Context, steps []string, addresses ...string) ([]string, error) {
	for _, at := range addresses {
		if at == "" || slices.Contains(steps, "at:"+at) {
			continue
		}
		steps = append(steps, "at:"+at)
		if ok, err := s.get(ctx, "at:"+at); ok || err != nil {
			return steps, err
		}
	}
	return steps, nil
}

func (s *Service) anyFound(steps []string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.ContainsFunc(steps, func(step string) bool { m := s.kept.Marks[step]; return m != nil && m.File != "" })
}

// list is one of readers' at hand, read anew when it is old. A list is
// replaced, never changed.
func (s *Service) list(ctx context.Context, name string) (map[string]string, error) {
	b := &s.coins
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.lists == nil {
		if data, err := os.ReadFile(s.path("coins.json")); err != nil || json.Unmarshal(data, &b.lists) != nil || b.lists == nil {
			b.lists = map[string]listed{}
		}
	}
	l, now := b.lists[name], s.conf.Now()
	if l.Until <= now.UnixMilli() {
		got, err := readers[name](s, ctx)
		if errors.Is(err, errNoHost) || ctx.Err() != nil {
			return nil, err
		}
		if l.Until = now.Add(listAgain).UnixMilli(); err == nil {
			l = listed{Items: got, Until: now.Add(listAge).UnixMilli()}
		}
		b.lists[name] = l
		if data, err := json.Marshal(b.lists); err == nil {
			_ = fsutil.WriteFileAtomic(s.path("coins.json"), data)
		}
	}
	if len(l.Items) == 0 {
		return nil, errNoList
	}
	return l.Items, nil
}

func (s *Service) ask(ctx context.Context, host, path string) ([]byte, error) {
	h := s.conf.hosts[host]
	if h == nil {
		return nil, errNoHost
	}
	return h.Get(ctx, path, 16<<20)
}

func (s *Service) askJSON(ctx context.Context, host, path string, to any) error {
	data, err := s.ask(ctx, host, path)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, to)
}

// ours is an address of a picture where one may be fetched, else "".
func ours(at string) string {
	for _, h := range pictureHosts {
		if strings.HasPrefix(at, h+"/") && !strings.ContainsAny(at, " \t\r\n") {
			return at
		}
	}
	return ""
}

func (s *Service) binanceCoins(ctx context.Context) (map[string]string, error) {
	var got struct {
		Data []struct {
			Code string `json:"assetCode"`
			Logo string `json:"logoUrl"`
		} `json:"data"`
	}
	if err := s.askJSON(ctx, binanceHost, "/bapi/asset/v2/public/asset/asset/get-all-asset", &got); err != nil {
		return nil, err
	}
	out := map[string]string{}
	for _, c := range got.Data {
		if at := ours(c.Logo); at != "" {
			out[strings.ToUpper(c.Code)] = at
		}
	}
	return out, nil
}

// mexcAll are MEXC's as "coin:BTC", "share:SAMSUNG" and, of those listed in the
// US, "us:JPM".
func (s *Service) mexcAll(ctx context.Context) (map[string]string, error) {
	var got struct {
		Data []struct {
			Base   string   `json:"baseCoin"`
			Icon   string   `json:"baseCoinIconUrl"`
			Type   int      `json:"type"` // 2: no coin
			Plates []string `json:"conceptPlate"`
		} `json:"data"`
	}
	if err := s.askJSON(ctx, mexcHost, "/api/v1/contract/detail", &got); err != nil {
		return nil, err
	}
	out := map[string]string{}
	for _, c := range got.Data {
		at, code := ours(c.Icon), strings.ToUpper(c.Base)
		if at == "" || code == "" {
			continue
		}
		if c.Type != 2 {
			out["coin:"+code] = at
			continue
		}
		code = strings.TrimSuffix(code, "STOCK")
		out["share:"+code] = at
		if slices.Contains(c.Plates, "mc-trade-zone-usstocks") || slices.Contains(c.Plates, "mc-trade-zone-ETF") || code == "SPY" || code == "QQQ" {
			out["us:"+code] = at
		}
	}
	return out, nil
}

// bitgetShares are the pairs that stand for a share, a fund or a raw material,
// "BITGET:AAPLUSDT.P" → "AAPL".
func (s *Service) bitgetShares(ctx context.Context) (map[string]string, error) {
	type answer struct {
		Data []struct {
			Symbol string `json:"symbol"`
			Base   string `json:"baseCoin"`
			Real   string `json:"isRwa"`
		} `json:"data"`
	}
	var spot, perps answer
	if err := s.askJSON(ctx, bitgetHost, "/api/v2/spot/public/symbols", &spot); err != nil {
		return nil, err
	}
	if err := s.askJSON(ctx, bitgetHost, "/api/v2/mix/market/contracts?productType=USDT-FUTURES", &perps); err != nil {
		return nil, err
	}
	out := map[string]string{}
	for _, p := range spot.Data { // rAAPL, with a small r
		if code, ok := strings.CutPrefix(p.Base, "r"); ok && code != "" && code == strings.ToUpper(code) {
			out["BITGET:"+p.Symbol] = code
		}
	}
	for _, p := range perps.Data {
		if p.Real == "YES" && p.Base != "PAXG" && p.Base != "XAUT" { // coins of gold
			out["BITGET:"+p.Symbol+".P"] = p.Base
		}
	}
	return out, nil
}

// bitgetPicture is in the page of the coin's spot pair: Bitget's interface for
// programs has no pictures.
func (s *Service) bitgetPicture(ctx context.Context, base string) (string, error) {
	if base == "" || strings.ContainsAny(base, "/?#%&") {
		return "", nil
	}
	page, err := s.ask(ctx, bitgetPages, "/spot/"+base+"USDT")
	if err != nil {
		return "", err
	}
	text := strings.NewReplacer(`\"`, `"`, `\/`, `/`, `\u002F`, `/`).Replace(string(page))
	for _, m := range bitgetCoin.FindAllStringSubmatch(text, -1) {
		if strings.EqualFold(m[1], base) {
			return ours(m[2]), nil
		}
	}
	return "", nil
}

// baseOf is the coin of a pair: BTC of BTCUSDT.
func baseOf(code string) string {
	for _, q := range []string{"USDT", "USDC", "FDUSD", "TUSD", "BUSD", "USDE", "USD", "EUR", "GBP", "JPY", "TRY", "BRL", "BTC", "ETH", "BNB"} {
		if base, ok := strings.CutSuffix(code, q); ok && base != "" {
			return base
		}
	}
	return ""
}

// withoutThousands is PEPE of 1000PEPE and kPEPE.
func withoutThousands(base string) string {
	if rest, ok := strings.CutPrefix(base, "k"); ok {
		return rest
	}
	if rest := strings.TrimLeft(strings.TrimPrefix(base, "1"), "0"); strings.HasPrefix(base, "1000") && rest != "" && rest[0] >= 'A' {
		return rest
	}
	return base
}

func coinHosts() map[string]*fetch.Host {
	out := map[string]*fetch.Host{}
	for _, h := range []string{bitgetHost, binanceHost, mexcHost} {
		out[h] = fetch.New(h, time.Second, 30*time.Minute)
	}
	out[bitgetPages] = fetch.New(bitgetPages, 400*time.Millisecond, 30*time.Minute)
	for _, h := range pictureHosts {
		out[h] = fetch.New(h, 60*time.Millisecond, 30*time.Minute)
	}
	for _, h := range out {
		h.Patience = 5
	}
	return out
}
