package server

import (
	"context"
	"net/http"
	"time"

	"chartwick/internal/logos"
	"chartwick/internal/provider"
)

func init() { register((*Server).routesLogo) }

// logoWait is how long a page waits for a picture that is still being fetched.
const logoWait = 8 * time.Second

func (s *Server) routesLogo() {
	s.handle("GET /api/logo/{symbol}", s.logo)
	s.handle("GET /api/logos", s.pictures)
}

// pictures are those of the folder of extras, by symbol or by coin. A page asks
// for them by these names before it takes what it would show without them.
func (s *Server) pictures(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, r, http.StatusOK, map[string]any{"pictures": s.deps.Pictures.Tags()})
}

// logo answers with a picture, or with 204 where there is none: a page shows a
// letter then, and its console stays clean.
func (s *Server) logo(w http.ResponseWriter, r *http.Request) {
	symbol, ok := s.deps.Mapper.Normalize(r.PathValue("symbol"))
	if !ok {
		writeError(w, http.StatusBadRequest, provider.ErrSymbol.Error())
		return
	}
	a := s.deps.Pictures.Logo(symbol)
	// Indices, futures and currencies are drawn by the page itself.
	if a.State == logos.Found {
	} else if info, err := provider.StaticInfo(symbol); err == nil && (info.Kind == "stock" || info.Kind == "crypto") && s.deps.Logos != nil {
		ctx, cancel := context.WithTimeout(r.Context(), logoWait)
		defer cancel()
		a = s.deps.Logos.Logo(ctx, symbol)
	}
	h := w.Header()
	switch a.State {
	case logos.Found:
		kind, body := "image/png", a.PNG
		if a.SVG != nil {
			if kind, body = "image/svg+xml", a.SVG; !onlyAnImage(w, r) {
				return
			}
		}
		h.Set("Cache-Control", "private, max-age=604800")
		tag := `"` + a.Tag + `"`
		h.Set("ETag", tag)
		if matchETag(r.Header.Get("If-None-Match"), tag) {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		h.Set("Content-Type", kind)
		_, _ = w.Write(body)
	case logos.None:
		h.Set("Cache-Control", "private, max-age=86400")
		w.WriteHeader(http.StatusNoContent)
	default:
		h.Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusNoContent)
	}
}

// onlyAnImage sets the headers for an SVG and answers itself when it is asked
// for as anything but an image: opened as a page of its own it could run what
// is in it, with the rights of this address. Browsers say what an answer is
// for; for one that does not, the policy allows no script and nothing to be
// loaded, and the sandbox takes the address away.
func onlyAnImage(w http.ResponseWriter, r *http.Request) bool {
	h := w.Header()
	h.Set("Vary", "Sec-Fetch-Dest")
	h.Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'")
	if to := r.Header.Get("Sec-Fetch-Dest"); to == "" || to == "image" {
		return true
	}
	h.Set("Cache-Control", "no-store")
	writeError(w, http.StatusForbidden, "this picture is only shown as an image")
	return false
}
