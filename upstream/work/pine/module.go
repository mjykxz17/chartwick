package pine

import (
	"cmp"
	_ "embed"
	"errors"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	"candle/lang"
)

var (
	//go:embed libs/ta.pine
	ownTA string
	//go:embed libs/footprint.pine
	ownFootprint string
)

// ownLibraries are libraries that public scripts import and OpenBar has
// functions of its own for, by user and name.
var ownLibraries = map[string]string{"TradingView/ta": ownTA, "OpenBar/footprint": ownFootprint}

// ourWay are the functions of our library ta whose public descriptions leave
// details open: the original's numbers can be others.
var ourWay = map[string]bool{"vStop": true, "vStop2": true, "stc": true, "szo": true, "rwi": true, "frama": true, "ft": true, "t3Alt": true}

const footprintLib = " footprint" // no name of a script's

// footprints gives a script that asks for them the types footprint and
// volume_row, and their methods: a library of our own under both names.
func (c *compiler) footprints(mod *module, body []stmt) {
	if mod.version < 6 || !strings.Contains(mod.src, "request.footprint") {
		return
	}
	lib, err := c.library(&importS{path: "OpenBar/footprint/1"})
	if err != nil {
		c.report(err)
		return
	}
	mod.imports[footprintLib] = lib
	for _, name := range []string{"footprint", "volume_row"} { // footprint.delta(fp) for fp.delta()
		own := mod.imports[name] != nil || mod.types[name] != nil
		for _, st := range body {
			own = own || slices.Contains(declares(st), name)
		}
		if !own {
			mod.imports[name] = lib
		}
	}
}

// Resolver gives the source of the library user/name in the version asked
// for, as import user/name/1 names it.
type Resolver func(user, name string, version int) (string, error)

// Options are what CompileWith takes beside the source.
type Options struct {
	// Resolve finds the libraries a script imports. Without it an import is
	// an error.
	Resolve Resolver
	// Stop is asked now and then whether to give up, with ErrStopped.
	Stop func() bool
	// Names is whether to fill Script.Names.
	Names bool
}

// ErrStopped is of a compilation that Options.Stop ended.
var ErrStopped = errors.New("compilation stopped")

// module is a source being compiled: the script, a library it imports, or
// the functions written in Pine. Each has names of its own.
type module struct {
	path      string // "user/name/1", "" for the script
	src       string
	base      int // added to the positions in src
	version   int
	own       bool                // a library of ours, not one saved by the user
	mixed     bool                // no version is given, and there are names of today: old ones are taken beside them
	funcs     map[string][]*funcS // by name, of each kind of parameters they take
	methods   map[string][]*funcS
	types     map[string]*udt
	enums     map[string]*enumType
	imports   map[string]*module // by alias
	global    *scope
	decls     map[string]*declS // a library's globals, compiled when something uses them
	assigned  map[string]bool   // the names it assigns with := and the like
	pasts     map[string]bool   // see indexed
	bad       bool              // it could not be read
	prelude   bool
	isLibrary bool
	by        *module // the first that imports it, and where
	im        token
}

// preludeBase is where the positions of the functions written in Pine
// start: none of theirs is shown.
const preludeBase = 1 << 30

// These bound what a script can pull in: libraries, found or not, how deep
// they import one another, and the bytes of all sources together.
const (
	maxLibraries   = 50
	maxImportDepth = 10
	maxSource      = 1 << 20
)

// modernRE finds what only scripts of version 5 and later have. Without a
// version, and without that, one is of version 1.
var (
	quotedRE = regexp.MustCompile(`"(\\.|[^"\\\n])*"|'(\\.|[^'\\\n])*'|//.*`)
	modernRE = regexp.MustCompile(`(?m)^(indicator|library)\(|\b(ta|math|request|input)\.\w+\(`)
)

func newModule(path, src string, base int) *module {
	mod := &module{path: path, src: src, base: base, funcs: map[string][]*funcS{}, methods: map[string][]*funcS{},
		types: map[string]*udt{}, enums: map[string]*enumType{}, imports: map[string]*module{},
		global: &scope{vars: map[string]*variable{}}}
	mod.global.mod = mod
	if v := versionRE.FindStringSubmatch(src); v != nil {
		mod.version, _ = strconv.Atoi(v[1])
	} else {
		mod.mixed = modernRE.MatchString(quotedRE.ReplaceAllString(src, ""))
	}
	return mod
}

// lazy is whether and and or skip their right side when the left decides,
// as in version 6.
func (mod *module) lazy() bool { return mod.version >= 6 }

// enter makes mod the module being compiled, until what it gives is called.
func (c *compiler) enter(mod *module) func() {
	was := c.mod
	c.mod = mod
	return func() { c.mod = was }
}

// id is the name a type of mod goes by in refs.
func (mod *module) id(name string) string {
	if mod.path == "" {
		return name
	}
	return mod.path + "#" + name
}

// declareAll notes the functions, types and enums of body, which can be
// used before they are defined, and reads the libraries it imports.
func (c *compiler) declareAll(mod *module, body []stmt) {
	defer c.enter(mod)()
	defer c.footprints(mod, body)
	for _, st := range body {
		switch st := st.(type) {
		case *importS:
			lib, err := c.library(st)
			if err != nil {
				c.report(err)
				lib = &module{path: st.path, bad: true}
			}
			if mod.imports[st.alias] != nil {
				c.report(errAt(st.t, "别名 %s 用了两次，import 后面加 as 换一个", st.alias))
			}
			mod.imports[st.alias] = lib
		case *funcS:
			st.mod = mod
			if st.method {
				mod.methods[st.name] = append(mod.methods[st.name], st)
			} else {
				mod.funcs[st.name] = append(mod.funcs[st.name], st)
			}
		case *typeS:
			if mod.types[st.name] != nil || mod.enums[st.name] != nil {
				c.report(errAt(st.t, "类型 %s 已经定义过了", st.name))
				continue
			}
			u := &udt{name: st.name, id: mod.id(st.name), exported: st.exp}
			mod.types[st.name], c.types[u.id] = u, u
		case *enumS:
			if mod.types[st.name] != nil || mod.enums[st.name] != nil {
				c.report(errAt(st.t, "类型 %s 已经定义过了", st.name))
				continue
			}
			e := &enumType{id: enumTag + mod.id(st.name), name: st.name, fields: st.fields, exported: st.exp}
			for i, f := range st.fields {
				if e.member(f.t.text) != i {
					c.report(errAt(f.t, "字段 %s 重复了", f.t.text))
				}
			}
			mod.enums[st.name], c.enums[e.id] = e, e
		case *badS:
			c.poison(st, mod.global)
			for _, n := range st.names {
				if st.t.text == "type" || st.t.text == "enum" {
					mod.types[n] = &udt{name: n, bad: true}
				}
				if st.t.text == "import" {
					mod.imports[n] = &module{bad: true}
				}
			}
		}
	}
	for _, st := range body {
		if ts, ok := st.(*typeS); ok {
			if err := c.declareType(ts); err != nil {
				c.report(err)
				mod.types[ts.name].bad = true
			}
		}
	}
}

// library reads the library im names, once.
func (c *compiler) library(im *importS) (*module, error) {
	if lib, ok := c.libs[im.path]; ok {
		if lib == nil {
			return nil, errAt(im.t, "%s 又引用了它自己", im.path)
		}
		return lib, nil
	}
	parts := strings.Split(im.path, "/")
	own, isOwn := ownLibraries[parts[0]+"/"+parts[1]]
	if c.resolve == nil && !isOwn {
		return nil, errAt(im.t, "找不到库 %s：import 只能引用保存在这里的脚本", im.path)
	}
	if c.asked++; c.asked > maxLibraries {
		return nil, errAt(im.t, "引用的库太多，最多 %d 个", maxLibraries)
	}
	nested := 0
	for by := c.mod; by != nil; by = by.by {
		nested++
	}
	if nested > maxImportDepth {
		return nil, errAt(im.t, "库引用库，最多 %d 层", maxImportDepth)
	}
	if c.stop != nil && c.stop() {
		return nil, errAt(im.t, "找不到库 %s：%v", im.path, ErrStopped)
	}
	c.libs[im.path] = nil // being read
	version, _ := strconv.Atoi(parts[2])
	src, ours, err := own, isOwn, error(nil)
	if c.resolve != nil { // one saved here comes first
		if saved, no := c.resolve(parts[0], parts[1], version); no == nil {
			src, ours = saved, false
		} else if !isOwn {
			err = no
		}
	}
	if err != nil {
		delete(c.libs, im.path)
		return nil, errAt(im.t, "找不到库 %s：%v", im.path, err)
	}
	if c.next+len(src)+1 > maxSource {
		delete(c.libs, im.path)
		return nil, errAt(im.t, "引用的库太长")
	}
	c.next += len(src) + 1
	lib := newModule(im.path, src, c.next-len(src)-1)
	lib.by, lib.im, lib.own = c.mod, im.t, ours
	c.files = append(c.files, lib)
	lib.decls = map[string]*declS{}
	body, errs := parse(src, lib.base)
	for _, e := range errs {
		c.report(e)
	}
	c.declareAll(lib, body)
	for _, st := range body {
		switch st := st.(type) {
		case *declS:
			lib.decls[st.name] = st
		case *exprS:
			if call, ok := st.x.(*callX); ok && call.fn == "library" {
				lib.isLibrary = true
			}
		}
	}
	if !lib.isLibrary && len(errs) == 0 {
		c.report(errAt(im.t, "%s 不是库：里面没有 library(\"名字\")", im.path))
	}
	restore := c.atTop()
	defer restore()
	defer c.enter(lib)()
	for _, st := range body {
		if ts, ok := st.(*typeS); ok {
			if err := c.defineType(ts, lib.global); err != nil {
				c.report(err)
			}
		}
	}
	c.libs[im.path] = lib
	return lib, nil
}

// atTop puts the compiler at the top level of a script, as it is not while
// it is in a function's body, until what it gives is called.
func (c *compiler) atTop() func() {
	depth, local, loops, forks, hint := c.depth, c.local, c.loops, c.forks, c.hint
	c.depth, c.local, c.loops, c.forks, c.hint = 0, 0, 0, 0, ""
	return func() { c.depth, c.local, c.loops, c.forks, c.hint = depth, local, loops, forks, hint }
}

// libGlobal compiles the global name of the library being compiled, when it
// has one not compiled yet: each bar starts with it.
func (c *compiler) libGlobal(name string) {
	st := c.mod.decls[name]
	if st == nil || c.libDone[st] {
		return
	}
	if c.libDone == nil {
		c.libDone = map[*declS]bool{}
	}
	c.libDone[st] = true
	defer c.atTop()()
	defer func(was *[]instr) { c.ahead = was }(c.ahead)
	c.ahead = nil // it runs before all statements
	f, err := c.decl(st, c.glob(c.mod))
	if err != nil {
		c.report(err)
		c.poison(st, c.glob(c.mod))
		return
	}
	f.pos = int32(st.t.start)
	c.pre = append(c.pre, f)
}

// find is the variable name in sc, or of the library being compiled.
func (c *compiler) find(sc *scope, name string) *variable {
	v := sc.find(name)
	if v == nil && c.mod.decls[name] != nil {
		c.libGlobal(name)
		v = c.glob(c.mod).find(name)
	}
	return v
}

// imported is what path, as lib.name, names of a library: the library, and
// the name in it.
func (c *compiler) imported(path string) (*module, string) {
	alias, rest, ok := strings.Cut(path, ".")
	if !ok {
		return nil, ""
	}
	return c.mod.imports[alias], rest
}

// userFuncs are the functions, and the methods called as functions, that
// name calls.
func (c *compiler) userFuncs(name string) []*funcS {
	if lib, rest := c.imported(name); lib != nil {
		if fs := exported(append(slices.Clone(lib.funcs[rest]), lib.methods[rest]...)); len(fs) > 0 {
			return fs
		}
		return preludeFuncs().funcs[name] // an alias named as a namespace, ta, has that too
	}
	if fs := append(slices.Clone(c.mod.funcs[name]), c.mod.methods[name]...); len(fs) > 0 {
		return fs
	}
	return preludeFuncs().funcs[name]
}

// userMethods are the methods of that name the module being compiled sees.
func (c *compiler) userMethods(name string) []*funcS {
	fs := c.mod.methods[name]
	if len(c.mod.imports) == 0 {
		return fs
	}
	fs = slices.Clone(fs)
	seen := map[*module]bool{}
	aliases := make([]string, 0, len(c.mod.imports))
	for a := range c.mod.imports {
		aliases = append(aliases, a)
	}
	sort.Strings(aliases)
	for _, a := range aliases {
		if lib := c.mod.imports[a]; !seen[lib] {
			seen[lib] = true
			fs = append(fs, exported(slices.Clone(lib.methods[name]))...)
		}
	}
	return fs
}

func exported(fs []*funcS) []*funcS {
	return slices.DeleteFunc(fs, func(f *funcS) bool { return !f.exp })
}

// moduleName compiles name when it is what the module being compiled, or a
// library it imports, defines beside variables: an enum's member, or a
// library's constant.
func (c *compiler) moduleName(t token) (v cx, ok bool, err error) {
	mod, name := c.mod, t.text
	if lib, rest := c.imported(name); lib != nil && (builtinVars[name] == nil || lib.decls[rest] != nil) {
		if lib.bad {
			return cx{}, true, errPoison
		}
		mod, name = lib, rest
		if st := lib.decls[name]; st != nil && !st.exp {
			return cx{}, true, errAt(t, "%s 没有导出 %s", lib.path, name)
		}
		leave := c.enter(lib)
		vr := c.find(c.glob(lib), name)
		if vr != nil {
			v, err := c.name(token{kind: tkIdent, text: name, start: t.start, end: t.end}, c.glob(lib))
			leave()
			return v, true, err
		}
		leave()
	}
	if head, member, dotted := strings.Cut(name, "."); dotted {
		if u := mod.types[head]; u != nil && u.bad {
			return cx{}, true, errPoison
		}
		if e := mod.enums[head]; e != nil {
			i := e.member(member)
			if i < 0 {
				return cx{}, true, errAt(t, "%s 没有成员 %s", head, member)
			}
			if mod != c.mod && !e.exported {
				return cx{}, true, errAt(t, "%s 没有导出 %s", mod.path, head)
			}
			return e.value(i), true, nil
		}
	}
	if mod != c.mod {
		return cx{}, true, errAt(t, "%s 里没有 %s", mod.path, name)
	}
	return cx{}, false, nil
}

// errPoison is given for what depends on a statement whose error is
// already noted: it is not noted itself.
var errPoison = &Error{Msg: "poison"}

// report notes an error, but once at each place.
func (c *compiler) report(err error) {
	e := asError(err)
	if e == errPoison || len(c.errs) > maxErrors {
		return
	}
	if e.Start >= preludeBase { // in a function written in Pine: the call's
		cp := *e
		cp.Start, cp.End = c.preludeAt.start, c.preludeAt.end
		e = &cp
	}
	for _, o := range c.errs {
		if o.Start == e.Start && o.Msg == e.Msg {
			return
		}
	}
	c.errs = append(c.errs, e)
}

// poison declares the names a statement that did not compile would have.
func (c *compiler) poison(st stmt, sc *scope) {
	mark := func(names ...string) {
		for _, n := range names {
			if _, ok := sc.vars[n]; !ok {
				sc.vars[n] = &variable{bad: true}
			}
		}
	}
	switch st := st.(type) {
	case *declS:
		mark(st.name)
	case *tupleDeclS:
		for _, n := range st.names {
			mark(n.text)
		}
	case *badS:
		mark(st.names...)
	}
}

// failed is the errors noted as one, the first by place, the others in it;
// nil without any.
func (c *compiler) failed() error {
	if len(c.errs) == 0 {
		return nil
	}
	errs := slices.Clone(c.errs)
	for _, lib := range c.files[1:] { // those of a library are its import's too
		i := slices.IndexFunc(errs, func(e *Error) bool { return e.Start >= lib.base && e.Start <= lib.base+len(lib.src) })
		if i < 0 {
			continue
		}
		line, _ := lineCol(lib.src, errs[i].Start-lib.base)
		at := lib
		for at.by.path != "" {
			at = at.by
		}
		errs = append(errs, errAt(at.im, "库 %s 第 %d 行：%s", lib.path, line, lang.Words{Shown: errs[i].Msg, Zh: errs[i].Zh}))
	}
	slices.SortStableFunc(errs, func(a, b *Error) int { return cmp.Compare(a.Start, b.Start) })
	if len(errs) > maxErrors {
		errs = errs[:maxErrors]
	}
	for _, e := range errs {
		place(c.files, e)
	}
	errs[0].Others = errs[1:]
	return errs[0]
}

// place puts e in the source it is in, at a line and a column.
func place(files []*module, e *Error) {
	for i := len(files) - 1; i >= 0; i-- {
		if f := files[i]; e.Start >= f.base {
			e.File = f.path
			e.Start, e.End = min(e.Start-f.base, len(f.src)), min(e.End-f.base, len(f.src))
			e.Line, e.Col = lineCol(f.src, e.Start)
			e.EndLine, e.EndCol = lineCol(f.src, max(e.End, e.Start))
			return
		}
	}
}

// lineCol is the line and the column of the byte at in src, from 1.
func lineCol(src string, at int) (line, col int) {
	at = min(max(at, 0), len(src))
	start := strings.LastIndexByte(src[:at], '\n') + 1
	return strings.Count(src[:start], "\n") + 1, utf8.RuneCountInString(src[start:at]) + 1
}

// Errors are all the problems err, of Compile, tells of.
func Errors(err error) []*Error {
	var e *Error
	if !errors.As(err, &e) {
		return nil
	}
	return append([]*Error{e}, e.Others...)
}
