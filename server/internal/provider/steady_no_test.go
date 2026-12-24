package provider

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// Some sources refuse by closing the connection. One other address is asked,
// for a network can break too, and not all there are.
func TestAHangUpIsNearlyANo(t *testing.T) {
	var n atomic.Int32
	hang := func(http.ResponseWriter, *http.Request) { n.Add(1); panic(http.ErrAbortHandler) }
	s, url := twoPlaces(t, hang, hang)
	two := s.lookup
	s.lookup = func(ctx context.Context, h string) ([]netip.Addr, error) {
		l, err := two(ctx, h)
		return append(l, netip.MustParseAddr("127.0.0.4")), err
	}
	port := url[strings.LastIndex(url, ":")+1 : len(url)-1]
	l, err := net.Listen("tcp", "127.0.0.4:"+port)
	if err != nil {
		t.Skip(err)
	}
	srv := &http.Server{Handler: http.HandlerFunc(hang)}
	go srv.Serve(l)
	defer srv.Close()
	if _, _, _, err := ask(s, url); err == nil || n.Load() != 2 {
		t.Errorf("%v, asked %d times", err, n.Load())
	}
}

// An address that was better once may leave the source; what it refuses then
// must not count until the server starts anew.
func TestAKeptAddressThatRefusesIsLeft(t *testing.T) {
	var first, second atomic.Int32
	s, url := twoPlaces(t, func(w http.ResponseWriter, r *http.Request) {
		if first.Add(1) == 1 {
			<-r.Context().Done()
		}
		io.WriteString(w, "whole")
	}, func(w http.ResponseWriter, _ *http.Request) {
		if second.Add(1) > 1 {
			w.WriteHeader(http.StatusForbidden)
		}
		io.WriteString(w, "whole")
	})
	for i, want := range []int{200, 403, 200, 200} {
		if code, _, _, err := ask(s, url); err != nil || code != want {
			t.Errorf("%d: %d %v, want %d", i, code, err, want)
		}
	}
	if second.Load() != 2 {
		t.Errorf("asked %d times", second.Load())
	}
}

// The other address has to show a certificate of the source's name too.
func TestAnotherAddressIsChecked(t *testing.T) {
	for _, h2 := range []bool{false, true} {
		port := "0"
		var good atomic.Int32
		start := func(ip string, h http.HandlerFunc) *httptest.Server {
			l, err := net.Listen("tcp", net.JoinHostPort(ip, port))
			if err != nil {
				t.Skip("no second address on this machine: ", err)
			}
			_, port, _ = net.SplitHostPort(l.Addr().String())
			srv := httptest.NewUnstartedServer(h)
			srv.Listener.Close()
			srv.Listener, srv.EnableHTTP2 = l, h2
			srv.Config.ErrorLog = log.New(io.Discard, "", 0)
			srv.StartTLS()
			t.Cleanup(srv.Close)
			return srv
		}
		srv := start("127.0.0.2", func(_ http.ResponseWriter, r *http.Request) { <-r.Context().Done() })
		start("127.0.0.3", func(w http.ResponseWriter, _ *http.Request) { good.Add(1); io.WriteString(w, "whole") })
		pool := x509.NewCertPool()
		pool.AddCert(srv.Certificate()) // of example.com
		for host, dial := range map[string]string{"example.com": "127.0.0.2:" + port, "other.test": ""} {
			good.Store(0)
			tr := http.DefaultTransport.(*http.Transport).Clone()
			tr.Proxy = nil // none from the environment: a proxied request is not steadied
			tr.TLSClientConfig = &tls.Config{RootCAs: pool}
			tr.DialContext = func(ctx context.Context, network, _ string) (net.Conn, error) {
				if dial == "" {
					return nil, io.ErrUnexpectedEOF
				}
				return (&net.Dialer{}).DialContext(ctx, network, dial)
			}
			s := NewSteady(tr, 100*time.Millisecond)
			s.lookup = func(context.Context, string) ([]netip.Addr, error) {
				return []netip.Addr{netip.MustParseAddr("127.0.0.2"), netip.MustParseAddr("127.0.0.3")}, nil
			}
			_, body, _, err := ask(s, "https://"+host+":"+port+"/")
			if ours := host == "example.com"; ours != (err == nil && body == "whole") || ours != (good.Load() == 1) {
				t.Errorf("%s, HTTP/2 %v: %q %v, asked %d times", host, h2, body, err, good.Load())
			}
		}
	}
}
