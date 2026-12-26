package logos

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"chartwick/internal/fetch"
)

func TestCoinsAndShares(t *testing.T) {
	picture := pngOf(t, paint(64, 64, red, white, 20))
	const bn, mx = "https://bin.bnbstatic.com", "https://public.mocortech.com"
	w := newWorld(t, func(rw http.ResponseWriter, r *http.Request) {
		body := map[string]string{
			"/bapi/asset/v2/public/asset/asset/get-all-asset": `{"data":[{"assetCode":"ZZB","logoUrl":"` + bn + `/zzb.png"},{"assetCode":"ZZSHARE","logoUrl":"` + bn + `/wrong.png"},{"assetCode":"EVIL","logoUrl":"https://elsewhere.test/x.png"}]}`,
			"/api/v1/contract/detail": `{"data":[{"baseCoin":"ZZM","baseCoinIconUrl":"` + mx + `/zzm.png","type":1},` +
				`{"baseCoin":"ZZSHARESTOCK","baseCoinIconUrl":"` + mx + `/share.png","type":2,"conceptPlate":["mc-trade-zone-usstocks"]},` +
				`{"baseCoin":"ZZOTHERSTOCK","baseCoinIconUrl":"` + mx + `/abroad.png","type":2,"conceptPlate":["mc-trade-zone-jpstocks"]}]}`,
			"/api/v2/spot/public/symbols":  `{"data":[{"symbol":"RZZSHAREUSDT","baseCoin":"rZZSHARE"},{"symbol":"ZZBUSDT","baseCoin":"ZZB"}]}`,
			"/api/v2/mix/market/contracts": `{"data":[{"symbol":"ZZSHAREUSDT","baseCoin":"ZZSHARE","isRwa":"YES"},{"symbol":"ZZBUSDT","baseCoin":"ZZB","isRwa":"NO"}]}`,
			"/spot/ZZBUSDT":                `x "{\"bgSymbol\":\"ZZB\",\"id\":\"1\",\"logo\":\"https:\/\/img.bgstatic.com\/own.png\"}"`,
		}[r.URL.Path]
		switch {
		case body != "":
			_, _ = rw.Write([]byte(body))
		case strings.HasSuffix(r.URL.Path, ".png"):
			_, _ = rw.Write(picture)
		default:
			http.NotFound(rw, r)
		}
	})
	for _, h := range append([]string{bitgetHost, bitgetPages, binanceHost, mexcHost}, pictureHosts...) {
		w.conf.hosts[h] = fetch.New(w.ts.URL, 0, time.Hour)
	}
	s := w.open(t)
	for symbol, want := range map[string]string{
		"BITGET:ZZBUSDT": "/own.png", "BITGET:ZZBUSDT.P": "/own.png", // its own exchange's
		"ZZBUSDT": "/zzb.png", "BYBIT:1000ZZBUSDT.P": "/zzb.png", "HYPERLIQUID:kZZBUSDC.P": "/zzb.png",
		"MEXC:ZZMUSDT.P": "/zzm.png", "BITSTAMP:ZZMUSD": "/zzm.png",
		"US:ZZSHARE": "/share.png", "BITGET:ZZSHAREUSDT.P": "/share.png", "BITGET:RZZSHAREUSDT": "/share.png", "MEXC:ZZSHARESTOCKUSDT.P": "/share.png",
		"US:ZZOTHER": "", "EVILUSDT": "", "NOBODYUSDT": "",
	} {
		a, tried := ask(t, s, symbol), strings.Join(s.Tried(symbol), " ")
		if want == "" && a.State == Found || want != "" && (a.State != Found || !strings.Contains(tried, want+": found")) {
			t.Errorf("%s: %v by %q, want %q", symbol, a.State, tried, want)
		}
	}
	n := 0
	for _, p := range w.asked {
		if p == "/api/v1/contract/detail" {
			n++
		}
		if p == "/wrong.png" {
			t.Error("a share was given the picture of a coin")
		}
	}
	if n != 1 {
		t.Errorf("the list was read %d times", n)
	}
}
