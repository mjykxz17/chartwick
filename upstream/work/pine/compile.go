package pine

import (
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"

	"candle/lang"
)

// What a compiled expression gives.
type vkind uint8

const (
	kFloat    vkind = iota // numbers, bools (1, 0), colors (packed RGBA) and ids
	kStr                   // strings
	kTuple                 // [a, b, …] of floats
	kVoid                  // what plot's siblings that give nothing give
	kPlot                  // a plot, for fill
	kHline                 // a level, for fill
	kTileHead              // the head of a tile table's column
	kMissing               // an argument not given
)

// cx is a compiled expression.
type cx struct {
	histSlot int // local register plus one, for compile-time lookback tracking
	k        vkind
	f        func(m *Machine) float64
	fast     // other ways to f's value
	s        func(m *Machine) string
	tu       func(m *Machine) []float64
	n        int   // a tuple's size
	refs     []ref // what a tuple's numbers refer to, by place
	tok      token
	hist     func(m *Machine, k int) float64 // the value k bars back, for x[k], when it has one of its own
	past     bool                            // a fixed positive history offset, independent of the current bar

	konst       bool // known as it compiles: kv or ks
	kv          float64
	ks          string
	lit         string // "bool" or "color": what a constant was written as, for input()
	simple      bool   // the same on every bar: built of constants and inputs
	source      string // which bar value a series is, for input.source
	hasInputSrc bool
	inputSrc    int  // input slot of an input.source
	id          int  // a plot's, a level's or a head's index
	tile        int  // the number plus one, in Script.Tiles, of the tile it is, 0 when that is not known
	ref              // what a kFloat refers to
	mixed       bool // kVoid for blocks that end with values of different kinds
}

// fast are ways to have what cx.f gives without calling it, where there are
// any: whoever puts another function in f must drop them (see cx.with).
type fast struct {
	reg   int                       // the register plus one that has the value; f does nothing but read it
	test  func(m *Machine) bool     // whether the value counts as true
	flag  bool                      // the value is 1 or 0, never na
	all   []cond                    // of a lazy a and b and …: a, b, …
	any   []cond                    // of a lazy a or b or …: a, b, …
	texts []func(m *Machine) string // of a text a + b + …: a, b, …
	do    func(m *Machine)          // f for what it does alone, the value not wanted
	// Of a tuple: what is to run first, then its values.
	first func(m *Machine)
	parts []num
}

func numX(f func(m *Machine) float64) cx { return cx{k: kFloat, f: f} }

// with is v worked out by f.
func (v cx) with(f func(m *Machine) float64) cx {
	v.f, v.fast = f, fast{}
	return v
}

func konstX(v float64) cx {
	return cx{k: kFloat, f: func(*Machine) float64 { return v }, konst: true, kv: v, simple: true}
}

func strX(v string) cx {
	return cx{k: kStr, s: func(*Machine) string { return v }, konst: true, ks: v, simple: true}
}

var naX = konstX(math.NaN())

type variable struct {
	k       vkind
	slot    int // a float buffer's, or a string's
	simple  bool
	ref     // what the number it holds refers to
	tok     token
	bad     bool // its declaration did not compile
	local   bool // a loop's, or a function's parameter
	counter bool // set by a loop, not by a statement
	// konst is the constant a global holds that is never assigned again, as
	// GREEN = #089981: where it is used it is that constant, so that it can
	// be an input's default or one of its options.
	konst       *cx
	hasInputSrc bool
	inputSrc    int
	tile        int // as cx's
	varip       int // its place in Script.varips, counted from 1
}

type scope struct {
	parent *scope
	vars   map[string]*variable
	mod    *module
	id     int64 // later scopes have higher ones
	// What the variables come from, for a request's expression (see
	// slice.go): the statements compiled in the scope so far, body[:at], and
	// a function's arguments.
	body   []stmt
	at     int
	params []paramS
}

var scopes atomic.Int64

func newScope(parent *scope) *scope {
	return &scope{parent: parent, vars: map[string]*variable{}, mod: parent.mod, id: scopes.Add(1)}
}

func (s *scope) find(name string) *variable {
	for ; s != nil; s = s.parent {
		if v, ok := s.vars[name]; ok {
			return v
		}
	}
	return nil
}

type compiler struct {
	// ahead is what the statement being compiled at the top level of the script
	// needs to have run before it; nil elsewhere.
	ahead *[]instr

	forks   int         // above 0 where the script does not come by on every bar, see counted.go
	counted map[int]int // the slots whose past goes by their own count, and the register with it
	s       *Script
	mod     *module              // whose code is being compiled
	types   map[string]*udt      // by id, of every module
	enums   map[string]*enumType // likewise
	libs    map[string]*module   // the libraries read, by path; nil for one being read
	files   []*module            // the script's and the libraries' sources, in order of base
	next    int                  // the base of the next
	pre     []instr              // what each bar starts with: the libraries' globals
	errs    []*Error

	resolve   Resolver
	asked     int // the libraries looked for
	stop      func() bool
	preludeAt token       // the call whose function, written in Pine, is being compiled
	nameAt    token       // the built-in name or call being compiled
	inlined   int         // the calls of functions compiled so far
	held      []*variable // the vars of numbers: what they hold lives on to the next bar
	refHist   []holder    // the histories of what refers to arrays and objects
	strHist   map[int]int // by a text slot, the number slot that has its history
	spent     int         // the expressions compiled so far, those of functions once for each call
	inside    int         // the expressions being compiled, one in another
	depth     int         // functions being inlined
	local     int         // blocks of if, for, switch and functions the code is in
	loops     int         // loops the code is in
	hint      string
	// Of a request's expression: the compiler of the script around, the
	// global scopes, which are its own, and what it runs first (see slice.go).
	from     *compiler
	asks     token // where that expression is
	globs    map[*module]*scope
	preRun   []instr
	subs     []*Script // the scripts of the requests compiled so far
	requests int
	libDone  map[*declS]bool // the libraries' globals compiled
	inputAt  map[int]int     // the inputs by where they are in the source

	runningAt map[string]int // the slots of the built-in variables in running
	constants map[uint64]int // the registers of constants, by their bits
	naming    *naming        // nil when nobody asks for Script.Names
	barRegs   map[string]int // those of the bar's own values, by name
	nobody    int            // the register, plus one, for values nobody wants

	tileHeadsMade []TileHead
	tilesPlotted  bool // a plot is made on a chart of which it is not known which
}

// glob is the scope of mod's globals.
func (c *compiler) glob(mod *module) *scope {
	if c.from == nil {
		return mod.global
	}
	sc := c.globs[mod]
	if sc == nil {
		sc = &scope{vars: map[string]*variable{}, mod: mod}
		c.globs[mod] = sc
	}
	return sc
}

// holder is a slot of numbers that refer to what r says.
type holder struct {
	slot int
	r    ref
}

// instr is a statement compiled: a function, or a value to put in a register,
// or neither when there is nothing left to do. pos is where it is in the
// source, below 0 when nowhere that is shown.
type instr struct {
	f    func(*Machine)
	pos  int32
	reg  int32
	give func(*Machine) float64
}

func (s *instr) run(m *Machine) {
	if s.give != nil {
		m.regs[s.reg] = s.give(m)
	} else if s.f != nil {
		s.f(m)
	}
}

// does is a statement that is the function f, puts one that puts v in the
// register reg.
func does(f func(*Machine)) instr { return instr{f: f, pos: -1} }

func puts(reg int, v cx) instr { return instr{give: v.f, reg: int32(reg), pos: -1} }

// runs is a statement that is the expression v, its value for nobody.
func (c *compiler) runs(v cx) instr {
	if v.do != nil || v.f == nil {
		return does(v.effect())
	}
	if c.nobody == 0 {
		c.nobody = c.newLocal(false) + 1
	}
	return puts(c.nobody-1, v)
}

// idle tells a statement of which there is nothing to run.
func (s instr) idle() bool { return s.f == nil && s.give == nil }

// newestVersion is the newest version of the language there was when this was written.
const newestVersion = 6

var versionRE = regexp.MustCompile(`//\s*@version\s*=\s*(\d+)`)

// CompileLazy validates the source and keeps its public declarations available
// to the indicator picker. The executable is compiled once on first use.
func CompileLazy(src string) (*Script, error) {
	s, err := Compile(src)
	if err != nil {
		return nil, err
	}
	s.run = nil
	s.slots = nil
	s.layout = layout{}
	s.uniformPlots = nil
	s.plotColors = nil
	s.arrSlots = nil
	s.objSlots = nil
	s.late = sync.OnceValue(func() *Script {
		compiled, err := Compile(src)
		if err != nil {
			panic(err)
		}
		return compiled
	})
	return s, nil
}

// Compile reads a script. An error of its source is an *Error, the first of
// those found, with the others in it.
func Compile(src string) (*Script, error) { return CompileWith(src, Options{}) }

// CompileWith is Compile with options.
func CompileWith(src string, opt Options) (*Script, error) {
	s := newScript(src)
	mod := newModule("", src, 0)
	s.Version = mod.version
	c := &compiler{s: s, mod: mod, types: map[string]*udt{}, enums: map[string]*enumType{}, libs: map[string]*module{},
		files: []*module{mod}, next: len(src) + 1, resolve: opt.Resolve, strHist: map[int]int{}}
	stopped := false
	if opt.Stop != nil {
		c.stop = func() bool {
			stopped = stopped || opt.Stop()
			return stopped
		}
	}
	if at := versionRE.FindStringIndex(src); at != nil && mod.version > newestVersion {
		c.warn(token{start: at[0], end: at[1]}, "Chartwick 认识版本 1 到 %d，这个脚本按版本 %d 来读", newestVersion, newestVersion)
	}
	if opt.Names {
		c.naming = &naming{vars: map[nameAt][]*variable{}, gives: map[nameAt][]string{}}
	}
	body, errs := parse(src, 0)
	for _, e := range errs {
		c.report(e)
	}
	if mod.version <= 2 {
		body = mod.ownPast(body)
	}
	c.declareAll(mod, body)
	run := c.block(body, mod.global)
	c.tilesDone()
	if stopped {
		return nil, ErrStopped
	}
	if !s.declared && len(c.errs) == 0 {
		c.report(saidAt(0, min(len(src), 1), lang.W("缺少 indicator(\"名字\") 这一行")))
	}
	if err := c.failed(); err != nil {
		return nil, err
	}
	c.advise(body)
	c.finish()
	c.s.spent = c.spent
	if c.naming != nil {
		s.Names = c.naming.list(src)
	}
	for _, w := range s.Warnings {
		place(c.files, w)
	}
	if s.ReadsRange != nil {
		place(c.files, s.ReadsRange)
	}
	for _, f := range c.files {
		s.files = append(s.files, srcFile{f.path, f.src, f.base})
	}
	for _, sub := range c.subs {
		sub.files = s.files
	}
	s.run = append(c.pre, run...)
	return s, nil
}

func newScript(src string) *Script {
	return &Script{Precision: -1, Format: "inherit", MaxLabels: defaultObjects, MaxLines: defaultObjects, MaxBoxes: defaultObjects,
		MaxPolylines: defaultObjects, src: src}
}

// A direct plot statement runs on every bar, even when its value is na.
func (c *compiler) directPlot(x expr, v cx) {
	if call, ok := x.(*callX); ok && call.fn == "plot" && v.k == kPlot && !c.s.Plots[v.id].Dynamic {
		c.s.uniformPlots[v.id] = true
	}
}

// finish notes the buffers whose arrays and objects live on.
func (c *compiler) finish() {
	kind := func(r ref) (arr, obj bool) {
		return r.arr, r.mat || r.dict || !r.arr && c.live(r.obj)
	}
	for _, v := range c.held {
		if v.varip > 0 && (v.held() && !isDrawing(v.elem) || c.live(v.obj) || isDrawing(v.obj)) {
			c.s.varipHeld = append(c.s.varipHeld, heldSlot{v.varip - 1, v.ref})
		}
		switch arr, obj := kind(v.ref); {
		case arr:
			c.s.arrSlots = append(c.s.arrSlots, v.slot)
		case obj:
			c.s.objSlots = append(c.s.objSlots, v.slot)
		}
	}
	for _, h := range c.refHist {
		if arr, obj := kind(h.r); arr || obj {
			c.s.refHist = append(c.s.refHist, h)
		}
	}
	for str, num := range c.strHist {
		c.s.strHist = append(c.s.strHist, [2]int{str, num})
	}
	c.lay()
}

// previousSlot is for what a function needs of the last time it was called.
func (c *compiler) previousSlot() int { return c.slot(1, c.forks > 0) }

func (c *compiler) newLocal(carry bool) int {
	if carry {
		return c.slot(1, true)
	}
	return c.slot(0, false)
}

// textHistory is the number slot that has the history of the text slot str.
func (c *compiler) textHistory(str int) int {
	slot, ok := c.strHist[str]
	if !ok {
		slot = c.newLocal(false)
		c.strHist[str] = slot
	}
	return slot
}

func (c *compiler) requireHistory(slot int, off cx) {
	k := -1
	if off.konst && off.kv >= 0 && off.kv < math.MaxInt {
		k = int(off.kv)
	}
	if prev := c.s.slots[slot].lookback; prev >= 0 && (k < 0 || k > prev) {
		c.s.slots[slot].lookback = k
	}
}

func (c *compiler) slot(lookback int, carry bool) int {
	c.s.slots = append(c.s.slots, slotLayout{lookback, carry})
	return len(c.s.slots) - 1
}

func (c *compiler) newStr() int {
	c.s.nstr++
	return c.s.nstr - 1
}

// block compiles statements as statements. One that does not compile is
// noted, and passed over.
func (c *compiler) block(body []stmt, sc *scope) []instr {
	var out []instr
	sc.body = append(sc.body, body...)
	for _, st := range body {
		if len(c.errs) > maxErrors {
			break
		}
		var ahead []instr
		was := c.ahead
		if c.ahead = nil; c.local == 0 && c.depth == 0 {
			c.ahead = &ahead
		}
		f, err := c.stmt(st, sc)
		c.ahead = was
		sc.at++
		if err != nil {
			c.report(err)
			c.poison(st, sc)
			continue
		}
		out = append(out, ahead...)
		if !f.idle() {
			f.pos = c.pos(st)
			out = append(out, f)
		}
	}
	return out
}

// pos is where st starts.
func (c *compiler) pos(st stmt) int32 {
	at := stmtAt(st).start
	if c.mod.prelude || at >= preludeBase {
		return -1
	}
	return int32(at)
}

func runBlock(m *Machine, ss []instr) {
	if m.prof != nil {
		m.prof.block(m, ss)
		return
	}
	for i := range ss {
		s := &ss[i]
		if s.pos >= 0 {
			m.at = s.pos
		}
		m.step()
		if s.give != nil {
			m.regs[s.reg] = s.give(m)
		} else if s.f != nil {
			s.f(m)
		}
		if m.jump != 0 {
			return
		}
	}
}

// blockValue compiles a block whose last statement, an expression, is its
// value; without one it is na. A block that ends by giving a variable its
// value has that.
func (c *compiler) blockValue(body []stmt, sc *scope) ([]instr, cx, error) {
	if len(body) == 0 {
		return nil, naX, nil
	}
	var last expr
	n := len(body) - 1
	switch st := body[n].(type) {
	case *exprS:
		last = st.x
	case *declS, *assignS, *tupleDeclS:
		ss := c.block(body, sc)
		v, err := c.declared(st, sc)
		return ss, v, err
	case *forS, *forInS, *whileS:
		last = &loopX{t: stmtAt(st), s: st}
	default:
		return c.block(body, sc), naX, nil
	}
	ss := c.block(body[:n], sc)
	pos := c.pos(body[n])
	if pos >= 0 {
		ss = append(ss, instr{pos: pos})
	}
	v, err := c.value(last, sc)
	if err == nil && v.k == kVoid { // a call that gives nothing, as a.push(x): run for what it does
		if v.f != nil {
			f := c.runs(v)
			f.pos = pos
			if pos >= 0 {
				ss[len(ss)-1] = f
			} else {
				ss = append(ss, f)
			}
		}
		return ss, cx{k: kVoid}, nil
	}
	return ss, v, err
}

// effect is v worked out for what that does, the value not wanted.
func (v cx) effect() func(m *Machine) {
	switch f := v.f; {
	case v.do != nil:
		return v.do
	case f != nil:
		return func(m *Machine) { f(m) }
	case v.s != nil:
		s := v.s
		return func(m *Machine) { s(m) }
	case v.tu != nil:
		tu := v.tu
		return func(m *Machine) { tu(m) }
	}
	return func(*Machine) {}
}

// declared is the value of the variables a block's last statement, st, has
// set.
func (c *compiler) declared(st stmt, sc *scope) (cx, error) {
	name := func(n string, t token) (cx, error) {
		if vr := sc.find(n); n == "_" || vr == nil || vr.k == kPlot || vr.k == kHline || vr.k == kTileHead {
			return naX, nil
		}
		t.text = n
		return c.name(t, sc)
	}
	switch st := st.(type) {
	case *declS:
		return name(st.name, st.t)
	case *assignS:
		if strings.Contains(st.name, ".") {
			return naX, nil
		}
		return name(st.name, st.t)
	case *tupleDeclS:
		parts := make([]cx, len(st.names))
		for i, n := range st.names {
			v, err := name(n.text, n)
			if err != nil {
				return cx{}, err
			}
			parts[i] = v
		}
		return c.tupleOf(parts, st.t), nil
	}
	return naX, nil
}

// tupleOf is [a, b, …] of the values parts.
func (c *compiler) tupleOf(parts []cx, t token) cx {
	refs, nums := make([]ref, len(parts)), make([]num, len(parts))
	for i, p := range parts {
		parts[i] = boxed(p)
		refs[i], nums[i] = parts[i].ref, c.operand(parts[i])
	}
	v := cx{k: kTuple, n: len(parts), refs: refs, tok: t, tu: func(m *Machine) []float64 {
		out := make([]float64, len(nums))
		for i, p := range nums {
			out[i] = p.get(m)
		}
		return out
	}}
	v.first, v.parts = func(*Machine) {}, nums
	return v
}

// value compiles what a block ends with: an expression, or a tuple.
func (c *compiler) value(x expr, sc *scope) (cx, error) {
	tu, ok := x.(*tupleX)
	if !ok {
		return c.expr(x, sc)
	}
	parts := make([]cx, len(tu.xs))
	for i, e := range tu.xs {
		v, err := c.expr(e, sc)
		if err != nil {
			return cx{}, err
		}
		if v.k != kFloat && v.k != kStr {
			return cx{}, errAt(e.at(), "[ ] 里只能放数值和文字")
		}
		parts[i] = v
	}
	return c.tupleOf(parts, tu.t), nil
}

func truth(v float64) bool { return v != 0 && v == v }

func boolF(b bool) float64 {
	if b {
		return 1
	}
	return 0
}

// stmtAt is the token st starts with, or the name it is about.
func stmtAt(st stmt) token {
	switch st := st.(type) {
	case *exprS:
		return st.t
	case *declS:
		return st.t
	case *tupleDeclS:
		return st.t
	case *assignS:
		return st.t
	case *assignFieldS:
		return st.t
	case *forS:
		return st.t
	case *forInS:
		return st.t
	case *whileS:
		return st.t
	case *onceS:
		return st.t
	case *breakS:
		return st.t
	case *continueS:
		return st.t
	case *funcS:
		return st.t
	case *typeS:
		return st.t
	case *enumS:
		return st.t
	case *importS:
		return st.t
	case *badS:
		return st.t
	}
	return token{}
}

func (c *compiler) stmt(st stmt, sc *scope) (instr, error) {
	switch st := st.(type) {
	case *funcS:
		if c.local > 0 || c.depth > 0 {
			return instr{}, errAt(st.t, "函数只能在最外层定义")
		}
		return instr{}, nil
	case *typeS:
		if c.local > 0 || c.depth > 0 {
			return instr{}, errAt(st.t, "type 只能在最外层定义")
		}
		if u := c.mod.types[st.name]; u == nil || u.bad {
			return instr{}, nil
		}
		return instr{}, c.defineType(st, sc)
	case *enumS, *importS:
		if c.local > 0 || c.depth > 0 {
			return instr{}, errAt(stmtAt(st), "%s 只能写在最外层", map[bool]string{true: "enum", false: "import"}[isEnumS(st)])
		}
		return instr{}, nil
	case *badS:
		return instr{}, errPoison
	case *exprS:
		v, err := c.expr(st.x, sc)
		if err != nil {
			return instr{}, err
		}
		c.directPlot(st.x, v)
		switch v.k {
		case kFloat, kPlot, kHline, kTileHead, kVoid:
			if v.f == nil {
				return instr{}, nil
			}
			return c.runs(v), nil
		case kStr, kTuple:
			return c.runs(v), nil
		}
		return instr{}, nil
	case *declS:
		return c.decl(st, sc)
	case *tupleDeclS:
		return c.tupleDecl(st, sc)
	case *assignS:
		return c.assign(st, sc)
	case *assignFieldS:
		recv, err := c.expr(st.recv, sc)
		if err != nil {
			return instr{}, err
		}
		f, err := c.setField(recv, st.name, st.op, st.x, st.t, sc)
		return does(f), err
	case *forS, *forInS, *whileS:
		f, _, err := c.loop(st, sc, false)
		return does(f), err
	case *onceS:
		f, err := c.onceStmt(st, sc)
		return does(f), err
	case *breakS, *continueS:
		var t token
		j := jumpBreak
		if b, ok := st.(*breakS); ok {
			t = b.t
		} else {
			t, j = st.(*continueS).t, jumpContinue
		}
		if c.loops == 0 {
			return instr{}, errAt(t, "%s 只能用在循环里", t.text)
		}
		return does(func(m *Machine) { m.jump = j }), nil
	}
	return instr{}, nil
}

func isEnumS(st stmt) bool { _, ok := st.(*enumS); return ok }

func (c *compiler) tupleDecl(st *tupleDeclS, sc *scope) (instr, error) {
	v, err := c.value(st.x, sc)
	if err != nil {
		return instr{}, err
	}
	if v.k != kTuple {
		return instr{}, errAt(st.t, "右边不是 [a, b] 这样的多个值")
	}
	if v.n != len(st.names) {
		return instr{}, errAt(st.t, "右边有 %d 个值，左边是 %d 个变量", v.n, len(st.names))
	}
	slots, isText := make([]int, len(st.names)), make([]bool, len(st.names))
	var times []int
	for i, n := range st.names {
		if n.text == "_" {
			slots[i] = -1
			continue
		}
		if _, ok := sc.vars[n.text]; ok {
			return instr{}, errAt(n, "%s 已经声明过了，要改它的值请用 :=", n.text)
		}
		vr := &variable{k: kFloat, tok: n}
		if i < len(v.refs) {
			vr.ref = v.refs[i]
		}
		if isText[i] = vr.num == "string"; isText[i] {
			vr.k, vr.ref, vr.slot = kStr, ref{}, c.newStr()
		} else {
			vr.slot = c.newLocal(false)
		}
		if c.counts(n.text) {
			times = append(times, c.count(vr))
		}
		slots[i], sc.vars[n.text] = vr.slot, vr
		c.named(n, n.text, vr)
	}
	if v.parts != nil { // the names are new, so that no part can read one
		first, parts := v.first, v.parts
		return does(func(m *Machine) {
			first(m)
			m.cameAll(times)
			for i := range parts {
				x := parts[i].get(m)
				switch s := slots[i]; {
				case s < 0:
				case isText[i]:
					m.str[s] = m.unbox(x)
				default:
					m.regs[s] = x
				}
			}
		}), nil
	}
	tu := v.tu
	return does(func(m *Machine) {
		vals := tu(m)
		m.cameAll(times)
		for i, s := range slots {
			switch {
			case s < 0:
			case isText[i]:
				m.str[s] = m.unbox(vals[i])
			default:
				m.regs[s] = vals[i]
			}
		}
	}), nil
}

const (
	jumpBreak = 1 + iota
	jumpContinue
)

func (c *compiler) decl(st *declS, sc *scope) (instr, error) {
	if st.name == "_" { // _ = f(): run for what it does, as often as written
		delete(sc.vars, "_")
	}
	if _, ok := sc.vars[st.name]; ok {
		return instr{}, errAt(st.t, "%s 已经声明过了，要改它的值请用 :=", st.name)
	}
	c.hint = st.name
	v, err := c.value(st.x, sc)
	c.hint = ""
	if err != nil {
		return instr{}, err
	}
	if st.typ != "" {
		if v, err = c.as(v, st.typ, st.name, st.t); err != nil {
			return instr{}, err
		}
	}
	var konst *cx
	if st.mode == "" && sc == c.glob(c.mod) && !c.reassigned(st.name) {
		if v.konst && (v.k == kFloat || v.k == kStr) {
			k := v
			konst = &k
		}
	}
	switch v.k {
	case kTuple:
		return instr{}, errAt(st.t, "右边有好几个值，要写成 [a, b] = …")
	case kVoid, kMissing:
		if v.mixed {
			return instr{}, errAt(v.tok, "各个分支的值不是一类")
		}
		return instr{}, errAt(st.t, "右边没有值")
	case kPlot, kHline, kTileHead: // p = plot(…), for fill: the name stands for the plot
		c.directPlot(st.x, v)
		sc.vars[st.name] = &variable{k: v.k, slot: v.id, tok: st.t}
		c.named(st.t, st.name, sc.vars[st.name])
		return c.runs(v), nil
	case kStr:
		text := v.s
		slot := c.newStr()
		vr := &variable{k: kStr, slot: slot, simple: v.simple && st.mode == "", tok: st.t, konst: konst}
		sc.vars[st.name] = vr
		c.named(st.t, st.name, vr)
		if st.mode == "" && c.counts(st.name) {
			times := c.count(vr)
			return does(func(m *Machine) { m.str[slot] = text(m); m.came(times) }), nil
		}
		if st.mode != "" {
			init := c.newLocal(true)
			if st.mode == "varip" {
				c.s.varips, c.s.varipStrs = append(c.s.varips, init), append(c.s.varipStrs, slot)
			}
			return does(func(m *Machine) {
				if m.regs[init] != 1 {
					m.regs[init] = 1
					m.str[slot] = text(m)
				}
			}), nil
		}
		return does(func(m *Machine) { m.str[slot] = text(m) }), nil
	}
	slot := c.newLocal(st.mode != "")
	if st.mode == "varip" {
		c.s.varips = append(c.s.varips, slot)
	}
	if v.num == "" && v.lit != "" {
		v.num = v.lit
	}
	vr := &variable{k: kFloat, slot: slot, simple: v.simple && st.mode == "", ref: v.ref, tok: st.t, konst: konst,
		hasInputSrc: v.hasInputSrc && st.mode == "", inputSrc: v.inputSrc}
	if !c.reassigned(st.name) {
		vr.tile = v.tile
	}
	if st.mode == "varip" {
		vr.varip = len(c.s.varips)
	}
	sc.vars[st.name] = vr
	c.named(st.t, st.name, vr)
	times := -1
	if st.mode != "varip" && c.counts(st.name) {
		times = c.count(vr)
	}
	if st.mode != "" {
		slot := vr.slot
		c.held = append(c.held, vr)
		init := c.newLocal(true)
		if st.mode == "varip" {
			c.s.varips = append(c.s.varips, init)
		}
		value := v.f
		return does(func(m *Machine) {
			if m.regs[init] != 1 {
				m.regs[init] = 1
				m.regs[slot] = value(m)
			}
			if times >= 0 {
				m.came(times)
			}
		}), nil
	}
	if times >= 0 {
		slot, value := vr.slot, v.f
		return does(func(m *Machine) { m.regs[slot] = value(m); m.came(times) }), nil
	}
	return puts(slot, v), nil
}

// as is v given to the variable or the parameter name of the type typ, as
// written.
func (c *compiler) as(v cx, typ, name string, t token) (cx, error) {
	r, str, err := c.typeRef(typ, t)
	switch {
	case err != nil:
		return cx{}, err
	case isNaX(v):
		if str {
			return naStrX, nil
		}
		if r.num == "bool" && c.mod.version >= 6 {
			return cx{}, errAt(t, "版本 6 的 bool 不能是 na，%s 要写成 true 或 false", name)
		}
		v.ref = r
		return v, nil
	case v.k == kTileHead && r.obj != objTileHead:
		return cx{}, errAt(t, "%s 是 %s，右边是 %s", name, refText(r), objTileHead)
	case v.k == kVoid || v.k == kMissing || v.k == kTuple || v.k == kPlot || v.k == kHline || v.k == kTileHead:
		return v, nil
	case r.held() && !v.held() && v.k == kFloat && v.obj == "" && typeOf(v) == "":
		return cx{}, errAt(t, "%s 是 %s，右边也要是", name, refText(r))
	case fitOf(r, str, v) == fitNone:
		if r.num == "bool" && (v.num == "int" || v.num == "float") && c.mod.version < 6 {
			test := c.when(v)
			v.f, v.fast, v.ref, v.konst = flagX(test).f, flagX(test).fast, r, false
			return v, nil
		}
		if r.num == "int" && typeOf(v) == "float" { // cut off, where Pine asks for int()
			c.warn(t, "%s 是 int，右边是 float", name)
			v.ref = r
			return v, nil
		}
		if str {
			return cx{}, errAt(t, "%s 是文字，右边不是", name)
		}
		return cx{}, errAt(t, "%s 是 %s，右边是 %s", name, refText(r), valueText(v))
	}
	if v.k == kFloat {
		if v.ref = r.or(v.ref); r.num != "" {
			v.num = r.num
			if v.lit == "" && r.num == "color" {
				v.lit = r.num
			}
		}
	}
	return v, nil
}

func (c *compiler) assign(st *assignS, sc *scope) (instr, error) {
	vr := c.find(sc, st.name)
	if head, path, ok := strings.Cut(st.name, "."); ok && vr == nil && c.find(sc, head) != nil {
		f, err := c.assignField(st, head, path, sc)
		return does(f), err
	}
	if vr == nil {
		if isBuiltinName(st.name) {
			return instr{}, errAt(st.t, "%s 是内置的，不能改", st.name)
		}
		return instr{}, errAt(st.t, "%s 还没声明，第一次给值要用 =", st.name)
	}
	if vr.k == kPlot || vr.k == kHline {
		return instr{}, errAt(st.t, "%s 是 plot/hline，不能改", st.name)
	}
	if vr.k == kTileHead {
		return instr{}, errAt(st.t, "%s 是磁贴的表头，不能用 := 改", st.name)
	}
	if vr.bad {
		c.value(st.x, sc)
		return instr{}, errPoison
	}
	v, err := c.value(st.x, sc)
	if err != nil {
		return instr{}, err
	}
	vr.simple = false
	slot := vr.slot
	if vr.k == kStr {
		if v.k != kStr {
			if isNaX(v) {
				v = naStrX
			} else {
				return instr{}, errAt(st.t, "%s 是文字，不能换成数值", st.name)
			}
		}
		text := v.s
		switch st.op {
		case ":=":
			return does(func(m *Machine) { m.str[slot] = text(m) }), nil
		case "+=":
			return does(func(m *Machine) { s := text(m); m.str[slot] = m.concat(m.str[slot], s) }), nil
		}
		return instr{}, errAt(st.t, "文字只能用 := 和 +=")
	}
	if v.k != kFloat {
		return instr{}, errAt(st.t, "%s 是数值，右边也要是数值", st.name)
	}
	if (vr.arr != v.arr || vr.mat != v.mat || vr.dict != v.dict) && !isNaX(v) || vr.held() && st.op != ":=" {
		if vr.held() {
			return instr{}, errAt(st.t, "%s 是 %s，只能用 := 换成另一个", st.name, refText(vr.ref))
		}
		return instr{}, errAt(st.t, "%s 是数值，不能换成 %s", st.name, refText(v.ref))
	}
	if vr.obj != "" && v.obj != "" && vr.obj != v.obj {
		return instr{}, errAt(st.t, "%s 是 %s，右边是 %s", st.name, refText(vr.ref), refText(v.ref))
	}
	if isNaX(v) && vr.num == "bool" && c.mod.version >= 6 && st.op == ":=" {
		return instr{}, errAt(st.t, "版本 6 的 bool 不能是 na，%s 要写成 true 或 false", st.name)
	}
	vr.ref = vr.ref.or(v.ref)
	if st.op == ":=" {
		return puts(slot, v), nil
	}
	// The variable is read once the value is there: working that out may
	// have assigned it.
	do, x := arith(st.op[:1]), c.operand(v)
	if x.reg >= 0 {
		return puts(slot, numX(arithOf(st.op[:1], num{reg: slot}, x))), nil
	}
	value := x.f
	if st.op == "+=" {
		return puts(slot, numX(func(m *Machine) float64 { y := value(m); return m.regs[slot] + y })), nil
	}
	return puts(slot, numX(func(m *Machine) float64 { y := value(m); return do(m.regs[slot], y) })), nil
}

// maxSpent bounds the expressions compiled: a long function called many times
// is compiled as many times. maxInside bounds how deep they go, as maxDeep
// does before the functions called are part of them.
const maxSpent, maxInside = 1_000_000, 4000

// expr compiles an expression that gives one value.
func (c *compiler) expr(x expr, sc *scope) (cx, error) {
	if c.spent++; c.spent%256 == 0 && c.stop != nil && c.stop() {
		c.spent = maxSpent + 1 // what is left ends at once
	}
	if c.spent > maxSpent {
		return cx{}, errAt(x.at(), "脚本里的函数一层层调用得太多了")
	}
	if c.inside++; c.inside > maxInside {
		c.inside--
		return cx{}, errAt(x.at(), "这个表达式太长或嵌套得太深")
	}
	v, err := c.expr1(x, sc)
	c.inside--
	if err != nil {
		return v, err
	}
	if v.tok.end == 0 {
		v.tok = x.at()
	}
	return v, nil
}

func (c *compiler) expr1(x expr, sc *scope) (cx, error) {
	switch x := x.(type) {
	case *numLit:
		if strings.ContainsAny(x.t.text, ".eE") {
			return typed(konstX(x.t.num), "float"), nil
		}
		return typed(konstX(x.t.num), "int"), nil
	case *strLit:
		return strX(x.t.text), nil
	case *colorLit:
		v := typed(konstX(parseColor(x.t.text)), "color")
		v.lit = "color"
		return v, nil
	case *boolLit:
		v := typed(konstX(boolF(x.v)), "bool")
		v.lit = "bool"
		return v, nil
	case *naLit:
		return naX, nil
	case *nameRef:
		return c.name(x.t, sc)
	case *callX:
		return c.call(x, sc)
	case *indexX:
		return c.index(x, sc)
	case *unaryX:
		v, err := c.expr(x.x, sc)
		if err != nil {
			return cx{}, err
		}
		if v.k != kFloat || v.held() || v.obj != "" {
			return cx{}, errAt(x.t, "%s 只能用在数值上", x.op)
		}
		var out cx
		switch x.op {
		case "-":
			if v.konst {
				return typed(konstX(-v.kv), v.num), nil
			}
			f := v.f
			out = typed(numX(func(m *Machine) float64 { return -f(m) }), v.num)
			if reg := v.reg - 1; reg >= 0 {
				out.f = func(m *Machine) float64 { return -m.regs[reg] }
			}
		case "+":
			out = v
		default:
			strict := c.mod.version >= 6
			if v.konst {
				if math.IsNaN(v.kv) && !strict {
					return typed(naX, "bool"), nil
				}
				return typed(konstX(boolF(!truth(v.kv))), "bool"), nil
			}
			if test := c.when(v); strict || v.flag {
				out = typed(flagX(func(m *Machine) bool { return !test(m) }), "bool")
				break
			}
			f := v.f
			out = typed(numX(func(m *Machine) float64 {
				a := f(m)
				if a != a {
					return nan
				}
				return boolF(!truth(a))
			}), "bool")
		}
		out.simple = v.simple
		if v.konst {
			return typed(konstX(v.kv), out.num), nil
		}
		return out, nil
	case *binaryX:
		return c.binary(x, sc)
	case *ternaryX:
		cond, err := c.expr(x.c, sc)
		if err != nil {
			return cx{}, err
		}
		defer c.fork(!cond.simple)()
		a, err := c.expr(x.a, sc)
		if err != nil {
			return cx{}, err
		}
		b, err := c.expr(x.b, sc)
		if err != nil {
			return cx{}, err
		}
		a, b, err = unify(a, b, x.t)
		if err != nil {
			return cx{}, err
		}
		simple := cond.simple && a.simple && b.simple
		if cond.k != kFloat {
			return cx{}, errAt(x.c.at(), "? 前面要是真假值")
		}
		c.adviseBool(cond, x.c.at())
		if cond.konst && a.konst && b.konst { // a constant, as an input's default may be
			if truth(cond.kv) {
				return a, nil
			}
			return b, nil
		}
		test := c.cond(cond)
		if a.k == kStr {
			yes, no := a.s, b.s
			return cx{k: kStr, simple: simple, s: func(m *Machine) string {
				if test.holds(m) {
					return yes(m)
				}
				return no(m)
			}}, nil
		}
		return cx{k: kFloat, simple: simple, ref: join(a, b), f: choose(test, c.operand(a), c.operand(b))}, nil
	case *tupleX:
		return cx{}, errAt(x.t, "[a, b] 只能写在函数的最后一行，当返回值")
	case *loopX:
		return c.loopValue(x, sc)
	case *ifX:
		return c.ifExpr(x, sc)
	case *switchX:
		return c.switchExpr(x, sc)
	case *fieldX:
		recv, err := c.expr(x.x, sc)
		if err != nil {
			return cx{}, err
		}
		return c.fields(recv, x.name, x.t)
	}
	return cx{}, errAt(x.at(), "看不懂这里")
}

func isNaX(v cx) bool { return v.k == kFloat && v.konst && math.IsNaN(v.kv) }

// unify makes a and b the same kind, na taking the other's.
func unify(a, b cx, t token) (cx, cx, error) {
	switch {
	case a.k == b.k:
	case a.k == kStr && isNaX(b):
		b = naStrX
	case b.k == kStr && isNaX(a):
		a = naStrX
	default:
		return a, b, errAt(t, "两边的值不是一类（一边是文字，一边是数值）")
	}
	if a.k != kFloat && a.k != kStr {
		return a, b, errAt(t, "这里只能是数值或文字")
	}
	if a.k == kFloat && !isNaX(a) && !isNaX(b) && (a.held() || b.held() || a.obj != "" || b.obj != "") && fitOf(a.ref, false, b) == fitNone {
		return a, b, errAt(t, "两边的值不是一类：%s 和 %s", valueText(a), valueText(b))
	}
	return a, b, nil
}

func (c *compiler) binary(x *binaryX, sc *scope) (cx, error) {
	l, err := c.expr(x.l, sc)
	if err != nil {
		return cx{}, err
	}
	back := c.fork((x.op == "and" || x.op == "or") && c.mod.lazy() && !l.simple)
	r, err := c.expr(x.r, sc)
	back()
	if err != nil {
		return cx{}, err
	}
	simple := l.simple && r.simple
	if l.k == kStr && isNaX(r) {
		r = naStrX
	} else if r.k == kStr && isNaX(l) {
		l = naStrX
	}
	if l.k == kStr || r.k == kStr {
		if l.k != r.k {
			return cx{}, errAt(x.t, "文字和数值不能直接 %s，数值请先用 str.tostring() 转成文字", x.op)
		}
		var out cx
		a, b := l.s, r.s
		switch x.op {
		case "+":
			texts := []func(m *Machine) string{a}
			if l.texts != nil && len(l.texts) < maxChain {
				texts = l.texts
			}
			texts = append(slices.Clip(texts), b)
			out = cx{k: kStr, s: joined(texts)}
			out.texts = texts
		case "==", "!=":
			same := x.op == "=="
			test := func(m *Machine) bool {
				s, t := a(m), b(m)
				return (s == t) == same && s != naStr && t != naStr
			}
			if l.konst && l.ks == naStr || r.konst && r.ks == naStr {
				c.warnNa(x)
				test = func(m *Machine) bool { return (a(m) == b(m)) == same }
			} else if r.konst { // as mode == "Fast"
				ks := r.ks
				test = func(m *Machine) bool { s := a(m); return (s == ks) == same && s != naStr }
			}
			out = typed(flagX(test), "bool")
		default:
			return cx{}, errAt(x.t, "文字不能用 %s", x.op)
		}
		out.simple = simple
		if l.konst && r.konst {
			if out.k == kStr {
				return strX(out.s(nil)), nil
			}
			return typed(konstX(out.f(nil)), out.num), nil
		}
		return out, nil
	}
	if l.k != kFloat || r.k != kFloat || l.held() || r.held() {
		return cx{}, errAt(x.t, "%s 两边要是数值", x.op)
	}
	if l.isEnum() || r.isEnum() {
		if x.op != "==" && x.op != "!=" || l.obj != r.obj && !isNaX(l) && !isNaX(r) {
			return cx{}, errAt(x.t, "%s 两边不是一类：%s 和 %s", x.op, valueText(l), valueText(r))
		}
	}
	op := x.op
	var out cx
	switch op {
	case "+", "-", "*", "/", "%":
		ints := l.num == "int" && r.num == "int"
		whole := op == "/" && ints && l.konst && r.konst && c.mod.version < 6 && c.mod.version > 4 // 5 / 2 is 2, but in version 6
		if op == "/" && !whole {
			ints = false
		}
		if l.konst && r.konst {
			v := arith(op)(l.kv, r.kv)
			if whole {
				v = math.Trunc(v)
			}
			out = konstX(v)
		} else {
			out = numX(arithOf(op, c.operand(l), c.operand(r)))
		}
		if ints {
			out.num = "int"
		} else if l.num == "float" || r.num == "float" || op == "/" {
			out.num = "float"
		}
	case "==", "!=", "<", ">", "<=", ">=":
		if (op == "==" || op == "!=") && (writtenNa(x.l) || writtenNa(x.r)) {
			c.warnNa(x)
			a, b := c.operand(l), c.operand(r)
			out = flagX(func(m *Machine) bool { x := a.get(m); return eqNa(x, b.get(m)) == (op == "==") })
			out.num = "bool"
			break
		}
		out = flagX(compareOf(op, c.operand(l), c.operand(r)))
		if l.konst && r.konst {
			out = konstX(boolF(compareOf(op, fixedNum(l.kv), fixedNum(r.kv))(nil)))
		}
		out.num = "bool"
	case "and", "or":
		c.adviseBool(l, x.l.at())
		c.adviseBool(r, x.r.at())
		out = c.logic(op == "and", l, r)
		if l.konst && r.konst {
			out = konstX(boolF(out.test(nil)))
		}
		out.num = "bool"
	default:
		return cx{}, errAt(x.t, "不认识运算符 %s", op)
	}
	if !out.konst {
		out.simple = simple
	} else if out.num == "bool" {
		out.lit = "bool"
	}
	return out, nil
}

// writtenNa is whether x is the word na, not something that works out to it.
func writtenNa(x expr) bool { _, ok := x.(*naLit); return ok }

// warnNa is for x == na. Elsewhere that never holds, or is an error; here it was
// always taken for na(x).
func (c *compiler) warnNa(x *binaryX) {
	c.warn(x.t, "不要用 %s 和 na 比较，要写 na(x)：这里按 na(x) 算，别处永远是 false", x.op)
}

// fixedNum is the constant v without a register, for what is worked out as
// the script compiles.
func fixedNum(v float64) num { return num{reg: -1, f: func(*Machine) float64 { return v }} }

// maxChain is how many operands are taken into one list: each operator makes
// the list anew, so that a thousand of them would copy half a million.
const maxChain = 32

// logic is l and r, or l or r. Where those are lazy a chain of them is one
// list to go through; before version 6 each operand is worked out in any case.
func (c *compiler) logic(and bool, l, r cx) cx {
	a, b := c.cond(l), c.cond(r)
	if !c.mod.lazy() {
		if and {
			return flagX(func(m *Machine) bool { x, y := a.holds(m), b.holds(m); return x && y })
		}
		return flagX(func(m *Machine) bool { x, y := a.holds(m), b.holds(m); return x || y })
	}
	list := func(chain []cond, one cond) []cond {
		if chain == nil || len(chain) >= maxChain {
			return []cond{one}
		}
		return chain
	}
	if and {
		all := slices.Concat(list(l.all, a), list(r.all, b))
		out := flagX(both(all))
		out.all = all
		return out
	}
	any := slices.Concat(list(l.any, a), list(r.any, b))
	out := flagX(either(any))
	out.any = any
	return out
}

func (c *compiler) ifExpr(x *ifX, sc *scope) (cx, error) {
	tests := make([]cond, len(x.conds))
	blocks := make([][]instr, len(x.conds))
	vals := make([]cx, len(x.conds))
	c.local++
	defer func() { c.local-- }()
	for i, ce := range x.conds {
		cond, err := c.expr(ce, sc)
		if err != nil {
			return cx{}, err
		}
		if cond.k != kFloat {
			return cx{}, errAt(ce.at(), "if 的条件要是真假值")
		}
		c.adviseBool(cond, ce.at())
		tests[i] = c.cond(cond)
		defer c.fork(!cond.simple)() // what comes is not of every bar, the conditions after this one included
		if blocks[i], vals[i], err = c.blockValue(x.blocks[i], newScope(sc)); err != nil {
			return cx{}, err
		}
	}
	var els []instr
	ev := naX
	if x.els != nil {
		var err error
		if els, ev, err = c.blockValue(x.els, newScope(sc)); err != nil {
			return cx{}, err
		}
	}
	return c.branches(x.t, tests, nil, blocks, vals, els, ev)
}

// branches is the value of the first of blocks whose test holds, or whose
// place first gives, else els's. Blocks that end with values of different
// kinds give none.
func (c *compiler) branches(t token, tests []cond, first func(m *Machine) int, blocks [][]instr, vals []cx, els []instr, ev cx) (cx, error) {
	all := append(append([]cx(nil), vals...), ev)
	k, mixed := kVoid, false
	for _, v := range all {
		switch {
		case v.k == kVoid || v.k == kPlot || v.k == kHline || v.k == kTileHead || isNaX(v):
		case k == kVoid:
			k = v.k
		case k != v.k:
			mixed = true
		}
	}
	if k == kVoid && slices.ContainsFunc(all, isNaX) {
		k = kFloat
	}
	n, refs := 0, []ref(nil)
	var of ref
	idle := make([]bool, len(all)) // there is nothing to run for the value
	for i, v := range all {
		idle[i] = isNaX(v) || v.k == kVoid && v.f == nil
		if v.k == k {
			switch k {
			case kTuple:
				if n > 0 && n != v.n {
					mixed = true
				}
				if n, refs = v.n, slices.Clone(refs); refs == nil {
					refs = make([]ref, n)
				}
				for j := range min(len(v.refs), len(refs)) {
					refs[j] = refs[j].or(v.refs[j])
				}
			case kFloat:
				if !isNaX(v) {
					if of == (ref{}) {
						of = v.ref
					} else if of != v.ref && (of.held() || v.held() || of.obj != "" || v.obj != "") {
						mixed = mixed || fitOf(of, false, v) == fitNone
					} else {
						of = join(cx{k: kFloat, ref: of}, v)
					}
				}
			}
			continue
		}
		switch k {
		case kStr:
			f := v.f
			all[i] = cx{k: kStr, s: func(m *Machine) string {
				if f != nil {
					f(m)
				}
				return naStr
			}}
		case kFloat, kTuple:
			if v.k == kVoid && v.f == nil {
				all[i] = naX
			}
		}
	}
	blocks = append(slices.Clone(blocks), els)
	// For what they do alone, the blocks are run and then what they end with,
	// unless that is only a variable or a constant to read.
	last := make([]func(*Machine), len(all))
	for i, v := range all {
		if !idle[i] && v.reg == 0 && !v.konst && (v.f != nil || v.s != nil || v.tu != nil) {
			last[i] = v.effect()
		}
	}
	// run runs a block and gives its place.
	run := func(m *Machine) int {
		i := firstOf(m, tests)
		runBlock(m, blocks[i])
		return i
	}
	if first != nil {
		run = func(m *Machine) int {
			i := first(m)
			runBlock(m, blocks[i])
			return i
		}
	}
	do := func(m *Machine) {
		if end := last[run(m)]; end != nil {
			end(m)
		}
	}
	if len(tests) == 1 && len(els) == 0 && last[1] == nil { // most ifs
		test, block, end := tests[0].test(), blocks[0], last[0]
		do = func(m *Machine) {
			if test(m) {
				runBlock(m, block)
				if end != nil {
					end(m)
				}
			}
		}
	}
	if mixed || k == kVoid {
		out := cx{k: kVoid, mixed: mixed, tok: t, f: func(m *Machine) float64 { do(m); return nan }}
		out.do = do
		return out, nil
	}
	switch k {
	case kStr:
		ends := make([]func(*Machine) string, len(all))
		for i, v := range all {
			ends[i] = v.s
		}
		out := cx{k: kStr, s: func(m *Machine) string { return ends[run(m)](m) }}
		out.do = do
		return out, nil
	case kTuple:
		ends := make([]func(*Machine) []float64, len(all))
		for i, v := range all {
			ends[i] = v.tu
		}
		out := cx{k: kTuple, n: n, refs: refs, tu: func(m *Machine) []float64 {
			if end := ends[run(m)]; end != nil {
				return end(m)
			}
			out := make([]float64, n)
			for i := range out {
				out[i] = nan
			}
			return out
		}}
		return out, nil
	}
	ends := make([]num, len(all))
	for i, v := range all {
		if v.f == nil {
			v = naX
		}
		ends[i] = c.operand(v)
	}
	out := numX(func(m *Machine) float64 { return ends[run(m)].get(m) })
	if of.num == "bool" && c.mod.version >= 6 { // no block ran, or one with no value: false
		f := out.f
		out.f = func(m *Machine) float64 { return nzOr(f(m), 0) }
	}
	out.ref, out.do = of, do
	return out, nil
}

func (c *compiler) switchExpr(x *switchX, sc *scope) (cx, error) {
	var subject cx
	if x.subject != nil {
		var err error
		if subject, err = c.expr(x.subject, sc); err != nil {
			return cx{}, err
		}
	}
	c.local++
	defer func() { c.local-- }()
	defer c.fork(x.subject == nil || !subject.simple || !literal(x.cases))()
	var conds []cx
	var blocks [][]instr
	var vals []cx
	var els []instr
	ev := naX
	for _, cs := range x.cases {
		ss, v, err := c.blockValue(cs.body, newScope(sc))
		if err != nil {
			return cx{}, err
		}
		if cs.match == nil {
			els, ev = ss, v
			continue
		}
		mt, err := c.expr(cs.match, sc)
		if err != nil {
			return cx{}, err
		}
		if x.subject != nil {
			if isNaX(mt) && subject.k == kStr {
				mt = naStrX
			}
			if mt.k != subject.k || mt.k == kFloat && (mt.obj != "" || subject.obj != "") && fitOf(subject.ref, false, mt) == fitNone {
				return cx{}, errAt(cs.match.at(), "这个分支和 switch 的值不是一类")
			}
		} else if mt.k != kFloat {
			return cx{}, errAt(cs.match.at(), "if 的条件要是真假值")
		}
		conds, blocks, vals = append(conds, mt), append(blocks, ss), append(vals, v)
	}
	if x.subject == nil {
		tests := make([]cond, len(conds))
		for i, v := range conds {
			tests[i] = c.cond(v)
		}
		return c.branches(x.t, tests, nil, blocks, vals, els, ev)
	}
	if len(conds) == 0 {
		conds, blocks, vals = []cx{subject}, [][]instr{nil}, []cx{{k: kVoid}}
	}
	// The subject is worked out once.
	var first func(m *Machine) int
	if subject.k == kStr {
		of, texts := subject.s, make([]func(*Machine) string, len(conds))
		for i, v := range conds {
			texts[i] = v.s
		}
		first = func(m *Machine) int {
			s := of(m)
			for i, text := range texts {
				if s == text(m) {
					return i
				}
			}
			return len(texts)
		}
	} else {
		of, nums := subject.f, make([]num, len(conds))
		for i, v := range conds {
			nums[i] = c.operand(v)
		}
		first = func(m *Machine) int {
			v := of(m)
			for i := range nums {
				if sameNum(v, nums[i].get(m)) {
					return i
				}
			}
			return len(nums)
		}
	}
	return c.branches(x.t, nil, first, blocks, vals, els, ev)
}

// index compiles x[k], x's value k bars back.
func (c *compiler) index(x *indexX, sc *scope) (cx, error) {
	base, err := c.expr(x.x, sc)
	if err != nil {
		return cx{}, err
	}
	off, err := c.expr(x.off, sc)
	if err != nil {
		return cx{}, err
	}
	if off.k != kFloat {
		return cx{}, errAt(x.t, "[ ] 里要是数字")
	}
	if base.k != kFloat && base.k != kStr {
		return cx{}, errAt(x.t, "只有数值和文字能取历史值 [ ]")
	}
	if base.k == kStr {
		return c.textIndex(base, off, x.t)
	}
	if off.konst && off.kv < 0 {
		return cx{}, errAt(x.t, "历史引用不能是负数")
	}
	hist := base.hist
	buf := base.histSlot - 1 // the slot with the history, below 0 when it is not in one
	if buf >= 0 {
		c.requireHistory(buf, off)
		c.refHist = append(c.refHist, holder{buf, base.ref})
		if times, ok := c.counted[buf]; ok {
			hist, buf = countedHist(buf, times), -1
		}
	}
	if base.konst { // a constant was the same on every bar before
		kv := base.kv
		buf, hist = -1, func(m *Machine, k int) float64 {
			if k > m.i {
				return math.NaN()
			}
			return kv
		}
	}
	if hist == nil { // kept as it is worked out
		timeless := c.timeless(x.x, sc)
		early := !timeless && c.forks > 0 && c.ahead != nil && c.local == 0 && c.depth == 0 && c.plain(x.x)
		at, times := 0, 0
		if c.forks > 0 && !timeless && !early {
			at, times = c.countedSlot()
		} else {
			at = c.newLocal(false)
		}
		c.requireHistory(at, off)
		c.refHist = append(c.refHist, holder{at, base.ref})
		if timeless { // year[1]: known on every bar, even where this is passed over
			c.pre = append(c.pre, puts(at, base))
			buf, hist = at, bufHist(at)
		} else if early { // (-x)[1] behind an and that is passed over: x is known by now on every bar
			*c.ahead = append(*c.ahead, puts(at, base))
			buf, hist = at, bufHist(at)
		} else if c.forks > 0 {
			eval, past := base.f, countedHist(at, times)
			buf, hist = -1, func(m *Machine, k int) float64 {
				m.regs[at] = eval(m)
				m.came(times)
				return past(m, k)
			}
		} else {
			eval := base.f
			buf, hist = -1, func(m *Machine, k int) float64 {
				m.regs[at] = eval(m)
				if k > m.i {
					return math.NaN()
				}
				return m.history(at, k)
			}
		}
	}
	past := c.back(hist, buf, off)
	if of := barValues[base.source]; of != barIndex && off.konst && off.kv >= 0 && off.kv < math.MaxInt32 { // close[1]
		n := int(off.kv)
		past = func(m *Machine) float64 {
			if n > m.i {
				return nan
			}
			return of.at(m, m.i-n)
		}
	}
	out := numX(past)
	if base.num == "bool" && c.mod.version >= 6 { // before the first bar: false
		out = numX(func(m *Machine) float64 { return nzOr(past(m), 0) })
	}
	out.test = func(m *Machine) bool { return truth(past(m)) }
	if off.konst && off.kv >= 1 && off.kv < math.MaxInt32 && buf >= 0 { // white[2]
		n := int(off.kv)
		out.test = func(m *Machine) bool { return m.i >= n && truth(m.buf[buf][(m.i-n)&m.masks[buf]]) }
	}
	out.ref = base.ref
	out.past = off.konst && off.kv >= 1 && !math.IsInf(off.kv, 0)
	return out, nil
}

// back is the value off bars back of what has the history hist, na where off
// is na or negative. buf, when not below 0, is the slot that has it.
func (c *compiler) back(hist func(m *Machine, k int) float64, buf int, off cx) func(m *Machine) float64 {
	if off.konst && off.kv >= 0 && off.kv < math.MaxInt32 {
		n := int(off.kv)
		if buf < 0 || n == 0 {
			return func(m *Machine) float64 { return hist(m, n) }
		}
		return func(m *Machine) float64 {
			at := m.i - n
			if at < 0 {
				return nan
			}
			return m.buf[buf][at&m.masks[buf]]
		}
	}
	by := c.operand(off)
	return func(m *Machine) float64 {
		k := by.get(m)
		if !(k >= 0) {
			return nan
		}
		n := int(min(k, math.MaxInt32))
		if buf < 0 {
			return hist(m, n)
		}
		if n > m.i {
			return nan
		}
		return m.history(buf, n)
	}
}

// timeless is whether x is made of nothing but built-in variables and
// constants, so that it can be worked out as a bar begins.
func (c *compiler) timeless(x expr, sc *scope) bool {
	ok := true
	visit(x, func(node any) {
		switch n := node.(type) {
		case *nameRef:
			_, builtin := builtinVars[n.t.text]
			ok = ok && builtin && c.find(sc, n.t.text) == nil
		case *numLit, *boolLit, *naLit, *binaryX, *unaryX, *ternaryX:
		default:
			ok = false
		}
	})
	return ok
}

// plain is whether x is made of nothing but names, constants and operators:
// working it out changes nothing, and is over before the statement it is in.
func (c *compiler) plain(x expr) bool {
	ok := true
	visit(x, func(node any) {
		switch node.(type) {
		case *nameRef, *numLit, *boolLit, *naLit, *binaryX, *unaryX, *ternaryX:
		default:
			ok = false
		}
	})
	return ok
}

// textIndex is base[off] of text: the number standing for it on each bar is
// kept, and read back as text.
func (c *compiler) textIndex(base, off cx, t token) (cx, error) {
	if off.konst && off.kv < 0 {
		return cx{}, errAt(t, "历史引用不能是负数")
	}
	eval, buf := func(*Machine) {}, 0
	if base.histSlot > 0 {
		buf = c.textHistory(base.histSlot - 1)
	} else if text := base.s; c.forks > 0 {
		at, times := c.countedSlot()
		buf, eval = at, func(m *Machine) { m.regs[at] = m.box(text(m)); m.came(times) }
	} else {
		buf = c.newLocal(false)
		eval = func(m *Machine) { m.regs[buf] = m.box(text(m)) }
	}
	c.requireHistory(buf, off)
	now, by := base.s, off.f
	past := bufHist(buf)
	if times, ok := c.counted[buf]; ok {
		past = countedHist(buf, times)
	}
	return cx{k: kStr, s: func(m *Machine) string {
		k := by(m)
		eval(m)
		switch {
		case !(k >= 0) || k > float64(m.i):
			return naStr
		case k == 0:
			return now(m)
		}
		return m.unbox(past(m, int(k)))
	}}, nil
}

// bufHist is the history of a buffer.
func bufHist(buf int) func(m *Machine, k int) float64 {
	return func(m *Machine, k int) float64 {
		if k > m.i {
			return math.NaN()
		}
		return m.history(buf, k)
	}
}

// valueOf is what the variable v holds.
func (c *compiler) valueOf(v *variable) cx {
	if v.konst != nil {
		return *v.konst
	}
	slot := v.slot
	switch v.k {
	case kStr:
		return cx{k: kStr, simple: v.simple, s: func(m *Machine) string { return m.str[slot] }, histSlot: slot + 1}
	case kPlot, kHline, kTileHead:
		return cx{k: v.k, id: slot}
	}
	x := inReg(slot)
	x.simple, x.ref, x.histSlot, x.hist, x.hasInputSrc, x.inputSrc = v.simple, v.ref, slot+1, bufHist(slot), v.hasInputSrc, v.inputSrc
	x.tile = v.tile
	return x
}

// running are the built-in variables made up bar by bar: worked out on each,
// also when what names them is passed over.
var running = map[string]bool{"ta.obv": true, "ta.accdist": true, "ta.vwap": true, "ta.pvt": true, "ta.nvi": true, "ta.pvi": true, "ta.wad": true}

func (c *compiler) runningVar(name string, b func(*compiler) cx) cx {
	slot, ok := c.runningAt[name]
	if !ok {
		back := c.atTop()
		v := b(c)
		back()
		if slot = c.newLocal(false); c.runningAt == nil {
			c.runningAt = map[string]int{}
		}
		c.runningAt[name] = slot
		c.pre = append(c.pre, puts(slot, v))
	}
	return c.valueOf(&variable{k: kFloat, slot: slot, ref: ref{num: "float"}})
}

func (c *compiler) name(t token, sc *scope) (cx, error) {
	if v := c.find(sc, t.text); v != nil {
		if v.bad {
			return cx{}, errPoison
		}
		x := c.valueOf(v)
		x.tok = t
		return x, nil
	}
	if v, ok, err := c.moduleName(t); ok {
		return v, err
	}
	if b, ok := builtinVars[t.text]; ok {
		c.nameAt = t
		if ofRange[t.text] {
			c.readsRange()
		}
		switch t.text {
		case "last_bar_index", "last_bar_time":
			c.s.globalTail = true
		case "timenow":
			c.s.wallClock = true
		case "barstate.islastconfirmedhistory":
			c.s.lastHistory = true
		}
		if running[t.text] {
			return c.runningVar(t.text, b), nil
		}
		return builtinTyped(t.text, b(c)), nil
	}
	if now := c.oldName(t.text); now != "" {
		t.text = now
		return c.name(t, sc)
	}
	if len(c.userFuncs(t.text)) > 0 {
		return cx{}, errAt(t, "%s 是函数，要加括号调用", t.text)
	}
	if head, path, ok := strings.Cut(t.text, "."); ok {
		if c.find(sc, head) != nil { // p.price
			recv, err := c.name(token{kind: tkIdent, text: head, start: t.start, end: t.start + len(head)}, sc)
			if err != nil {
				return cx{}, err
			}
			return c.fields(recv, path, t)
		}
	}
	return cx{}, c.noName(t, sc)
}

// reassigned is whether the module being compiled assigns name again
// anywhere, with := or += and the like: read off its text, a match in a
// comment or of a field of the same name only keeping a global from being
// a constant.
func (c *compiler) reassigned(name string) bool { return c.mod.reassigned(name) }

func (mod *module) reassigned(name string) bool {
	if mod.assigned == nil {
		mod.assigned = map[string]bool{}
		for _, m := range assignRE.FindAllStringSubmatch(mod.src, -1) {
			mod.assigned[m[1]] = true
		}
	}
	return mod.assigned[name]
}

// indexed is whether the script asks for the past of something named name,
// read off its text as well.
func (mod *module) indexed(name string) bool {
	if mod.pasts == nil {
		mod.pasts = map[string]bool{}
		for _, m := range indexRE.FindAllStringSubmatch(mod.src, -1) {
			mod.pasts[m[1]] = true
		}
	}
	return mod.pasts[name]
}

var indexRE = regexp.MustCompile(`([A-Za-z_][A-Za-z_0-9]*)\s*\[`)

var assignRE = regexp.MustCompile(`([A-Za-z_][A-Za-z_0-9]*)\s*(?::=|\+=|-=|\*=|/=|%=)`)

// shadowedCall is whether ns.name(…), ns a variable of the script's named as
// a kind of drawing (for line in line.all), is that kind's function: one
// that is no method, as line.new, or given more arguments than its method
// takes, as line.delete(line).
func shadowedCall(ns, name string, x *callX) bool {
	meth, ok := objMethods[ns][name]
	return ok && (meth.params[0] != "id" || len(x.args) > len(meth.params)-1)
}

// silent are the functions a request's expression does not run again.
var silent = map[string]bool{"alert": true, "alertcondition": true, "log.info": true, "log.warning": true, "log.error": true, "runtime.error": true,
	"strategy.entry": true, "strategy.order": true, "strategy.exit": true, "strategy.close": true, "strategy.close_all": true, "strategy.cancel": true, "strategy.cancel_all": true}

func isBuiltinName(n string) bool {
	_, ok := builtinVars[n]
	return ok
}

// method compiles the method name of recv: a.push(x) is array.push(a, x),
// l.delete() is line.delete(l), p.update() one of the script's own, and
// p.ln.delete() line.delete(p.ln).
func (c *compiler) method(recv cx, name string, x *callX, sc *scope) (cx, error) {
	if i := strings.LastIndexByte(name, '.'); i >= 0 {
		var err error
		if recv, err = c.fields(recv, name[:i], x.t); err != nil {
			return cx{}, err
		}
		name = name[i+1:]
	}
	if fs := c.userMethods(name); len(fs) > 0 {
		builtin := c.hasMethod(recv, name)
		out, ok, err := c.callMethod(fs, recv, x, sc, builtin)
		if ok || err != nil {
			return out, err
		}
		if !builtin {
			return cx{}, errAt(x.t, "方法 %s 的参数和它的定义对不上", name)
		}
	}
	if v := c.glob(c.mod).vars[name]; v != nil && v.bad { // one whose statement did not compile
		return cx{}, errPoison
	}
	if recv.k != kFloat {
		return cx{}, errAt(x.t, "%s 没有方法 %s", valueText(recv), name)
	}
	if u := c.types[recv.obj]; u != nil && !recv.held() {
		return c.udtCall(u, name, &recv, x, sc)
	}
	if isTile(recv.obj) && !recv.held() {
		return c.tileCall(recv.obj, name, &recv, x, sc)
	}
	switch {
	case recv.arr:
		return c.arrayCall(name, &recv, x, sc)
	case recv.mat:
		return c.matrixCall(name, &recv, x, sc)
	case recv.dict:
		return c.dictCall(name, &recv, x, sc)
	case recv.num != "" || recv.isEnum():
		return cx{}, errAt(x.t, "%s 没有方法 %s", valueText(recv), name)
	}
	raw, err := c.rawArgs(x, sc)
	if err != nil {
		return cx{}, err
	}
	// recv is worked out once, before the method: it is read twice when
	// its kind shows only as it runs, and keep.shift() must shift once.
	slot, eval := c.newLocal(false), recv.f
	once := recv
	once.f, once.fast, once.hist, once.konst = inReg(slot).f, inReg(slot).fast, nil, false
	var out cx
	if recv.obj == objPoint {
		out, err = c.pointCall(name, append([]argv{{v: once}}, raw...), x.t)
	} else {
		out, err = c.objCall(recv.obj, name, &once, raw, x.t)
	}
	if err != nil || out.konst {
		return out, err
	}
	if s := out.s; s != nil {
		out.texts, out.s = nil, func(m *Machine) string { m.regs[slot] = eval(m); return s(m) }
	}
	if f := out.f; f != nil {
		out = out.with(func(m *Machine) float64 { m.regs[slot] = eval(m); return f(m) })
	}
	return out, nil
}

// hasMethod is whether recv has a built-in method name.
func (c *compiler) hasMethod(recv cx, name string) bool {
	switch {
	case recv.k != kFloat:
		return false
	case recv.arr:
		_, ok := arrOps[name]
		_, order := orderOps[name]
		return ok || order || name == "join"
	case recv.mat:
		_, ok := matOps[name]
		return ok || name == "mult" || name == "sum" || name == "diff"
	case recv.dict:
		_, ok := dictOps[name]
		return ok
	case c.types[recv.obj] != nil:
		return name == "copy"
	case recv.obj == objPoint:
		return name == "copy"
	case isTile(recv.obj):
		_, ok := tileParams[recv.obj][name]
		return ok && name != "" && name != "header_cell"
	case recv.obj != "":
		_, ok := objMethods[recv.obj][name]
		return ok || objIgnored[recv.obj+"."+name]
	case recv.num != "":
		return false
	}
	return true // of what kind shows only as it runs
}

// call compiles a call of one of the script's functions, or a built-in one.
func (c *compiler) call(x *callX, sc *scope) (cx, error) {
	if x.recv != nil { // lines.shift().delete()
		recv, err := c.expr(x.recv, sc)
		if err != nil {
			return cx{}, err
		}
		return c.method(recv, x.fn, x, sc)
	}
	ns, name, dotted := strings.Cut(x.fn, ".")
	if lib := c.mod.imports[ns]; dotted && lib != nil && lib.bad {
		return cx{}, errPoison
	}
	if fs := c.userFuncs(x.fn); len(fs) > 0 {
		if lib := c.mod.imports[ns]; dotted && lib != nil && lib.own && ourWay[name] {
			c.warn(x.t, "%s 是 Chartwick 按公开说明自己写的，数值可能和原来的库不同", x.fn)
		}
		return c.callUser(fs, x, sc)
	}
	if out, ok, err := c.rsiOfTwo(x, sc); ok || err != nil {
		return out, err
	}
	if now := c.modern(x, sc); now.fn != x.fn {
		x, ns, name, dotted = now, "", now.fn, true
		if ns, name, dotted = strings.Cut(x.fn, "."); len(preludeFuncs().funcs[x.fn]) > 0 {
			return c.callUser(preludeFuncs().funcs[x.fn], x, sc)
		}
	} else {
		x = now
	}
	if v := sc.find(x.fn); v != nil && v.bad {
		return cx{}, errPoison
	}
	switch {
	case requestParams[x.fn] != nil:
		return c.security(x, sc)
	case x.fn == "timestamp":
		return compileTimestamp(c, x, sc)
	case x.fn == "request.footprint" && c.mod.imports[footprintLib] != nil:
		return c.callUser(c.mod.imports[footprintLib].funcs["ask"], x, sc)
	}
	if dotted && c.find(sc, ns) != nil && !shadowedCall(ns, name, x) { // a.push(x), l.delete()
		recv, err := c.name(token{kind: tkIdent, text: ns, start: x.t.start, end: x.t.start + len(ns)}, sc)
		if err != nil {
			return cx{}, err
		}
		if b := builtinFuncs[x.fn]; b == nil || recv.held() || recv.obj != "" || len(c.userMethods(name)) > 0 {
			return c.method(recv, name, x, sc)
		} // else a variable named as a namespace, as str: str.length(str)
	}
	if u := c.typeCalled(x.fn); u != nil { // pivot.new(…), lib.pivot.new(…)
		if u.bad {
			return cx{}, errPoison
		}
		return c.udtCall(u, x.fn[strings.LastIndexByte(x.fn, '.')+1:], nil, x, sc)
	}
	if dotted {
		if lib, rest := c.imported(x.fn); lib != nil && builtinFuncs[x.fn] == nil {
			if head, path, ok := strings.Cut(rest, "."); ok && lib.decls[head] != nil {
				recv, _, err := c.moduleName(token{kind: tkIdent, text: ns + "." + head, start: x.t.start, end: x.t.end})
				if err != nil {
					return cx{}, err
				}
				return c.method(recv, path, x, sc)
			}
			return cx{}, errAt(x.t, "%s 里没有 %s", lib.path, rest)
		}
		for i := strings.LastIndexByte(x.fn, '.'); i >= len(ns); i = strings.LastIndexByte(x.fn[:max(i, 0)], '.') {
			_, isFunc := builtinFuncs[x.fn]
			if b := builtinVars[x.fn[:i]]; b != nil && !isFunc { // label.all.size(), close.times2()
				return c.method(builtinTyped(x.fn[:i], b(c)), x.fn[i+1:], x, sc)
			}
			if v, ok, err := c.moduleName(token{kind: tkIdent, text: x.fn[:i], start: x.t.start, end: x.t.start + i}); ok && err == nil { // mode.fast.name()
				return c.method(v, x.fn[i+1:], x, sc)
			}
		}
	}
	if slices.Contains(drawingKinds, x.fn) || x.fn == objPoint { // line(na), chart.point(na): a cast
		raw, err := c.rawArgs(x, sc)
		if err != nil {
			return cx{}, err
		}
		if len(raw) != 1 || raw[0].v.k != kFloat {
			return cx{}, errAt(x.t, "%s(…) 要一个参数，如 %s(na)", x.fn, x.fn)
		}
		v := raw[0].v
		v.obj, v.num = x.fn, ""
		return v, nil
	}
	switch ns {
	case objLabel, objLine, objBox, objLineFill, objPolyline, objTable:
		raw, err := c.rawArgs(x, sc)
		if err != nil {
			return cx{}, err
		}
		return c.objCall(ns, name, nil, raw, x.t)
	case "chart":
		if pn, ok := strings.CutPrefix(name, "point."); ok {
			raw, err := c.rawArgs(x, sc)
			if err != nil {
				return cx{}, err
			}
			return c.pointCall(pn, raw, x.t)
		}
	case "tile":
		if kind, of, ok := tileFunc(x.fn); ok {
			return c.tileCall(kind, of, nil, x, sc)
		}
	case "fill":
		if !dotted {
			if c.local > 0 || c.depth > 0 {
				return cx{}, errAt(x.t, "%s 只能写在最外层，不能放在 if、for 或函数里", x.fn)
			}
			return c.compileFill(x, sc)
		}
	case "array":
		return c.arrayCall(name, nil, x, sc)
	case "matrix":
		return c.matrixCall(name, nil, x, sc)
	case "map":
		return c.dictCall(name, nil, x, sc)
	}
	if c.from != nil && silent[x.fn] {
		return voidX(func(*Machine) {}), nil // done by the script itself, on its own bars
	}
	c.nameAt = x.t
	if ofRange[x.fn] {
		c.readsRange()
	}
	b, ok := builtinFuncs[x.fn]
	if !ok && c.mod.own {
		b, ok = innerFuncs[x.fn]
	}
	if !ok {
		if x.fn == "offset" && c.mod.version < 5 {
			b, ok = offsetFn, true
		}
	}
	if !ok {
		if x.fn == "max_bars_back" {
			return cx{k: kVoid}, nil
		}
		return cx{}, c.noFunc(x.t, x.fn)
	}
	args, err := c.builtinArgs(x, b.params, sc)
	if err == nil {
		err = complete(x.fn, x.t, b.params, args, required[x.fn])
	}
	if err != nil {
		return cx{}, err
	}
	for i, p := range b.params { // plotshape(style = shape.circle): the shape's number
		if enumParams[p] && ns != "ticker" {
			if err := noEnum(x.fn, p, args[i]); err != nil {
				return cx{}, err
			}
			args[i] = enumNum(args[i])
		} else if p == "direction" && args[i].k == kStr {
			return cx{}, errAt(args[i].tok, "%s 的参数 direction 要写 strategy.long 或 strategy.short", x.fn)
		}
	}
	if b.global && (c.local > 0 || c.depth > 0) {
		return cx{}, errAt(x.t, "%s 只能写在最外层，不能放在 if、for 或函数里", x.fn)
	}
	v, err := b.compile(c, args, x)
	if err != nil {
		return cx{}, err
	}
	if v.k == kFloat && v.ref == (ref{}) {
		v.num = callType(x.fn, args)
	}
	if b.pure {
		v.simple = true
		konst := true
		for _, a := range args {
			if a.k == kMissing {
				continue
			}
			v.simple = v.simple && a.simple
			konst = konst && a.konst
		}
		if konst && v.k == kFloat && v.f != nil && !v.held() {
			k := typed(konstX(v.f(nil)), v.num)
			if v.num == "bool" || v.num == "color" {
				k.lit = v.num
			}
			return k, nil
		}
		if konst && v.k == kStr {
			return strX(v.s(nil)), nil
		}
	}
	return v, nil
}

// typeCalled is the type of the script's own, or of a library's, that a
// function named fn is of: pivot for pivot.new, lib.pivot for
// lib.pivot.new.
func (c *compiler) typeCalled(fn string) *udt {
	i := strings.LastIndexByte(fn, '.')
	if i < 0 {
		return nil
	}
	if lib, rest := c.imported(fn[:i]); lib != nil {
		if u := lib.types[rest]; u != nil && u.exported {
			return u
		}
		return nil
	}
	return c.mod.types[fn[:i]]
}

// builtinArgs is args for a function of the language's own, the options of
// input.int and input.float in the place of their limits too.
func (c *compiler) builtinArgs(x *callX, params []string, sc *scope) ([]cx, error) {
	if x.fn != "input.int" && x.fn != "input.float" || len(x.args) < 3 || x.args[2].name != "" {
		return c.argsOf(x.fn, x, params, sc)
	}
	if _, ok := x.args[2].x.(*tupleX); !ok {
		return c.argsOf(x.fn, x, params, sc)
	}
	a, err := c.argsOf(x.fn, x, inputParams, sc)
	if err != nil {
		return nil, err
	}
	out := make([]cx, len(params))
	for i, p := range params {
		out[i] = objArgs{inputParams, a}.get(p)
	}
	return out, nil
}

// argsOf is args for fn, a function of the language's own: its parameters go
// by all their documented names, and a value that cannot be meant is told.
func (c *compiler) argsOf(fn string, x *callX, params []string, sc *scope) ([]cx, error) {
	for i, a := range x.args {
		if as := otherNames[a.name]; as != "" && !slices.Contains(params, a.name) && slices.Contains(params, as) {
			y := *x
			y.args = slices.Clone(x.args)
			y.args[i].name = as
			x = &y
		}
	}
	out, err := c.args(x, params, sc)
	if err != nil {
		return nil, err
	}
	for i, v := range out {
		out[i] = c.check(fn, params[min(i, len(params)-1)], v)
	}
	return out, nil
}

// args lines up a call's arguments with params, by place, then by name.
func (c *compiler) args(x *callX, params []string, sc *scope) ([]cx, error) {
	out := make([]cx, len(params))
	for i := range out {
		out[i] = cx{k: kMissing}
	}
	named := false
	transp, unset := cx{k: kMissing}, false
	for i, a := range x.args {
		at := i
		if a.name != "" {
			named = true
			at = -1
			for j, p := range params {
				if p == a.name {
					at = j
				}
			}
			if at < 0 && (a.name == "transp" || a.name == transpUnset) {
				v, err := c.expr(a.x, sc)
				if err != nil {
					return nil, err
				}
				transp, unset = v, a.name == transpUnset
				continue
			}
			if at < 0 {
				return nil, noParam(a.t, x.fn, a.name, params)
			}
		} else if named {
			return nil, errAt(a.t, "带名字的参数后面不能再跟不带名字的")
		}
		if at >= len(params) {
			if variadic(params) {
				params = append(params, params[len(params)-1])
				out = append(out, cx{k: kMissing})
			} else {
				return nil, tooMany(a.x.at(), x.fn, params)
			}
		}
		if _, ok := a.x.(*tupleX); ok && params[at] == "options" { // read as it is written, by the input
			out[at] = cx{k: kVoid, tok: a.x.at()}
			continue
		}
		if given(out[at]) {
			return nil, errAt(a.x.at(), "%s 的参数 %s 给了两次", x.fn, params[at])
		}
		h := c.hint
		if at > 0 {
			c.hint = ""
		}
		v, err := c.expr(a.x, sc)
		c.hint = h
		if err != nil {
			return nil, err
		}
		if v.tok = a.x.at(); nothing(v) {
			return nil, noValue(v.tok, x.fn, params[at])
		}
		out[at] = v
	}
	foldTransp(params, out, transp, unset)
	return out, nil
}

// nothing is whether v is no value: that of a function that gives none, or several.
func nothing(v cx) bool { return v.k == kTuple || v.k == kVoid }

func noValue(t token, fn, param string) error {
	return errAt(t, "%s 的参数 %s 要是数值或文字", fn, strings.Trim(param, "_?…"))
}

func variadic(params []string) bool {
	return len(params) > 0 && strings.HasSuffix(params[len(params)-1], "…")
}

// fitCall is how well the arguments raw fit the function f, more the
// better, and them lined up with its parameters; err is why they do not.
func (c *compiler) fitCall(f *funcS, x *callX, raw []argv) (score int, args []argv, err error) {
	defer c.enter(f.mod)()
	args = make([]argv, len(f.params))
	for i := range args {
		args[i].v = cx{k: kMissing}
	}
	for i, a := range raw {
		at := i
		if a.name != "" {
			named := func(n string) int { return slices.IndexFunc(f.params, func(p paramX) bool { return p.t.text == n }) }
			if at = named(a.name); at < 0 && f.mod == preludeFuncs() {
				at = named(otherNames[a.name])
			}
			if at < 0 {
				return 0, nil, noParam(a.v.tok, x.fn, a.name, f.names())
			}
		}
		if at >= len(args) {
			return 0, nil, tooMany(a.v.tok, x.fn, f.names())
		}
		if given(args[at].v) {
			return 0, nil, errAt(a.v.tok, "%s 的参数 %s 给了两次", x.fn, f.params[at].t.text)
		}
		args[at] = a
	}
	for i, p := range f.params {
		v := args[i].v
		if !given(v) {
			if p.def == nil {
				return 0, nil, errAt(x.t, "调用 %s 少了参数 %s", f.name, p.t.text)
			}
			continue
		}
		if p.typ == "" {
			score += fitCast
			continue
		}
		r, str, err := c.typeRef(p.typ, p.t)
		if err != nil {
			return 0, nil, err
		}
		fit := fitOf(r, str, v)
		if fit == fitNone && !(r.num == "int" && typeOf(v) == "float" || r.num == "bool" && v.num != "" && c.mod.version < 6) {
			return 0, nil, errAt(v.tok, "%s 的参数 %s 是 %s，给的是 %s", x.fn, p.t.text, refText(paramRef(r, str)), valueText(v))
		}
		score += 10 * fit
	}
	return score, args, nil
}

func paramRef(r ref, str bool) ref {
	if str {
		return ref{num: "string"}
	}
	return r
}

// callUser compiles a call of the one of fs, functions of one name, that
// the arguments fit best.
func (c *compiler) callUser(fs []*funcS, x *callX, sc *scope) (cx, error) {
	raw, err := c.rawArgs(x, sc)
	if err != nil {
		return cx{}, err
	}
	out, ok, err := c.pick(fs, x, raw)
	if err == nil && !ok {
		err = errAt(x.t, "调用 %s 的参数和它的定义对不上", x.fn)
	}
	return out, err
}

// callMethod compiles a call of the one of fs that takes recv and x's
// arguments best; ok is false when none does.
func (c *compiler) callMethod(fs []*funcS, recv cx, x *callX, sc *scope, builtin bool) (cx, bool, error) {
	takes := slices.ContainsFunc(fs, func(f *funcS) bool { return c.takes(f, recv, x) })
	if !takes {
		return cx{}, false, nil
	}
	raw, err := c.rawArgs(x, sc)
	if err != nil {
		return cx{}, false, err
	}
	recv.tok = x.t
	on := x.recv
	if i := strings.LastIndexByte(x.fn, '.'); on == nil && i > 0 {
		on = &nameRef{token{kind: tkIdent, text: x.fn[:i], start: x.t.start, end: x.t.start + i}}
	} else if on != nil && i > 0 {
		on = &fieldX{t: x.t, x: on, name: x.fn[:i]}
	}
	out, ok, err := c.pick(fs, x, append([]argv{{v: recv, x: on, sc: sc}}, raw...))
	if builtin && !ok {
		return cx{}, false, nil
	}
	return out, ok, err
}

func (c *compiler) pick(fs []*funcS, x *callX, raw []argv) (cx, bool, error) {
	var best *funcS
	var args []argv
	var why error
	most := -1
	for _, f := range fs {
		score, a, err := c.fitCall(f, x, raw)
		if err != nil {
			if why == nil {
				why = err
			}
		} else if score > most {
			best, args, most = f, a, score
		}
	}
	if best == nil {
		if len(fs) > 1 && why != errPoison {
			return cx{}, false, nil
		}
		return cx{}, false, why
	}
	if best.mod == preludeFuncs() {
		for i, p := range best.params {
			args[i].v = c.check(x.fn, p.t.text, args[i].v)
		}
	}
	out, err := c.inline(best, x, args)
	return out, err == nil, err
}

// maxInlined bounds the calls of a script's functions, each compiled where
// it is made.
const maxInlined = 20_000

// inline compiles a call of the function f where it is made: what it
// keeps, as a moving average in it, is this call's own.
func (c *compiler) inline(f *funcS, x *callX, args []argv) (cx, error) {
	if c.depth > 24 {
		return cx{}, errAt(x.t, "函数 %s 调用自己，Chartwick 不支持递归", f.name)
	}
	if c.inlined++; c.inlined > maxInlined {
		return cx{}, errAt(x.t, "脚本里的函数一层层调用得太多了")
	}
	if f.mod.prelude && !c.mod.prelude {
		c.preludeAt = x.t
	}
	defer c.enter(f.mod)()
	glob := c.glob(f.mod)
	inner := newScope(glob)
	var binds []bind
	var times []int // of the parameters whose past goes by the calls
	var err error
	for i, arg := range args {
		a, p := arg.v, f.params[i]
		if a.k == kMissing {
			if a, err = c.expr(p.def, glob); err != nil {
				return cx{}, err
			}
			a.tok = p.def.at()
			arg.x, arg.sc = p.def, glob
		}
		if !f.mod.prelude {
			inner.params = append(inner.params, paramS{t: p.t, typ: p.typ, x: arg.x, sc: arg.sc})
		}
		if p.typ != "" { // pivot p = na: p is a pivot
			if a, err = c.as(a, p.typ, p.t.text, cmpTok(a.tok, x.t)); err != nil {
				return cx{}, err
			}
		}
		// A constant given, as tf in levels('D'), is that constant in the body
		// but where the body assigns it again.
		var konst *cx
		if a.konst && !c.reassigned(p.t.text) {
			k := a
			konst = &k
		}
		switch a.k {
		case kStr:
			slot := c.newStr()
			inner.vars[p.t.text] = &variable{k: kStr, slot: slot, simple: a.simple, konst: konst, local: true}
			if konst == nil {
				binds = append(binds, bind{slot: slot, text: a.s})
				if c.counts(p.t.text) {
					times = append(times, c.count(inner.vars[p.t.text]))
				}
			}
		case kFloat:
			slot := c.newLocal(false)
			inner.vars[p.t.text] = &variable{k: kFloat, slot: slot, simple: a.simple, ref: a.ref, konst: konst, local: true,
				hasInputSrc: a.hasInputSrc && !c.reassigned(p.t.text), inputSrc: a.inputSrc}
			if konst == nil {
				if c.counts(p.t.text) {
					vr := inner.vars[p.t.text]
					times = append(times, c.count(vr))
					slot = vr.slot
				}
				binds = append(binds, bind{slot: slot, num: c.operand(a)})
			}
		case kPlot, kHline, kTileHead:
			inner.vars[p.t.text] = &variable{k: a.k, slot: a.id}
		default:
			return cx{}, errAt(cmpTok(a.tok, x.t), "这个参数要是数值或文字")
		}
		c.named(p.t, p.t.text, inner.vars[p.t.text])
	}
	c.depth++
	c.local++
	hint, loops := c.hint, c.loops
	c.hint, c.loops = "", 0
	before := len(c.errs)
	ss, v, err := c.blockValue(f.body, inner)
	c.hint, c.loops = hint, loops
	c.depth--
	c.local--
	if err != nil {
		return cx{}, err
	}
	if len(c.errs) > before {
		return cx{}, errPoison
	}
	c.gave(f, v)
	// What comes after the call is of the statement it is in.
	mine := !f.mod.prelude
	line := int32(-1) // of f(x) => an expression, which has no block to run
	bare := len(ss) == 1 && ss[0].f == nil && ss[0].give == nil
	if bare {
		line = ss[0].pos
	}
	setup := func(m *Machine) {
		at := m.at
		for i := range binds {
			if b := &binds[i]; b.text != nil {
				m.str[b.slot] = b.text(m)
			} else {
				m.regs[b.slot] = b.num.get(m)
			}
		}
		m.cameAll(times)
		if bare && m.prof == nil {
			if line >= 0 {
				m.at = line
			}
			m.step()
		} else {
			runBlock(m, ss)
		}
		if mine {
			m.at = at
		}
	}
	switch v.k {
	case kStr:
		text := v.s
		return cx{k: kStr, s: func(m *Machine) string { setup(m); return text(m) }}, nil
	case kTuple:
		tu := v.tu
		out := cx{k: kTuple, n: v.n, refs: v.refs, tu: func(m *Machine) []float64 { setup(m); return tu(m) }}
		if first := v.first; v.parts != nil {
			out.first, out.parts = func(m *Machine) { setup(m); first(m) }, v.parts
		}
		return out, nil
	case kFloat:
		value := v.f
		out := numX(func(m *Machine) float64 { setup(m); return value(m) })
		if reg := v.reg - 1; reg >= 0 {
			out.f = func(m *Machine) float64 { setup(m); return m.regs[reg] }
			out.do = setup
		}
		if test := v.test; test != nil {
			out.test, out.flag = func(m *Machine) bool { setup(m); return test(m) }, v.flag
		}
		out.ref = v.ref
		return out, nil
	}
	out := cx{k: kVoid, mixed: v.mixed, tok: x.t, f: func(m *Machine) float64 { setup(m); return nan }}
	out.do = setup
	return out, nil
}

// bind is a parameter's slot and what the call gives it.
type bind struct {
	slot int
	text func(m *Machine) string // nil for a number
	num  num
}

func cmpTok(a, b token) token {
	if a.end == 0 {
		return b
	}
	return a
}

func (c *compiler) warn(t token, format string, args ...any) {
	e := errAt(t, format, args...)
	if e.Start >= preludeBase {
		e.Start, e.End = c.preludeAt.start, c.preludeAt.end
	}
	for _, w := range c.s.Warnings {
		if w.Msg == e.Msg {
			return
		}
	}
	c.warned(e)
}

// ofRange are the values of a bar that its high or low goes into, and the
// functions that read them by themselves. Those written in Pine use these.
var ofRange = map[string]bool{
	"high": true, "low": true, "hl2": true, "hlc3": true, "ohlc4": true, "hlcc4": true,
	"ta.tr": true, "ta.atr": true, "ta.accdist": true, "ta.iii": true, "ta.wad": true, "ta.wvad": true, "ta.pivot_point_levels": true,
}

// OfRange is whether a source an input can name has the high or the low in it.
func OfRange(source string) bool { return ofRange[source] }

// readsRange notes that what is being compiled does.
func (c *compiler) readsRange() {
	if c.s.ReadsRange != nil {
		return
	}
	at := c.nameAt
	if at.start >= preludeBase {
		at = c.preludeAt
	}
	c.s.ReadsRange = errAt(at, "")
}

// maxWarnings is how many a script is told of; each is looked for among those
// that are there.
const maxWarnings = 100

func (c *compiler) warned(e *Error) {
	if len(c.s.Warnings) < maxWarnings {
		c.s.Warnings = append(c.s.Warnings, e)
	}
}

// parseColor reads #RRGGBB or #RRGGBBAA as a packed color.
func parseColor(s string) float64 {
	v, _ := strconv.ParseUint(s[1:], 16, 32)
	if len(s) == 7 {
		v = v<<8 | 0xff
	}
	return float64(uint32(v))
}
