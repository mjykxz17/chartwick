package pine

import (
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"candle/market"
)

func says(t *testing.T, version int, table map[string]string) {
	t.Helper()
	for body, want := range table {
		body = strings.Trim(body, "\n")
		if got := sayV(t, version, body); got != want {
			t.Errorf("in:\n%s\n%q, want %q", body, got, want)
		}
	}
}

func TestEnums(t *testing.T) {
	says(t, 6, map[string]string{`
enum Side
    long = "Going long"
    short
    flat
Side s = Side.long
if close > 4
    s := Side.short
log.info(str.tostring(s) + " " + str.tostring(Side.long))
log.info(str.tostring(s == Side.short) + str.tostring(s == Side.flat))
f(Side x) =>
    switch x
        Side.long => "L"
        Side.short => "S"
        => "?"
log.info(f(s) + f(Side.flat) + f(s[1]))
`: "short Going long\ntruefalse\nS?L",
		`
enum K
    a
    b
m = map.new<K, float>()
m.put(K.b, 3)
log.info(str.tostring(m.get(K.b)) + str.tostring(m.contains(K.a)))
type Order
    K kind = K.b
log.info(str.tostring(Order.new().kind))
`: "3false\nb"})
	fails(t, 6, "enum A\n    x\nenum B\n    y\nA v = B.y", "A")
	fails(t, 6, "enum A\n    x\nv = A.nosuch", "nosuch")

	s, err := Compile(`//@version=6
indicator("t")
enum Ma
    sma = "Simple"
    ema = "Exponential"
    rma
kind = input.enum(Ma.ema, "Average", options = [Ma.sma, Ma.ema])
plot(kind == Ma.sma ? 1 : 2)
`)
	if err != nil {
		t.Fatal(err)
	}
	in := s.Inputs[0]
	if in.Kind != "string" || in.Type != "enum" || strings.Join(in.Options, ",") != "Simple,Exponential" || in.Def != 1 || in.Title != "Average" {
		t.Fatalf("%+v", in)
	}
	checkPlot(t, s.Run(nil, closes(1), nil, 0, testEnv), 0, 2)
	checkPlot(t, s.Run(nil, closes(1), []float64{0}, 0, testEnv), 0, 1)
}

func TestMethodsAndOverloads(t *testing.T) {
	says(t, 6, map[string]string{`
method twice(float x) => x * 2
method twice(string s) => s + s
method twice(array<int> a) => a.concat(a)
log.info(str.tostring(close.twice()))
log.info("ab".twice())
s = "x"
log.info(s.twice())
log.info(str.tostring(array.from(1, 2).twice()))
log.info(str.tostring(twice(3)))
`: "10\nabab\nxx\n[1, 2, 1, 2]\n6",
		`
f(int x) => "int"
f(float x) => "float"
f(string x) => "string"
f(bool x) => "bool"
f(int x, int y) => "two"
log.info(f(1) + f(1.5) + f("a") + f(true) + f(1, 2) + f(close) + f(bar_index))
`: "intfloatstringbooltwofloatint",
		`
type Pt
    float x
    float y = 1
method len(Pt p) => math.sqrt(p.x * p.x + p.y * p.y)
method len(Pt p, float k) => k * p.len()
method moved(Pt this, float dx) =>
    Pt.new(this.x + dx, this.y)
p = Pt.new(3, 4)
log.info("{0} {1} {2}", p.len(), p.len(2), p.moved(-3).len())
`: "5 10 4",
		`
method push(array<float> a, float x, float y) =>
    a.push(x)
    a.push(y)
a = array.new<float>()
a.push(1, 2)
a.push(3)
log.info(str.tostring(a))
`: "[1, 2, 3]",
		`
sum(float a, float b = 10) => a + b
log.info("{0} {1} {2}", sum(1), sum(1, 2), sum(b = 5, a = 1))
`: "11 3 6"})
}

func TestStrings3AndEscapes(t *testing.T) {
	says(t, 6, map[string]string{
		"s = \"\"\"one\ntwo \"quoted\"\n  three\"\"\"\nlog.info(s)": "one\ntwo \"quoted\"\n  three",
		"log.info('''it's''')":                                       "it's",
		"log.info(\"tab\\tend\\\\ \\\"q\\\"\")":                      "tab\tend\\ \"q\"",
		"s = \"a\" +\n     \"b\"\nlog.info(s)":                       "ab",
		"x = close > 3 ?\n     \"up\" :\n     \"down\"\nlog.info(x)": "up",
	})
}

// What version 6 does otherwise than 5.
func TestVersion6(t *testing.T) {
	says(t, 6, map[string]string{
		"log.info(str.tostring(5 / 2))":                                                                                                            "2.5",
		"bool b = if close > 100\n    true\nlog.info(str.tostring(b))":                                                                             "false",
		"up = close > 0\nlog.info(str.tostring(up[10]))":                                                                                           "false",
		"a = array.new<int>()\nlog.info(str.tostring(a.size() > 0 and a.get(0) == 1))":                                                             "false",
		"a = array.new<int>()\nlog.info(str.tostring(a.size() == 0 or a.get(0) == 1))":                                                             "true",
		"var n = 0\nf() =>\n    true\nif close > 100 and f()\n    n += 1\nlog.info(str.tostring(n))":                                               "0",
		"a = array.from(1, 2, 3)\nn = 0\nfor i = 0 to a.size() - 1\n    n += 1\n    if a.size() < 6\n        a.push(0)\nlog.info(str.tostring(n))": "6",
	})
	says(t, 5, map[string]string{
		"log.info(str.tostring(5 / 2))":                "2",
		"log.info(str.tostring(5 / 2.0))":              "2.5",
		"bool b = na\nlog.info(str.tostring(na(b)))":   "true",
		"x = close ? 1 : 2\nlog.info(str.tostring(x))": "1",
		"if bar_index\n    log.info(\"yes\")":          "yes",
	})
	fails(t, 6, "bool b = na", "bool")
}

func TestLoopsAndSwitch(t *testing.T) {
	says(t, 6, map[string]string{
		"x = for i = 1 to 3\n    i * 2\nlog.info(str.tostring(x))":                                                                                "6",
		"n = 0\nfor i = 5 to 1 by 2\n    n += i\nlog.info(str.tostring(n))":                                                                       "9",
		"i = 0\nwhile true\n    i += 1\n    if i % 2 == 0\n        continue\n    if i > 6\n        break\nlog.info(str.tostring(i))":              "7",
		"x = switch\n    close > 10 => \"big\"\n    close > 4 =>\n        y = \"mid\"\n        y + \"dle\"\n    => \"small\"\nlog.info(x)":        "middle",
		"s = \"b\"\nswitch s\n    \"a\" => log.info(\"A\")\n    \"b\" => log.info(\"B\")":                                                         "B",
		"[a, b] = if close > 3\n    [1, \"x\"]\nelse\n    [2, \"y\"]\nlog.info(str.tostring(a) + b)":                                              "1x",
		"f(x) =>\n    var float hi = na\n    hi := na(hi) ? x : math.max(hi, x)\n    [hi, x > hi]\n[h, _] = f(-close)\nlog.info(str.tostring(h))": "-1",
		"once\n    log.info(\"first\")\nlog.info(\"each\")":                                                                                       "each",
		"var n = 0\nonce close >= 3\n    n += 1\nlog.info(str.tostring(n))":                                                                       "1",
	})
}

func TestVarip(t *testing.T) {
	src := `//@version=6
indicator("t")
varip ticks = 0
var bars = 0
if barstate.isnew
    ticks := 0
ticks += 1
bars += 1
varip string seen = ""
seen := seen + "."
plot(ticks)
plot(bars)
plot(str.length(seen))
`
	s, err := Compile(src)
	if err != nil {
		t.Fatal(err)
	}
	bars := closes(1, 2, 3)
	m := s.Run(nil, bars, nil, 0, testEnv)
	checkPlot(t, m, 0, 1, 1, 1)
	for i := range 3 { // three updates of the newest bar
		bars = append([]market.Bar(nil), bars...)
		bars[2].C += 0.1
		m = s.Run(m, bars, nil, 2, testEnv)
		checkPlot(t, m, 0, 1, 1, float64(i+2))
		checkPlot(t, m, 1, 1, 2, 3)
		checkPlot(t, m, 2, 1, 2, float64(i+4))
	}
	m = s.Run(m, bars, nil, 2, testEnv) // nothing new: no update
	checkPlot(t, m, 0, 1, 1, 4)
	next := append([]market.Bar(nil), bars...)
	next = append(next, closes(1, 2, 3, 4)[3])
	m = s.Run(m, next, nil, 2, testEnv)
	checkPlot(t, m, 0, 1, 1, 4, 1)
	checkPlot(t, m, 1, 1, 2, 3, 4)
}

// What a varip array, matrix, map or object holds, and a varip field, goes on
// through the updates of a bar; what a var holds starts each from the bar
// before.
func TestVaripHolds(t *testing.T) {
	s, err := Compile(`//@version=6
indicator("t")
type Seen
    float price
    string at
    Seen before
type Count
    int bars = 0
    varip int ticks = 0
    varip array<int> all
varip array<float> prices = array.new<float>()
varip array<string> names = array.new<string>()
varip map<string, float> last = map.new<string, float>()
varip matrix<float> grid = matrix.new<float>(1, 1, 0)
varip array<Seen> seen = array.new<Seen>()
varip Seen newest = na
varip line drawn = na
var array<float> closed = array.new<float>()
var Count c = Count.new(all = array.new<int>())
prices.push(close)
names.push("c" + str.tostring(close))
last.put("n" + str.tostring(names.size()), close)
grid.set(0, 0, grid.get(0, 0) + 1)
newest := Seen.new(close, "t" + str.tostring(names.size()), newest)
seen.push(newest)
if barstate.isnew
    prices := array.from(close)
closed.push(close)
c.bars += 1
c.ticks += 1
c.all.push(c.ticks)
gone = na(drawn)
drawn := line.new(bar_index, 0, bar_index, close)
log.info("{0} {1} {2} {3} {4} {5} {6}", str.tostring(prices), names.join(","), last.size(), grid.get(0, 0), closed.size(), c.bars, c.ticks)
log.info("{0} {1} {2} {3} {4} {5}", seen.size(), seen.first().price, seen.last().before.at, newest.before.price, c.all.size(), gone)
plot(close)
`)
	if err != nil {
		t.Fatal(err)
	}
	bars := closes(1, 2, 3)
	var m *Machine
	run := func(from int, want ...string) {
		t.Helper()
		if m = s.Run(m, bars, nil, from, testEnv); m.Err != nil {
			t.Fatal(m.Err)
		}
		for i, w := range want {
			if got := m.Logs[len(m.Logs)-len(want)+i].Msg; got != w {
				t.Errorf("got %s, want %s", got, w)
			}
		}
	}
	tick := func(to float64) {
		bars = append([]market.Bar(nil), bars...)
		bars[len(bars)-1].C = to
	}
	run(0, "[3] c1,c2,c3 3 3 3 3 3", "3 1 t2 2 3 false")
	tick(4)
	for range 2 { // the second time with nothing new
		run(2, "[3, 4] c1,c2,c3,c4 4 4 3 3 4", "4 1 t3 3 4 true")
	}
	tick(5)
	run(2, "[3, 4, 5] c1,c2,c3,c4,c5 5 5 3 3 5", "5 1 t4 4 5 true")
	bars = append(bars, closes(6)[0])
	bars[3].T = 2*bars[2].T - bars[1].T
	run(2, "[6] c1,c2,c3,c4,c5,c6 6 6 4 4 6", "6 1 t5 5 6 false")
	tick(7)
	run(3, "[6, 7] c1,c2,c3,c4,c5,c6,c7 7 7 4 4 7", "7 1 t6 6 7 true")
}

// A library is found by the host, and what it exports used under its name.
func TestLibraries(t *testing.T) {
	libs := map[string]string{
		"ann/mathx/2": `//@version=6
library("mathx")
export const float HALF = 0.5
scale = 3
// Triple.
export triple(float x) => x * scale
helper(float x) => x + 1
export both(float x) =>
    [helper(x), triple(x)]
export type Box2
    float w
    float h = 2
export enum Unit
    mm = "millimetre"
    cm
export method area(Box2 b) => b.w * b.h
export method half(float x) => x * HALF
export smooth(float src, simple int n) => ta.sma(src, n)
export name(Unit u) => str.tostring(u)
`,
		"ann/top/1": `//@version=6
library("top")
import ann/mathx/2 as mx
export six(float x) => mx.triple(x) * 2
`,
		"ann/bad/1": `//@version=6
library("bad")
export f(float x) => x +
`,
		"ann/loop/1": "//@version=6\nlibrary(\"loop\")\nimport ann/loop/1 as me\nexport f(float x) => x\n",
	}
	asked := []string{}
	opt := Options{Resolve: func(user, name string, version int) (string, error) {
		key := user + "/" + name + "/" + string(rune('0'+version))
		asked = append(asked, key)
		if src, ok := libs[key]; ok {
			return src, nil
		}
		return "", errors.New("no such script")
	}}
	src := `//@version=6
indicator("t")
import ann/mathx/2
import ann/top/1 as up
[a, b] = mathx.both(close)
mathx.Box2 bx = mathx.Box2.new(4)
plot(a)
plot(b)
plot(up.six(1))
plot(bx.area())
plot(mathx.area(bx))
plot(close.half())
plot(mathx.HALF)
plot(mathx.smooth(close, 2))
log.info(mathx.name(mathx.Unit.mm) + str.tostring(mathx.Unit.cm))
`
	s, err := CompileWith(src, opt)
	if err != nil {
		t.Fatal(err)
	}
	m := s.Run(nil, closes(1, 2, 4), nil, 0, testEnv)
	if m.Err != nil {
		t.Fatal(m.Err)
	}
	for j, want := range [][]float64{{2, 3, 5}, {3, 6, 12}, {6, 6, 6}, {8, 8, 8}, {8, 8, 8}, {0.5, 1, 2}, {0.5, 0.5, 0.5}, {na, 1.5, 3}} {
		checkPlot(t, m, j, want...)
	}
	if got := m.Logs[2].Msg; got != "millimetrecm" {
		t.Errorf("log %q", got)
	}
	if len(asked) != 2 {
		t.Errorf("asked %v", asked)
	}
	for line, want := range map[string]string{
		"import ann/none/1\nplot(close)":                             "ann/none/1",
		"import ann/bad/1\nplot(close)":                              "ann/bad/1",
		"import ann/loop/1\nplot(close)":                             "ann/loop/1",
		"import ann/mathx/2\nplot(mathx.helper(1))":                  "helper",
		"import ann/mathx/2\nimport ann/top/1 as mathx\nplot(close)": "mathx",
	} {
		if _, err := CompileWith("//@version=6\nindicator(\"t\")\n"+line+"\n", opt); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: %v", line, err)
		}
	}
	if s, err := CompileWith(libs["ann/mathx/2"], opt); err != nil || !s.IsLibrary || s.Title != "mathx" {
		t.Errorf("library on its own: %v", err)
	}
}

// Several mistakes are told at once, each with its place.
func TestSeveralErrors(t *testing.T) {
	_, err := Compile(`//@version=6
indicator("t")
a = close + * 2
b = nosuch(1)
c = b + 1
if close > 1
    d = undefined
e = "x" + 1
plot(close)
`)
	var got []string
	for _, e := range Errors(err) {
		got = append(got, string(rune('0'+e.Line)))
	}
	if strings.Join(got, "") != "3478" {
		for _, e := range Errors(err) {
			t.Logf("%d:%d-%d:%d %s", e.Line, e.Col, e.EndLine, e.EndCol, e.Msg)
		}
		t.Fatalf("errors on lines %v", got)
	}
	if e := Errors(err)[1]; e.Col != 5 || e.EndCol != 11 {
		t.Errorf("columns %d-%d", e.Col, e.EndCol)
	}
}

func TestRunErrorPlace(t *testing.T) {
	s, err := Compile(`//@version=6
indicator("t")
f(a, i) =>
    a.get(i)
xs = array.from(1, 2)
x = close > 2 ?
     f(xs, 5) :
     0
plot(x)
`)
	if err != nil {
		t.Fatal(err)
	}
	m := s.Run(nil, closes(1, 2, 3), nil, 0, testEnv)
	var e *RunError
	if !errors.As(m.Err, &e) || e.Bar != 2 || e.Line != 4 || e.Col != 5 {
		t.Fatalf("%+v", m.Err)
	}
}

// What is asked of the bar before is that bar's, also where the operand or
// the block that asks was passed over then.
func TestHistoryBehindSkipped(t *testing.T) {
	bars := closes(make([]float64, 80)...)
	for i := range bars { // from 2023-12-20, a day each
		bars[i].T = 1703030400000 + int64(i)*dayMs
		bars[i].C, bars[i].V = float64(i%7), float64(100+i)
	}
	env := Env{IntervalMs: dayMs, Period: "D", Loc: time.UTC, DayOf: func(t int64) int64 { return t / dayMs * dayMs }}
	m := runEnv(t, `//@version=6
indicator("x")
plot(month != month[1] or year != year[1] ? 1 : 0)
plot(close > 3 and (high - low)[1] != (high[1] - low[1]) ? 1 : 0)
float inBlock = na
if bar_index % 3 == 0
    inBlock := ta.obv
plot(bar_index % 3 == 0 ? inBlock - ta.obv : 0)
plot(bar_index > 0 and dayofmonth[1] == dayofmonth(time[1]) ? 1 : 0)
inside = close >= 0
plot(not inside[1] ? 1 : 0)
`, bars, env)
	for i, b := range bars {
		at := time.UnixMilli(b.T).UTC()
		first := 0.0
		if at.Day() == 1 && i > 0 { // on the first bar month[1] is na, with which nothing compares
			first = 1
		}
		if m.Plots[0][i] != first {
			t.Errorf("bar %d, %v: %v", i, at, m.Plots[0][i])
		}
		if m.Plots[1][i] != 0 || m.Plots[2][i] != 0 && i > 0 || i > 0 && m.Plots[3][i] != 1 || (m.Plots[4][i] == 1) != (i == 0) {
			t.Errorf("bar %d: %v %v %v %v", i, m.Plots[1][i], m.Plots[2][i], m.Plots[3][i], m.Plots[4][i])
		}
	}
}

// The past of an expression of the script's own variables is of the bar before,
// also behind an operand that is passed over: seen so in the original.
func TestHistoryOfOwnVariablesBehindSkipped(t *testing.T) {
	bars := closes(3, 1, 4, 1, 5, 9, 2, 6, 5, 3, 5, 8, 9, 7, 9, 3)
	_, m := run(t, `//@version=6
indicator("The past behind and")
x = float(bar_index)
rare = bar_index % 5 == 4
plot(rare and (-x)[1] == -(x - 1) ? 1 : 0, "of the bar before")
plot(rare and (-x)[1] == -(x - 5) ? 1 : 0, "of the last time")
var n = 0.0
n := n + close
plot(rare ? (x + n)[2] : na)
n := rare or (n - x)[1] > 0 ? n + 1 : n
plot(rare and (n - 1)[1] == n[1] - 1 ? 1 : 0)
`, bars)
	sum, n := 0.0, []float64{}
	for i, b := range bars {
		sum += b.C
		n = append(n, sum)
		rare := i%5 == 4
		if (m.Plots[0][i] == 1) != rare || m.Plots[1][i] != 0 || (m.Plots[3][i] == 1) != rare {
			t.Errorf("bar %d: %v %v %v", i, m.Plots[0][i], m.Plots[1][i], m.Plots[3][i])
		}
		if rare && m.Plots[2][i] != float64(i-2)+n[i-2] {
			t.Errorf("bar %d: %v, want %v", i, m.Plots[2][i], float64(i-2)+n[i-2])
		}
		if rare || i > 0 && n[i-1]-float64(i-1) > 0 {
			sum++
		}
	}
}

func TestTimeZoneArgument(t *testing.T) {
	bars := closes(1)
	bars[0].T = time.Date(2024, 1, 1, 3, 30, 5, 0, time.UTC).UnixMilli()
	m := runEnv(t, `//@version=6
indicator("x")
z = "America/New_York"
log.info("{0,number,#} {1} {2} {3} {4} {5} {6} {7}", year(time, z), month(time, z), dayofmonth(time, z), dayofweek(time, z), hour(time, z), minute(time, z), second(time, z), weekofyear(time, z))
log.info("{0}", hour(time, "GMT+8"))
plot(time >= chart.left_visible_bar_time and time <= chart.right_visible_bar_time ? 1 : 0)
`, bars, Env{IntervalMs: hour, Period: "60", Loc: time.UTC})
	if got, want := m.Logs[0].Msg, "2023 12 31 1 22 30 5 52"; got != want {
		t.Errorf("%q, want %q", got, want)
	}
	if got := m.Logs[1].Msg; got != "11" {
		t.Errorf("GMT+8: %q", got)
	}
}

func TestVisibleBars(t *testing.T) {
	s, err := Compile("//@version=6\nindicator(\"x\")\nplot(time >= chart.left_visible_bar_time and time <= chart.right_visible_bar_time ? 1 : 0)")
	if err != nil {
		t.Fatal(err)
	}
	bars := every(0, hour, 1, 2, 3, 4)
	m := s.Run(nil, bars, nil, 0, Env{IntervalMs: hour, VisibleFrom: hour, VisibleTo: 2 * hour})
	checkPlot(t, m, 0, 0, 1, 1, 0)
	m = s.Run(m, bars, nil, 3, Env{IntervalMs: hour, VisibleFrom: 0, VisibleTo: hour}) // the view moved
	checkPlot(t, m, 0, 1, 1, 0, 0)
	m = s.Run(nil, bars, nil, 0, Env{IntervalMs: hour}) // no view: all of them
	checkPlot(t, m, 0, 1, 1, 1, 1)
}

func TestNamesByAndTo(t *testing.T) {
	m := runEnv(t, `//@version=6
indicator("x")
by = 2
to = 6
n = 0
for i = by to to by by
    n += i
by += 1
f(to, by) => to - by
plot(n * 100 + f(by, to))
`, closes(1), Env{IntervalMs: hour})
	checkPlot(t, m, 0, 1200-3)
}

// Completions know the functions of every kind.
func TestNames(t *testing.T) {
	names := Names()
	for _, n := range []string{"ta.sma(", "request.security(", "request.security_lower_tf(", "array.push(", "array.sort(", "matrix.det(", "map.put(", "label.set_text(",
		"table.cell(", "line.new(", "strategy.order(", "str.format(", "close", "input.enum(", "plot("} {
		if !slices.Contains(names, n) {
			t.Errorf("no %s", n)
		}
	}
	if len(slices.Compact(slices.Clone(names))) != len(names) || !slices.IsSorted(names) {
		t.Error("names twice or out of order")
	}
}

func TestPlotLineStyle(t *testing.T) {
	s, err := Compile("//@version=6\nindicator(\"t\")\nplot(close, linestyle = plot.linestyle_dashed)\nplot(open)\nplot(high, \"h\", linestyle = plot.linestyle_dotted, linewidth = 2)")
	if err != nil {
		t.Fatal(err)
	}
	if s.Plots[0].LineStyle != LineDashed || s.Plots[1].LineStyle != LineSolid || s.Plots[2].LineStyle != LineDotted {
		t.Errorf("%+v", s.Plots)
	}
}

// Up to version 2 a variable's own past can be in what it is given.
func TestSelfReference(t *testing.T) {
	src := "study(\"t\")\nn1 = nz(n1[1]) + 1\nup = close > open ? true : close < open ? false : up[1]\nema5 = na(ema5[1]) ? close : (close - ema5[1]) / 3 + ema5[1]\nsma = sma(close, 2)\nplot(n1)\nplot(up ? 1 : 0)\nplot(ema5)"
	bars := []market.Bar{bar(0, 1, 5, 1, 4), bar(1, 4, 5, 3, 4), bar(2, 4, 5, 1, 1), bar(3, 1, 5, 1, 1)}
	for _, version := range []string{"//@version=2\n", ""} {
		s, err := Compile(version + src)
		if err != nil {
			t.Fatal(err)
		}
		m := s.Run(nil, bars, nil, 0, hourly())
		if m.Err != nil {
			t.Fatal(m.Err)
		}
		checkPlot(t, m, 0, 1, 2, 3, 4)
		checkPlot(t, m, 1, 1, 1, 0, 0)
		checkPlot(t, m, 2, 4, 4, 3, 3-2.0/3)
	}
	if _, err := Compile("//@version=3\n" + src); err == nil {
		t.Error("version 3 took it")
	}
}
