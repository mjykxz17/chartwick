import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// Specs expect hours of this zone, so the browser, the server and the specs themselves run in it wherever the machine is.
process.env.TZ = 'Asia/Singapore';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const PASSWORD = 'fixture-password-1';
export const DESKTOP = { width: 1440, height: 900 };
export const TABLET = { width: 820, height: 1180 };
export const PHONE = { width: 390, height: 844 };

/** The installed Chromium; nothing is downloaded. CHARTWICK_CHROMIUM names another one. */
function browserPath() {
  if (process.env.CHARTWICK_CHROMIUM) return process.env.CHARTWICK_CHROMIUM;
  const dir = join(homedir(), '.cache/ms-playwright');
  const found = (existsSync(dir) ? readdirSync(dir) : [])
    .filter((d) => d.startsWith('chromium_headless_shell-'))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
    .flatMap((d) => [join(dir, d, 'chrome-headless-shell-linux64/chrome-headless-shell'), join(dir, d, 'chrome-linux/headless_shell')])
    .find(existsSync);
  if (!found) throw new Error(`no headless Chromium in ${dir}; set CHARTWICK_CHROMIUM`);
  return found;
}

export const launch = () => chromium.launch({ executablePath: browserPath(), args: ['--force-color-profile=srgb'] });

/** Starts the offline server on a free port with an empty data directory. */
export async function startServer(args = [], env = {}) {
  const bin = join(ROOT, 'bin/chartwick-fixture');
  if (!existsSync(bin)) throw new Error('bin/chartwick-fixture is missing: run "make fixture"');
  const data = mkdtempSync(join(tmpdir(), 'chartwick-e2e-'));
  const child = spawn(bin, ['-tied', '-data', data, '-listen', '127.0.0.1:0', '-web', process.env.CHARTWICK_DIST ?? join(ROOT, 'web/dist'), ...args], { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  // A run that ends in the middle of a spec leaves nothing behind either.
  const clear = () => {
    child.kill('SIGKILL');
    rmSync(data, { recursive: true, force: true });
  };
  process.once('exit', clear);
  let log = '';
  const url = await new Promise((ok, fail) => {
    const timer = setTimeout(() => fail(new Error(`the server did not start:\n${log}`)), 30_000);
    const read = (chunk) => {
      log += chunk;
      const m = /LISTENING (\S+)/.exec(log);
      if (!m) return;
      clearTimeout(timer);
      ok(m[1]);
    };
    child.stdout.on('data', read);
    child.stderr.on('data', (c) => (log += c));
    child.on('exit', (code) => fail(new Error(`the server ended with ${code}:\n${log}`)));
  });
  return {
    url,
    data,
    pid: child.pid,
    code: () => (existsSync(join(data, 'setup-code')) ? readFileSync(join(data, 'setup-code'), 'utf8').trim() : ''),
    log: () => log,
    async stop() {
      const gone = new Promise((r) => child.once('exit', r));
      child.kill('SIGTERM');
      await Promise.race([gone, new Promise((r) => setTimeout(r, 4000))]);
      clear();
      process.off('exit', clear);
    },
  };
}

/** Sets the password through the API (or signs in when there is one) and gives a cookie jar that is signed in. */
export async function signIn(server) {
  const post = (path, body) =>
    fetch(server.url + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: server.url }, body: JSON.stringify(body) });
  // The server deletes the code once a password is set.
  const enter = () => {
    const code = server.code();
    return code ? post('/api/setup', { code, password: PASSWORD }) : post('/api/login', { password: PASSWORD });
  };
  // A connection kept from minutes ago may be closed by the server at this very moment.
  const r = await enter().catch(enter);
  if (!r.ok) throw new Error(`sign-in failed: ${r.status} ${await r.text()}`);
  return r.headers.getSetCookie().map((c) => {
    const [name, ...value] = c.split(';')[0].split('=');
    return { name, value: value.join('='), url: server.url };
  });
}

/**
 * An element that is drawn anew between being found and being measured has no box: then the new one is measured.
 * What stays invisible still gives null.
 */
function steadyBoxes(page) {
  const locator = Object.getPrototypeOf(page.locator('body'));
  if (locator.steady) return;
  const once = locator.boundingBox;
  locator.steady = true;
  locator.boundingBox = async function boundingBox(...args) {
    for (const end = Date.now() + 2000; ; await new Promise((r) => setTimeout(r, 20))) {
      const box = await once.apply(this, args);
      if (box || Date.now() > end) return box;
    }
  };
}

/** A page of its own; every console error and exception is collected and fails the spec at the end. */
export async function openPage(t, { viewport = DESKTOP, touch = false, theme, lang = 'en-US', signedIn = true } = {}) {
  // What a service worker fetches, `page.route` does not see; install.mjs is the spec about it.
  const context = await t.browser.newContext({ serviceWorkers: 'block', viewport, hasTouch: touch, isMobile: touch, locale: lang, deviceScaleFactor: 1, permissions: ['clipboard-read', 'clipboard-write'] });
  if (signedIn) await context.addCookies(await signIn(t.server));
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  let changed = false;
  const open = (page.inFlight = new Map());
  page.on('request', (r) => open.set(r, Date.now()));
  for (const end of ['requestfinished', 'requestfailed']) page.on(end, (r) => open.delete(r));
  page.on('response', async (r) => {
    if (r.status() === 400 && r.request().method() !== 'GET') console.log(`    refused: ${r.request().method()} ${new URL(r.url()).pathname} ${await r.text().catch(() => '')}`);
  });
  page.on('requestfailed', (r) => {
    const why = r.failure()?.errorText;
    if (why === 'net::ERR_NETWORK_CHANGED') changed = true;
    if (why !== 'net::ERR_ABORTED') console.log(`    lost: ${r.method()} ${new URL(r.url()).pathname} ${why}`);
  });
  page.on('console', (m) => {
    // The machine changed its network interface: nothing a page can cause.
    if (m.text().includes('net::ERR_NETWORK_CHANGED')) return;
    // A refused request is reported by the browser itself; specs that provoke one say so.
    if (m.type() === 'error' && !t.expected.some((re) => re.test(m.text()))) t.problems.push(`console: ${m.text()} ${m.location().url}`);
  });
  page.on('pageerror', (e) => t.problems.push(`exception: ${e.stack ?? e}`));
  const wait = page.waitForFunction.bind(page);
  page.waitForFunction = (fn, ...more) => {
    if (fn.constructor.name === 'AsyncFunction') throw new Error('use until() for an async function');
    return wait(fn, ...more);
  };
  steadyBoxes(page);
  // The machine changing its network in the middle of a load leaves a page without styles or scripts.
  for (let left = 2; ; left--) {
    changed = false;
    try {
      await page.goto(t.server.url);
      if (signedIn) await ready(page);
      if (!changed) break;
    } catch (e) {
      if (!changed || left === 0) throw e;
    }
    if (left === 0) break;
    console.log('    the network changed while the page was loading: once more');
  }
  if (theme === 'light') {
    // The command turns it over; an earlier page may have left it light.
    if (!(await page.$(':root[data-theme="light"]'))) await page.evaluate(() => window.__chartwick.commands.run('app.theme'));
    await page.waitForSelector(':root[data-theme="light"]');
  }
  t.pages.push(context);
  return page;
}

/**
 * Waits until an async function in the page gives something true. `waitForFunction` does not:
 * it takes the promise itself for true and waits for nothing, so `openPage` refuses that.
 */
export async function until(page, fn, arg, { timeout = 10_000 } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await page.evaluate(fn, arg);
    if (v) return v;
    if (Date.now() > end) throw new Error(`still not so after ${timeout} ms: ${String(fn).slice(0, 200)}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** The active chart has its bars. */
export async function ready(page) {
  // On a phone the first cell may be one that is not shown.
  await page.locator('.shell .chart-root canvas >> visible=true').first().waitFor();
  await page.waitForFunction(() => {
    const c = window.__chartwick?.chart();
    return c && c.data.length > 0 && !document.querySelector('.cell-notice.loading:not([hidden])');
  });
}

export class Test {
  problems = [];
  stacks = 0;
  pages = [];
  /** Console errors a spec provokes on purpose */
  expected = [];
  shots = 0;

  constructor(name, server, browser) {
    this.name = name;
    this.server = server;
    this.browser = browser;
    this.out = join(ROOT, 'web/e2e/out', name);
    rmSync(this.out, { recursive: true, force: true });
    mkdirSync(this.out, { recursive: true });
  }

  open = (opts) => openPage(this, opts);

  async shot(page, name, clip) {
    const file = join(this.out, `${String(++this.shots).padStart(2, '0')}-${name}.png`);
    await page.screenshot({ path: file, clip });
    return file;
  }

  save(name, text) {
    writeFileSync(join(this.out, name), text);
  }

  ok(value, message) {
    if (!value) throw new Error(message);
  }

  equal(got, want, message) {
    const [a, b] = [JSON.stringify(got), JSON.stringify(want)];
    if (a !== b) throw new Error(`${message}: got ${a}, want ${b}`);
  }

  /** CHARTWICK_STEP=words runs only the steps with these words, for work on one of them; CHARTWICK_ON=1 goes on after a step that failed. */
  async step(name, fn) {
    if (process.env.CHARTWICK_STEP && !name.includes(process.env.CHARTWICK_STEP)) return;
    const start = Date.now();
    try {
      await fn();
    } catch (err) {
      if (!process.env.CHARTWICK_ON) throw err;
      this.problems.push(`step "${name}": ${err.message ?? err}`);
      console.log(`  ✗ ${name}: ${err.message ?? err}`);
      for (const c of this.pages) for (const p of c.pages()) {
        const late = [...(p.inFlight ?? [])].filter(([, at]) => Date.now() - at > 2000).map(([r, at]) => `${new URL(r.url()).pathname} ${Date.now() - at} ms`);
        if (late.length > 0) {
          console.log(`    not answered yet: ${late.slice(0, 12).join(', ')}`);
          const from = this.server.log().length;
          process.kill(this.server.pid, 'SIGUSR1');
          await new Promise((r) => setTimeout(r, 500));
          writeFileSync(`${this.out}/server-stacks-${++this.stacks}.txt`, `${late.join('\n')}\n${this.server.log().slice(from)}`);
        }
        await this.shot(p, 'failed').catch(() => undefined);
        for (let i = 0; i < 4; i++) await p.keyboard.press('Escape').catch(() => undefined);
      }
      return;
    }
    console.log(`  ✓ ${name} (${Date.now() - start} ms)`);
  }

  async close() {
    for (const c of this.pages) await c.close().catch(() => undefined);
  }
}
