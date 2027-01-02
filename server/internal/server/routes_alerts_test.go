package server_test

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"chartwick/internal/alerts"
)

func TestAlertRoutes(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	call := func(method, path, body string, out any) int {
		t.Helper()
		req, _ := http.NewRequest(method, env.ts.URL+path, strings.NewReader(body))
		req.AddCookie(cookie)
		req.Header.Set("Origin", env.ts.URL)
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		if s, ok := out.(*string); ok {
			*s = string(raw)
		} else if out != nil {
			if err := json.Unmarshal(raw, out); err != nil {
				t.Fatalf("%s %s: %v: %s", method, path, err, raw)
			}
		}
		return resp.StatusCode
	}
	const doc = `{"rev":0,"data":{"drawings":[{"id":"d","tool":"horizontalLine","points":[{"t":1,"p":%P}]}]}}`
	put := func(price, rev string) {
		t.Helper()
		body := strings.Replace(strings.Replace(doc, "%P", price, 1), `"rev":0`, `"rev":`+rev, 1)
		if code := call("PUT", "/api/docs/drawings/main~US:SPY", body, nil); code != 200 {
			t.Fatalf("put drawing = %d", code)
		}
	}
	put("500", "0")

	var a, b alerts.Alert
	if code := call("POST", "/api/alerts", `{"name":"Line","symbol":"US:SPY","trigger":"every","conditions":[{"left":{"type":"price"},"op":"crossing",
		"right":{"type":"drawing","drawing":{"docId":"main~US:SPY","id":"d","tool":"horizontalLine","points":[{"t":1,"p":500}]}}}]}`, &a); code != 201 || a.Type != "drawing" || a.Status != "active" {
		t.Fatalf("create = %d %+v", code, a)
	}
	put("510", "1")
	call("GET", "/api/alerts/"+a.ID, "", &a)
	if p := a.Conditions[0].Right.Drawing.Points[0].P; p != 510 {
		t.Errorf("the drawing moved to 510, the alert is at %v", p)
	}
	if code := call("PATCH", "/api/alerts/"+a.ID, `{"name":"New","enabled":false}`, &a); code != 200 || a.Name != "New" || a.Status != "paused" {
		t.Errorf("patch = %d %+v", code, a)
	}
	if code := call("POST", "/api/alerts/"+a.ID+"/clone", "", &b); code != 201 || b.ID == a.ID || b.Name != "New" {
		t.Errorf("clone = %d %+v", code, b)
	}
	if code := call("POST", "/api/alerts/"+a.ID+"/restart", "", &a); code != 200 || a.Status != "active" {
		t.Errorf("restart = %d %+v", code, a)
	}
	var list struct{ Alerts []alerts.Alert }
	if call("GET", "/api/alerts?status=paused&q=new", "", &list); len(list.Alerts) != 1 || list.Alerts[0].ID != b.ID {
		t.Errorf("filtered: %+v", list)
	}
	var msg string
	for _, c := range []struct {
		method, path, body string
		want               int
	}{
		{"POST", "/api/alerts", `{"symbol":"US:SPY","conditions":[{"left":{"type":"price"},"op":"near"}]}`, 400},
		{"POST", "/api/alerts", `{`, 400},
		{"PATCH", "/api/alerts/none", `{}`, 404},
		{"POST", "/api/alerts/none/clone", ``, 404},
		{"POST", "/api/alerts/none/restart", ``, 404},
		{"DELETE", "/api/alerts/log/none", ``, 404},
		{"POST", "/api/alerts/bulk", `{"action":"delete"}`, 400}, // all of them only if asked for
		{"POST", "/api/alerts/bulk", `{"action":"odd","ids":[]}`, 400},
		{"POST", "/api/alerts/webhook-test", `{"url":"http://169.254.169.254/latest"}`, 400},
		{"POST", "/api/alerts/webhook-test", `{"url":"https://user:pw@example.com/"}`, 400},
	} {
		if code := call(c.method, c.path, c.body, &msg); code != c.want {
			t.Errorf("%s %s %s = %d %s", c.method, c.path, c.body, code, msg)
		}
	}
	if code := call("GET", "/api/alerts/log.csv", "", &msg); code != 200 || !strings.HasPrefix(msg, "time,alert_id,") {
		t.Errorf("csv = %d %q", code, msg)
	}
	var report alerts.Outcomes
	if code := call("GET", "/api/alerts/report", "", &report); code != 200 || report.Working || report.At == 0 || report.Rows == nil || len(report.Rows) != 0 {
		t.Errorf("report = %d %+v", code, report)
	}
	if code := call("GET", "/api/alerts/report/"+a.ID+"?since=1", "", &msg); code != 404 {
		t.Errorf("report of one that never fired = %d %s", code, msg)
	}
	var res alerts.BulkResult
	if code := call("POST", "/api/alerts/bulk", `{"action":"delete","filter":{}}`, &res); code != 200 || res.Done != 2 {
		t.Errorf("bulk = %d %+v", code, res)
	}
}

func TestQuietRoutes(t *testing.T) {
	env := newBackupEnv(t)
	var now alerts.QuietNow
	env.must(200, "GET", "/api/alerts/quiet", nil, &now)
	if now.On || now.Hushed || now.Now == 0 || len(now.Loud) != 1 {
		t.Errorf("%+v", now)
	}
	env.must(200, "PUT", "/api/alerts/quiet", []byte(`{"on":true,"push":"silent","loud":[]}`), &now)
	if !now.Hushed || now.Until != 0 {
		t.Errorf("%+v", now)
	}
	env.must(200, "POST", "/api/alerts/quiet/loud", map[string]any{"until": now.Now + 3600}, &now)
	if now.Hushed || now.LoudUntil == 0 || now.Until != now.LoudUntil {
		t.Errorf("%+v", now)
	}
	env.must(200, "POST", "/api/alerts/quiet/loud", map[string]any{"until": 0}, &now)
	if !now.Hushed {
		t.Errorf("%+v", now)
	}
	for path, body := range map[string]string{
		"POST /api/alerts/quiet/loud": `{}`,
		"PUT /api/alerts/quiet":       `{"on":true,"loud":[{"days":[1],"from":"1","to":"2","zone":"UTC"}]}`,
	} {
		method, path, _ := strings.Cut(path, " ")
		env.must(400, method, path, []byte(body), nil)
	}
	env.must(400, "POST", "/api/alerts/quiet/loud", map[string]any{"until": 5}, nil)
}

// A page may not know yet that a line was moved elsewhere when it saves an
// alert on it: the alert is on the line as it is stored.
func TestAlertIsOnTheNewestDrawing(t *testing.T) {
	env := newBackupEnv(t)
	line := func(mod int, price float64) map[string]any {
		return map[string]any{"id": "d", "tool": "hline", "mod": mod, "points": []any{map[string]any{"t": 1, "p": price}}}
	}
	alert := func(mod int, price float64) map[string]any {
		d := line(mod, price)
		d["docId"] = "main~US:SPY"
		return map[string]any{"symbol": "US:SPY", "conditions": []any{map[string]any{
			"left": map[string]any{"type": "price"}, "op": "crossing", "right": map[string]any{"type": "drawing", "drawing": d}}}}
	}
	at := func(a alerts.Alert) float64 { return a.Conditions[0].Right.Drawing.Points[0].P }
	var a alerts.Alert
	env.must(201, "POST", "/api/alerts", alert(5, 500), &a)
	if d := a.Conditions[0].Right.Drawing; d.Gone || at(a) != 500 {
		t.Errorf("before the drawing is stored: %+v", d)
	}
	env.must(200, "PUT", "/api/docs/drawings/main~US:SPY", map[string]any{"rev": 0, "data": map[string]any{"items": []any{line(7, 510)}}}, nil)
	for _, c := range []struct {
		mod         int
		price, want float64
	}{{6, 505, 510}, {7, 510, 510}, {8, 520, 520}} {
		env.must(200, "PUT", "/api/alerts/"+a.ID, alert(c.mod, c.price), &a)
		if at(a) != c.want {
			t.Errorf("saved with version %d: at %v, want %v", c.mod, at(a), c.want)
		}
	}
	env.must(201, "POST", "/api/alerts", alert(6, 505), &a)
	if at(a) != 510 {
		t.Errorf("a new one is at %v", at(a))
	}
}
