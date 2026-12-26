import type { KeyBinding } from '@codemirror/view';
import { charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { Disposer } from '../../core/events';
import { t } from '../../core/i18n';
import { said } from '../../core/said';
import { debounce } from '../../core/scheduler';
import { catalog } from '../../indicators/catalog';
import { indicatorsOf, PREVIEW } from '../../indicators/manager';
import { sameId } from '../../indicators/other-names';
import { ApiError, compilePine, createScript, updateScript } from '../../net/api';
import type { CompileReport, Diagnostic, LogLine, ScriptError, UserScript } from '../../net/types';
import { workspace } from '../../layout/workspace';
import type { PanelInstance } from '../../panels/registry';
import { menuTarget, type MenuTargetFn } from '../../ui/contextmenu';
import { confirmDialog, promptDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { drafts, editorLook, recentScripts, type Draft } from './drafts';
import { PineDrawer } from './drawer';
import { PineText } from './editor';
import { pineHost, type PineEditor } from './host';
import { convertPine, versionOf } from './lang/convert';
import { formatPine } from './lang/format';
import { definitionOf } from './lang/scan';
import { openFileMenu, openMoreMenu } from './menus';
import './editor-messages';
import { libraries } from './libraries';
import './pine.css';
import { reference } from './reference';
import { ReferencePanel } from './reference-panel';
import { starter } from './starters';

/** Shortcuts of the editor as a whole. They work only inside it, so the registry does not know them. */
const KEYS: ReadonlyArray<[string, string, unknown?]> = [
  ['Mod-Enter', 'pine.run'],
  ['Mod-s', 'pine.save'],
  ['Mod-o', 'pine.openDialog'],
  ['Mod-k Mod-i', 'pine.new', { kind: 'indicator' }],
  ['Mod-k Mod-s', 'pine.new', { kind: 'strategy' }],
  ['F1', 'pine.palette'],
  ['Mod-Shift-p', 'pine.palette'],
  ['Ctrl-`', 'pine.console.toggle'],
  ['Mod-F12', 'pine.goToDefinition'],
  ['F12', 'pine.goToDefinition'],
  ['Shift-Alt-f', 'pine.format'],
  ['Shift-Alt-t', 'pine.detach.tab'],
  ['Shift-Alt-w', 'pine.detach.window'],
];

const CHECK_MS = 500;
const SLOW_CHECK_MS = 2000;

export function createPinePanel(host: HTMLElement): PanelInstance {
  const off = new Disposer();
  const first = starter('indicator');
  const draft: Draft = drafts.get() ?? { id: null, name: first.name, source: first.source, saved: first.source, readOnly: false, at: 0 };
  let doc = { id: draft.id, name: draft.name, saved: draft.saved, readOnly: draft.readOnly };
  let report: CompileReport | null = null;
  let runtime: ScriptError | null = null;
  let profiling = false;

  // --- What is on screen ---
  const nameText = h('span', { class: 'pine-name-text' });
  const dot = h('span', { class: 'pine-dirty', tip: t('pine.unsaved'), hidden: true });
  const name: HTMLButtonElement = h('button', { type: 'button', class: 'btn sm pine-name', 'aria-haspopup': 'true', on: { click: () => openFileMenu(name) } }, nameText, dot, icon('chevron-down'));
  const tool = (id: string, iconName: string, cls = ''): HTMLButtonElement =>
    h('button', { type: 'button', class: `icon-btn ${cls}`, tip: t(commands.get(id)?.title ?? id).replace('…', ''), data: { command: id }, on: { click: () => commands.run(id) } }, icon(iconName));
  const save = tool('pine.save', 'save');
  const run = h('button', { type: 'button', class: 'btn sm primary', data: { command: 'pine.run' }, on: { click: () => commands.run('pine.run') } });
  const more: HTMLButtonElement = h('button', { type: 'button', class: 'icon-btn', tip: t('pine.more'), 'aria-haspopup': 'true', data: { open: 'pine-more' }, on: { click: () => openMoreMenu(more) } }, icon('menu'));
  const bar = h('div', { class: 'pine-bar' }, name, tool('pine.openDialog', 'folder'), save, h('span', { class: 'spacer' }), run, tool('pine.console.toggle', 'list', 'not-phone'), tool('pine.reference', 'info', 'not-phone'), more);
  const locked = h('div', { class: 'pine-locked', hidden: true }, h('span', null, t('pine.readOnly')), h('button', { type: 'button', class: 'btn sm', data: { command: 'pine.duplicate' }, on: { click: () => commands.run('pine.duplicate') } }, t('pine.makeCopy')));
  const textHost = h('div', { class: 'pine-text' });
  const message = h('span', { class: 'pine-status-text', role: 'status' });
  /** Where the figures are: they would take the place of the text if they opened by themselves. */
  const result = h('button', { type: 'button', class: 'btn sm pine-result', hidden: true, data: { command: 'strategy.open' }, on: { click: () => openReport() } }, icon('strategy'), t('strategy.open'));
  const position = h('span', { class: 'pine-position' });
  const kind = h('span', { class: 'pine-kind' });
  const problems = h('button', { type: 'button', class: 'pine-problems', on: { click: () => editor.drawer(drawer.tab === 'problems' ? null : 'problems') } });
  const status = h('div', { class: 'pine-status' }, problems, message, result, h('span', { class: 'spacer' }), kind, position);
  const drawer = new PineDrawer({
    goTo: (line, col) => text.goTo(line, col),
    closed: () => text.view.focus(),
    startProfiler: () => commands.run('pine.profiler'),
  });
  const book = new ReferencePanel((s) => !doc.readOnly && (text.insert(s), text.view.focus()), () => book.close());
  host.classList.add('pine');
  host.append(bar, locked, h('div', { class: 'pine-body' }, textHost, book.el), drawer.el, status);

  const say = (words: string, look: '' | 'ok' | 'error' = ''): void => {
    message.textContent = words;
    result.hidden = true;
    status.classList.toggle('ok', look === 'ok');
    status.classList.toggle('error', look === 'error');
  };

  // --- State ---
  /** The unsaved script here is the one that charts show as a preview. */
  let previewed = false;
  const dirty = (): boolean => !doc.readOnly && text.text !== doc.saved;
  const store = debounce(() => drafts.set({ ...doc, source: text.text, at: text.view.state.selection.main.head }), 300);
  const onChart = (): string | undefined => {
    const m = indicatorsOf(charts.active());
    const own = doc.id ? m?.list().find((i) => sameId(i.id, doc.id ?? undefined))?.key : undefined;
    return own ?? (m?.source(PREVIEW) !== undefined && !doc.id ? PREVIEW : undefined);
  };
  const draw = (): void => {
    nameText.textContent = doc.name;
    dot.hidden = !dirty();
    save.disabled = doc.readOnly;
    locked.hidden = !doc.readOnly;
    run.textContent = t(onChart() ? 'pine.update' : 'pine.add');
    kind.textContent = report?.kind ? `${t(`pine.kind.${report.kind}`)} · v${report.version ?? versionOf(text.text)}` : '';
  };
  const showProblems = (): void => {
    const errors = [...(report?.errors ?? []), ...(runtime ? [asDiagnostic(runtime)] : [])];
    const warnings = report?.warnings ?? [];
    text.mark(errors, warnings);
    drawer.setProblems(errors, warnings);
    problems.classList.toggle('bad', errors.length > 0);
    problems.replaceChildren(icon('x'), String(errors.length), icon('warning'), String(warnings.length));
    problems.setAttribute('aria-label', t('pine.problems.count', { errors: errors.length, warnings: warnings.length }));
  };
  const showLogs = (): void => {
    const key = onChart();
    const logs: LogLine[] = (key && indicatorsOf(charts.active())?.raw(key)?.logs) || [];
    const err = runtime;
    drawer.setLogs(err?.t !== undefined ? [...logs, { t: err.t, level: 'error', msg: said(err.error, err.zh), line: err.line }] : logs);
  };

  const openReport = (): void => {
    const key = onChart();
    if (key) commands.run('strategy.open', { chart: charts.active(), ids: [key] });
  };

  // --- Checking while typing ---
  /** What the check of this text does not know: warnings of its last run, or notes of the conversion. Its answer can come after them. */
  let known: { source: string; warnings: CompileReport['warnings'] } | null = null;
  let asked: AbortController | null = null;
  let took = 0;
  const check = async (): Promise<void> => {
    asked?.abort();
    const mine = (asked = new AbortController());
    const source = text.text;
    if (!source.trim()) {
      report = null;
      return showProblems();
    }
    const start = performance.now();
    try {
      const r = await compilePine(source, mine.signal);
      took = performance.now() - start;
      if (mine.signal.aborted || text.text !== source) return;
      report = known?.source === source ? { ...r, warnings: known.warnings } : r;
      if (r.ok) text.know(r.names ?? []);
      showProblems();
      draw();
    } catch {
      // Offline or busy: the next change asks again, and running tells what is wrong.
    }
  };
  const checkNow = debounce(() => void check(), CHECK_MS);
  const checkLater = debounce(() => void check(), SLOW_CHECK_MS);
  /** What is under way is of a text that is no more. A script that takes long to check is not checked at every pause. */
  const checkSoon = (): void => {
    asked?.abort();
    checkNow.cancel();
    (took > CHECK_MS ? checkLater : checkNow)();
  };

  const text = new PineText(textHost, {
    keys: KEYS.map(([key, id, arg]): KeyBinding => ({ key, preventDefault: true, run: () => (commands.run(id, arg), true) })),
    onChange: () => {
      runtime = null;
      draw();
      store();
      checkSoon();
    },
    onCursor: (line, col, n) => (position.textContent = t('pine.position', { line, col }) + (n > 0 ? ` (${t('pine.selected', { n })})` : '')),
    onWord: (word, line) => {
      const own = definitionOf(text.text, word, line);
      if (own) text.goTo(own.line, own.col + 1);
      else editor.reference(word);
    },
  });

  const open = (next: typeof doc, source: string, at = 0): void => {
    doc = next;
    previewed = false;
    report = known = null;
    runtime = null;
    text.open(source, doc.readOnly, at);
    if (doc.id) recentScripts.add(doc.id);
    drawer.log.reset();
    drawer.setCosts(null);
    store();
    draw();
    showProblems();
    showLogs();
    void check();
  };

  const fail = (err: unknown): void => {
    const body = err instanceof ApiError ? err.scriptError : undefined;
    const words = (err as Error).message;
    if (!body) return say(words, 'error');
    if (body.kind === 'compile') report = { ok: false, errors: body.errors?.length ? body.errors : [asDiagnostic(body)], warnings: report?.warnings ?? [], inputs: [] };
    else runtime = body;
    showProblems();
    showLogs();
    const line = body.line && body.line > 0 ? body.line : null;
    const error = said(body.error, body.zh);
    say(line ? t('pine.err.line', { line, col: body.col ?? 1, error }) : error, 'error');
    if (line && !body.file) text.goTo(line, body.col ?? 1);
  };

  const saved = (s: UserScript, source: string): void => {
    const wasNew = doc.id === null;
    doc = { id: s.id, name: s.name, saved: source, readOnly: false };
    recentScripts.add(s.id);
    store();
    draw();
    catalog.invalidate();
    void libraries.load();
    for (const c of charts.all()) {
      const m = indicatorsOf(c);
      m?.scriptSaved(s.id, s.name, wasNew && (previewed || m.source(PREVIEW) === source));
    }
    previewed = false;
  };
  const askName = (title: string, value: string): Promise<string | null> => promptDialog({ title: t(title), label: t('pine.name'), value });

  const write = async (nameNow: string, id: string | null): Promise<boolean> => {
    const source = text.text;
    if (!source.trim()) {
      say(t('pine.err.empty'), 'error');
      return false;
    }
    save.disabled = true;
    try {
      const s = id ? await updateScript(id, nameNow, source) : await createScript(nameNow, source);
      saved(s, source);
      say(t(s.compileError ? 'pine.savedBad' : 'pine.saved', { name: s.name }), s.compileError ? 'error' : 'ok');
      return true;
    } catch (err) {
      fail(err);
      return false;
    } finally {
      save.disabled = doc.readOnly;
    }
  };

  const editor: PineEditor = {
    get script() {
      return { id: doc.id, name: doc.name, source: text.text, dirty: dirty(), readOnly: doc.readOnly };
    },
    load(s) {
      open({ id: s.own ? s.id : null, name: s.name, saved: s.source, readOnly: !s.own }, s.source);
      say(t(s.own ? 'pine.editing' : 'pine.reading', { name: s.name }));
      text.view.focus();
    },
    reset(source, title) {
      const s = source === undefined ? starter('indicator') : { source, name: title ?? t('pine.unnamed') };
      open({ id: null, name: s.name, saved: s.source, readOnly: false }, s.source);
      say('');
      text.view.focus();
    },
    async run() {
      const source = text.text;
      if (!source.trim()) return say(t('pine.err.empty'), 'error');
      const m = indicatorsOf(charts.active());
      if (!m) return;
      if (report?.ok && report.kind === 'library') return say(t('pine.err.library'), 'error');
      run.disabled = true;
      runtime = null;
      say(t('pine.running'));
      try {
        const r = await m.preview(source, doc.id, doc.name, profiling);
        if (!doc.id) previewed = true;
        drawer.log.reset();
        drawer.setCosts(profiling ? (r.profile ?? []) : null);
        text.showCosts(profiling ? (r.profile ?? []) : null);
        report = { ok: true, title: r.title || report?.title, kind: r.strategy ? 'strategy' : report?.kind, version: report?.version, errors: [], warnings: r.warnings ?? [], inputs: r.inputs };
        known = { source, warnings: report.warnings };
        showProblems();
        showLogs();
        draw();
        say(t('pine.ran', { title: r.title || doc.name, ms: Math.round(r.computeMs ?? 0) }), 'ok');
        result.hidden = !r.strategy;
      } catch (err) {
        fail(err);
      } finally {
        run.disabled = false;
      }
    },
    save: async () => {
      if (doc.readOnly) return false;
      return doc.id ? write(doc.name, doc.id) : editor.saveAs();
    },
    async saveAs() {
      const wanted = await askName(doc.id || doc.readOnly ? 'pine.saveAs' : 'pine.save', doc.id || doc.readOnly ? t('pine.copyName', { name: doc.name }) : report?.title || doc.name);
      if (!wanted) return false;
      if (doc.readOnly) text.setReadOnly(false);
      const ok = await write(wanted, null);
      if (!ok && doc.readOnly) text.setReadOnly(true);
      return ok;
    },
    async rename() {
      const wanted = await askName('pine.rename', doc.name);
      if (!wanted || wanted === doc.name) return;
      if (doc.id) {
        try {
          // Only the name: what is not saved yet stays so.
          const s = await updateScript(doc.id, wanted, doc.saved);
          saved(s, doc.saved);
        } catch (err) {
          return fail(err);
        }
      } else doc = { ...doc, name: wanted };
      store();
      draw();
    },
    duplicate() {
      open({ id: null, name: t('pine.copyName', { name: doc.name }), saved: '', readOnly: false }, text.text, text.view.state.selection.main.head);
      say(t('pine.asCopy', { name: doc.name }));
      text.view.focus();
    },
    discard() {
      text.replace(doc.saved);
      say(t('pine.editing', { name: doc.name }));
    },
    format() {
      if (doc.readOnly) return;
      const next = formatPine(text.text);
      const same = next === text.text;
      text.replace(next);
      say(t(same ? 'pine.formatted.same' : 'pine.formatted'), 'ok');
    },
    async convert() {
      const r = convertPine(text.text);
      if (r.from >= 6 || doc.readOnly) return say(t('pine.convert.none'));
      text.replace(r.text);
      await check();
      if (r.notes.length > 0) {
        report = { ...(report ?? { ok: false, errors: [], inputs: [] }), warnings: [...r.notes.map((n) => ({ message: t(n.key), line: n.line, col: 1, endLine: n.line, endCol: 200 })), ...(report?.warnings ?? [])] };
        known = { source: text.text, warnings: report.warnings };
        showProblems();
        drawer.show('problems');
      }
      say(t('pine.converted', { from: r.from, n: r.changed }), 'ok');
    },
    async history() {
      const { id } = doc;
      if (!id) return;
      (await import('./history')).openHistory({
        id,
        name: doc.name,
        text: text.text,
        restored: (s) => {
          text.replace(s.source);
          saved(s, s.source);
          say(t('pine.hist.done', { n: s.version ?? 0 }), 'ok');
          void check();
        },
        async copied(v) {
          if (dirty() && !(await confirmDialog({ title: t('pine.discard').replace('…', ''), message: t('pine.leave.ask', { name: doc.name }), confirm: t('pine.discard').replace('…', ''), danger: true }))) return false;
          const from = t('pine.hist.of', { name: doc.name, n: v.version });
          open({ id: null, name: from, saved: '', readOnly: false }, v.source ?? '');
          say(t('pine.asCopy', { name: from }));
          text.view.focus();
          return true;
        },
      });
    },
    async clipboard(what) {
      text.view.focus();
      if (what === 'paste') {
        if (doc.readOnly) return true;
        try {
          text.insert(await navigator.clipboard.readText());
          return true;
        } catch {
          return false;
        }
      }
      const { state } = text.view;
      const none = state.selection.main.empty;
      const line = state.doc.lineAt(state.selection.main.head);
      const picked = none ? `${line.text}\n` : text.selected();
      try {
        await navigator.clipboard.writeText(picked);
      } catch {
        if (!document.execCommand('copy')) return false;
      }
      if (what === 'cut' && !doc.readOnly) {
        if (none) text.view.dispatch({ changes: { from: line.from, to: Math.min(line.to + 1, state.doc.length) }, userEvent: 'delete.cut' });
        else text.view.dispatch(state.replaceSelection(''), { userEvent: 'delete.cut' });
      }
      return true;
    },
    selectAll: () => {
      text.selectAll();
      text.view.focus();
    },
    text: (what) => text.run(what),
    word: () => text.word(),
    term: () => {
      const all = text.chain();
      if (all && reference.get(all)) return all;
      const w = text.word();
      return w && reference.find(w) ? w : null;
    },
    canGoToDefinition: () => {
      const w = text.word();
      return w !== null && definitionOf(text.text, w, text.cursor.line) !== undefined;
    },
    goToDefinition() {
      const w = text.word();
      const d = w ? definitionOf(text.text, w, text.cursor.line) : undefined;
      if (d) text.goTo(d.line, d.col + 1);
    },
    get line() {
      return text.cursor.line;
    },
    goTo: (line, col) => text.goTo(line, col),
    reference(word) {
      if (word === undefined && !book.el.hidden) return book.close();
      book.open(word ?? null);
    },
    drawer: (tab) => drawer.show(tab),
    log: drawer.log,
    logText: drawer.log.text,
    get openTab() {
      return drawer.tab;
    },
    get look() {
      return editorLook.get();
    },
    setLook(patch) {
      const next = { ...editorLook.get(), ...patch };
      editorLook.set(next);
      text.setLook(next);
    },
    get profiling() {
      return profiling;
    },
    set profiling(on: boolean) {
      profiling = on;
      if (!on) {
        text.showCosts(null);
        drawer.setCosts(null);
      }
    },
  };

  // --- Around it ---
  // The chart's shortcuts are not for keys pressed in here.
  host.addEventListener('keydown', (ev) => ev.stopPropagation());
  const textMenu: MenuTargetFn = (p) => {
    if (p.el.closest('.cm-panel, .cm-tooltip')) return 'none';
    if (p.origin !== 'keyboard') text.pointTo(p.x, p.y);
    return { target: 'pine.editor', data: 'text', title: doc.name };
  };
  menuTarget(text.view.contentDOM, textMenu);
  menuTarget(textHost, textMenu);
  for (const el of [bar, status]) menuTarget(el, () => ({ target: 'pine.editor', title: doc.name }));

  let watched: (() => void) | null = null;
  const watch = (): void => {
    watched?.();
    const m = indicatorsOf(charts.active());
    const both = m ? [m.events.on('changed', () => (draw(), showLogs())), m.events.on('updated', showLogs)] : [];
    watched = () => both.forEach((f) => f());
    draw();
    showLogs();
  };
  off.add(workspace.events.on('active', watch), () => watched?.(), () => (checkNow.cancel(), checkLater.cancel(), asked?.abort()), () => store.flush());
  off.listen(window, 'pagehide', () => store.flush());

  void catalog.load().catch(() => undefined);
  void reference.load().catch(() => undefined);
  void libraries.load();
  text.setLook(editorLook.get());
  open(doc, draft.source, draft.at);
  if (drafts.get() && dirty()) say(t('pine.restored'));
  watch();
  pineHost.set(editor);
  return {
    destroy: () => {
      pineHost.drop(editor);
      off.dispose();
      text.destroy();
    },
  };
}

const asDiagnostic = (e: ScriptError): Diagnostic => ({ message: e.error, zh: e.zh, line: e.line ?? 0, col: e.col ?? 1, endLine: e.endLine ?? e.line ?? 0, endCol: e.endCol ?? e.col ?? 1, file: e.file });
