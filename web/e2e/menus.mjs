import { until } from './lib.mjs';

/** Helpers for specs that operate context menus. A menu is always opened and clicked like a user does it. */

/**
 * Runs in the page: a point of the active chart where the resolver finds `target`, away from its borders,
 * once the view rests. What was just brought back needs its values from the server, and an undone view
 * moves a few frames later. The point found last is tried first.
 */
async function findSpot([target, id, touch]) {
  const c = window.__chartwick.chart();
  const known = (window.__spots ??= new Map());
  const key = [target, id, touch].join();
  let box = c.root.getBoundingClientRect();
  const at = (x, y) => {
    const p = { ...c.pointer.locate(x, y), touch };
    if (p.area !== 'pane') return { t: `chart.${p.area}`, p };
    const hit = c.hitTest(p);
    return { t: hit?.target ?? (p.pane === 'main' ? 'chart.empty' : 'chart.pane'), ids: hit?.ids, p };
  };
  const free = (x, y) => {
    const el = document.elementFromPoint(x, y);
    return el !== null && c.root.contains(el) && !el.closest('[data-over-chart]');
  };
  const is = (x, y) => {
    const r = at(x, y);
    return r.t === target && (!id || r.ids?.includes(id) || r.p.pane === id) && free(x, y);
  };
  const loose = target.startsWith('chart.') && target !== 'chart.series' ? 6 : 0;
  const ok = (x, y) => is(x, y) && (!loose || [[-loose, 0], [loose, 0], [0, -loose], [0, loose]].every(([dx, dy]) => is(x + dx, y + dy)));
  const find = () => {
    box = c.root.getBoundingClientRect();
    const last = known.get(key);
    if (last && ok(last.x, last.y)) return last;
    // From the middle outwards: the edges have labels and the newest, moving bar.
    const far = (x) => Math.abs(x - box.left - box.width / 2);
    const xs = Array.from({ length: Math.floor(box.width / 7) }, (_, i) => Math.round(box.left) + 4 + i * 7).sort((a, b) => far(a) - far(b));
    // The axes are at the edges: no need to look through the whole chart for them.
    if (target === 'chart.priceAxis') xs.sort((a, b) => far(b) - far(a));
    const top = Math.round(target === 'chart.timeAxis' ? box.bottom - 30 : box.top + 60);
    for (const x of xs) for (let y = top; y < box.bottom - 3; y += 3) if (ok(x, y)) return { x, y };
    return null;
  };
  const end = performance.now() + 25_000;
  let before = '';
  let same = 0;
  while (performance.now() < end) {
    await new Promise((done) => requestAnimationFrame(done));
    const p = find();
    const now = JSON.stringify([p, c.visibleTimeRange(), box.width, box.height]);
    same = p && now === before ? same + 1 : 0;
    before = now;
    if (same === 3) {
      known.set(key, p);
      return p;
    }
    if (!p) await new Promise((done) => setTimeout(done, 150));
  }
  return null;
}

/** Two frames: what was changed is drawn. */
export const drawn = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

export async function spot(page, target, id, touch = false) {
  const p = await page.evaluate(findSpot, [target, id, touch]);
  if (!p) throw new Error(`nothing of "${target}" ${id ?? ''} on the chart`);
  return p;
}

const LEVEL = '.menu-pop .menu, .menu-sheet .menu';

/** The entries of one open menu level. */
export const readLevel = (page, level) =>
  page.evaluate(
    ([sel, n]) =>
      Array.from(document.querySelectorAll(sel)[n]?.querySelectorAll('.menu-item:not(.menu-back)') ?? []).map((el, index) => ({
        index,
        id: el.dataset.item ?? '',
        label: el.querySelector('.menu-label')?.textContent ?? el.getAttribute('aria-label') ?? '',
        disabled: el.disabled,
        stays: 'stays' in el.dataset,
        checked: el.getAttribute('aria-checked'),
        sub: el.getAttribute('aria-haspopup') === 'menu',
      })),
    [LEVEL, level],
  );

export const menuOpen = (page) => page.locator(LEVEL).count().then((n) => n > 0);

export async function closeMenus(page) {
  for (let i = 0; i < 6 && (await menuOpen(page)); i++) await page.keyboard.press('Escape');
}

/** The middle of what `selector` finds, once it stands still and nothing, such as a closing window, covers it. */
export async function steady(page, selector) {
  const end = Date.now() + 10_000;
  for (;;) {
    const p = await page.evaluate(async (sel) => {
      const middle = () => {
        const el = document.querySelector(sel);
        const r = el?.getBoundingClientRect();
        const at = r && { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        return at && el.contains(document.elementFromPoint(at.x, at.y)) ? at : null;
      };
      const was = middle();
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const now = middle();
      return was && now && was.x === now.x && was.y === now.y ? now : null;
    }, selector);
    if (p) return p;
    if (Date.now() > end) throw new Error(`"${selector}" is not there, covered, or does not stand still`);
    await page.waitForTimeout(20);
  }
}

/** Clicks an entry in its middle, once it stands still and nothing covers it. */
async function press(page, level, index) {
  const p = await page.evaluate(
    async ([sel, n, k]) => {
      const el = document.querySelectorAll(sel)[n]?.querySelectorAll('.menu-item:not(.menu-back)')[k];
      if (!el) return null;
      el.scrollIntoView({ block: 'nearest' });
      const middle = () => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      };
      let was = middle();
      for (let i = 0; i < 120; i++) {
        await new Promise((done) => requestAnimationFrame(done));
        const now = middle();
        if (now.x === was.x && now.y === was.y && el.contains(document.elementFromPoint(now.x, now.y))) return now;
        was = now;
      }
      return null;
    },
    [LEVEL, level, index],
  );
  if (!p) throw new Error('the entry cannot be reached with the pointer');
  await page.mouse.click(p.x, p.y);
}

const sheetText = (page) => page.evaluate(() => document.querySelector('.menu-sheet .menu').textContent);

/** Opens a submenu and gives its level: beside its parent, or in its place on a phone. */
async function enter(page, level, index) {
  const sheet = (await page.locator('.menu-sheet').count()) > 0;
  const before = sheet ? await sheetText(page) : '';
  await press(page, level, index);
  if (sheet) {
    await page.waitForFunction((x) => document.querySelector('.menu-back') && document.querySelector('.menu-sheet .menu').textContent !== x, before);
    return level;
  }
  await page.waitForFunction(([sel, n]) => document.querySelectorAll(sel).length === n, [LEVEL, level + 2]);
  return level + 1;
}

const sessions = new WeakMap();
const cdpOf = async (page) => {
  if (!sessions.has(page)) sessions.set(page, await page.context().newCDPSession(page));
  return sessions.get(page);
};

/** Touches the screen like a finger. `during` runs while it is down. */
export async function touch(page, { x, y }, ms, during) {
  const cdp = await cdpOf(page);
  const send = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  await send('touchStart', [{ x, y, id: 1 }]);
  // A finger left on the glass would spoil every press after it.
  try {
    await during?.(send);
    await page.waitForTimeout(ms);
  } finally {
    await send('touchEnd', []);
  }
}

/** The finger stays until the menu is there. */
export async function longPress(page, point) {
  await touch(page, point, 0, () => page.waitForSelector(LEVEL));
  // The menu ignores the click that may follow the press.
  await page.waitForTimeout(60);
}

export async function rightClick(page, { x, y }) {
  await page.mouse.click(x, y, { button: 'right' });
  await page.waitForSelector(LEVEL);
}

/** A label without its numbers: prices and times differ from one opening to the next. */
const plain = (label) => label.replace(/[\d.,:-]+/g, '#');

/** Every entry of the menu `open` shows, with submenus opened: [{path: [index…], id, label, …}]. */
export async function readMenu(page, open) {
  await open();
  const walk = async (level, path) => {
    const out = [];
    const all = await readLevel(page, level);
    for (const it of all) {
      const nth = all.filter((x) => x.id === it.id).indexOf(it);
      const here = { ...it, path: [...path, { id: it.id, label: it.label, like: plain(it.label), nth }] };
      if (!it.sub) {
        out.push(here);
        continue;
      }
      // On a narrow screen an open submenu may lie over the next entry.
      for (let n = await page.locator('.menu-pop .menu').count(); n > level + 1; n--) await page.keyboard.press('Escape');
      const before = level === 0 && (await page.locator('.menu-sheet').count()) > 0 ? await sheetText(page) : null;
      const next = await enter(page, level, it.index);
      out.push(...(await walk(next, here.path)).map((x) => ({ ...x, parent: x.parent ?? it.label })));
      if (next === level) {
        await page.locator('.menu-back').click();
        await page.waitForFunction((x) => document.querySelector('.menu-sheet .menu').textContent === x, before);
      }
    }
    return out;
  };
  const all = await walk(0, []);
  await closeMenus(page);
  return all;
}

/** Clicks an entry of the open menu wherever it stands, by its command (null: any) and a part of its text. */
export async function pick(page, id, text = '') {
  const walk = async (level) => {
    const all = await readLevel(page, level);
    const it = all.find((x) => (id === null || x.id === id) && x.label.includes(text) && (id !== null || !x.sub || text !== ''));
    if (it) {
      await press(page, level, it.index);
      return true;
    }
    for (const sub of all.filter((x) => x.sub)) {
      // A submenu of a submenu may lie over the entries of this one.
      for (let n = await page.locator('.menu-pop .menu').count(); n > level + 1; n--) await page.keyboard.press('Escape');
      const before = level === 0 && (await page.locator('.menu-sheet').count()) > 0 ? await sheetText(page) : null;
      const next = await enter(page, level, sub.index);
      if (await walk(next)) return true;
      if (next === level) {
        await page.locator('.menu-back').click();
        await page.waitForFunction((x) => document.querySelector('.menu-sheet .menu').textContent === x, before);
      }
    }
    return false;
  };
  if (!(await walk(0))) throw new Error(`"${id ?? ''} ${text}" is not in the menu`);
}

/** Opens the menu again and clicks one entry. */
export async function clickItem(page, open, item) {
  await open();
  let level = 0;
  for (const [step, want] of item.path.entries()) {
    const last = step === item.path.length - 1;
    const same = (await readLevel(page, level)).filter((x) => x.id === want.id);
    // "Buy limit" is "Buy stop" where the price has moved to the other side.
    // '1 h %' and '24 h %' are alike too: the very same label goes first.
    const now = same.find((x) => x.label === want.label) ?? same.find((x) => plain(x.label) === want.like) ?? (want.id === 'paper.at' ? same[want.nth] : undefined);
    if (!now) throw new Error(`"${want.like}" is not in the menu any more`);
    if (now.disabled) throw new Error('greyed out when it was to be clicked');
    // The price under the pointer is another one when the view has changed.
    if (last) {
      item.label = now.label;
      await press(page, level, now.index);
    } else level = await enter(page, level, now.index);
  }
  if (!item.stays) return void (await page.waitForFunction((sel) => !document.querySelector(sel), LEVEL));
  const after = (await readLevel(page, level)).filter((x) => x.id === item.id);
  const now = after.find((x) => x.label === item.label) ?? after.find((x) => plain(x.label) === plain(item.label));
  if (!now) throw new Error('the menu closed or lost the entry');
  if (now.checked === item.checked && now.checked !== 'true') throw new Error('still not checked in the open menu');
  await closeMenus(page);
}

/** Reads until `done` likes the value as JSON, five seconds at most; gives the last value. */
async function poll(page, read, item, done) {
  const deadline = Date.now() + 5000;
  for (;;) {
    const v = await page.evaluate(read, item);
    if (done(JSON.stringify(v)) || Date.now() > deadline) return v;
    await page.waitForTimeout(40);
  }
}

/**
 * Clicks every entry of a menu. `checks` maps command ids to a check:
 *   read(item)   runs in the page and says what the entry changes; the value has to change
 *   want(item, before, after)   more about the change
 *   after(page, item)   what else has to be true; also puts things back
 *   undo         the change must be gone after Ctrl+Z (default for `read`; false: `after` puts it back)
 * An entry without a check fails the spec, so nothing can be added to a menu unseen.
 */
/** `only`: ids to click, for entries that were greyed out before, or a function that says which. */
export async function clickEvery(t, page, name, open, checks, seen, only) {
  const items = (await readMenu(page, open)).filter((x) => !only || (typeof only === 'function' ? only(x) : only.includes(x.id)));
  if (items.length === 0) throw new Error(`the menu "${name}" is empty`);
  const failures = {
    push(text) {
      console.log(`    ✗ ${text}`);
      seen.failures.push(text);
    },
  };
  for (const item of items) {
    const title = `${name} › ${item.parent ? `${item.parent} › ` : ''}${item.label} [${item.id}]`;
    if (item.disabled) {
      seen.disabled.push(title);
      continue;
    }
    const check = checks[item.id];
    if (!check) {
      failures.push(`${title}: no check`);
      continue;
    }
    // A page in an endless loop answers nothing, and page.evaluate waits for ever.
    const watchdog = setTimeout(() => {
      console.log(`    ✗ ${title}: the page hangs`);
      process.exit(1);
    }, 60_000);
    if (process.env.CHARTWICK_VERBOSE) console.log(`    ${title}`);
    try {
      if (check.before) {
        await check.before(page, item);
        await drawn(page);
      }
      const read = check.read;
      const before = read ? await page.evaluate(read, item) : undefined;
      const radio = check.radio && item.checked === 'true';
      await (check.click ?? clickItem)(page, open, item, t);
      if (read && !radio) {
        const now = await poll(page, read, item, (v) => v !== JSON.stringify(before));
        if (JSON.stringify(now) === JSON.stringify(before)) throw new Error(`nothing changed (${JSON.stringify(before)?.slice(0, 200)})`);
        if (check.want && !(await check.want(item, before, now))) throw new Error(`wrong effect: ${JSON.stringify(before)?.slice(0, 160)} → ${JSON.stringify(now)?.slice(0, 160)}`);
      }
      await check.after?.(page, item, before, t);
      if (read && !radio && check.undo !== false) {
        await page.evaluate(() => window.__chartwick.commands.run('edit.undo'));
        const back = await poll(page, read, item, (v) => v === JSON.stringify(before));
        if (JSON.stringify(back) !== JSON.stringify(before)) throw new Error(`undo left ${JSON.stringify(back)?.slice(0, 160)}`);
      }
      seen.clicked.push(title);
    } catch (err) {
      failures.push(`${title}: ${String(err.message ?? err).split('\n')[0]}`);
      await t.shot(page, `failed-${item.id.replace(/\W/g, '-')}`);
      await closeMenus(page);
      for (let i = 0; i < 3 && (await page.locator('.backdrop').count()) > 0; i++) await page.keyboard.press('Escape');
    } finally {
      clearTimeout(watchdog);
    }
  }
}

/** Checks for entries that open a dialog: it appears, then Escape closes it. */
export const dialog = (selector, more = async () => undefined) => ({
  after: async (page, item, before, t) => {
    await page.waitForSelector(`.dialog${selector}`, { timeout: 5000 });
    await more(page, item, t);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.dialog'));
  },
});

/** Checks for entries that copy text. */
export const copies = (want) => ({
  before: (page) => page.evaluate(() => navigator.clipboard.writeText('nothing')),
  after: async (page, item) => {
    await until(page, async () => (await navigator.clipboard.readText()) !== 'nothing', undefined, { timeout: 3000 });
    const text = await page.evaluate(() => navigator.clipboard.readText());
    if (!want(text, item)) throw new Error(`copied "${text}"`);
  },
});
