// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { docs } from '../core/docs';
import { prefs } from '../core/store';
import { closeAllOverlays } from '../ui/overlay';
import { mayLeave } from './leave';
import { defaultLayout, type LayoutDoc } from './model';
import { workspace } from './workspace';

const old = defaultLayout('Mine');
const changed: LayoutDoc = { ...old, grid: '2h' };

beforeEach(() => {
  vi.spyOn(prefs, 'get').mockImplementation((key, or) => (key === 'layoutAutosave' ? false : or) as never);
  vi.spyOn(workspace, 'snapshot').mockReturnValue(changed);
  Object.assign(workspace, { id: 'l-1', last: old });
});

afterEach(() => {
  closeAllOverlays();
  vi.restoreAllMocks();
  Object.assign(workspace, { id: '', last: null });
});

it('changes that could not be stored still count as unsaved', async () => {
  const put = vi.spyOn(docs, 'put').mockRejectedValue(new Error('offline'));
  expect(workspace.unsaved).toBe(true);
  expect(await workspace.store()).toBe(false);
  expect(workspace.unsaved).toBe(true);
  put.mockResolvedValue({ id: 'l-1', rev: 2, updatedAt: 0, data: changed });
  expect(await workspace.store()).toBe(true);
  expect(workspace.unsaved).toBe(false);
});

it('"Save" before leaving only leaves once the changes are stored', async () => {
  const put = vi.spyOn(docs, 'put').mockRejectedValue(new Error('offline'));
  let left: boolean | null = null;
  const asked = mayLeave().then((v) => (left = v));
  const save = await vi.waitFor(() => {
    const el = document.querySelector<HTMLButtonElement>('.dialog .btn.primary');
    if (!el) throw new Error('no question');
    return el;
  });
  save.click();
  await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(1));
  await vi.waitFor(() => expect(save.disabled).toBe(false));
  expect(left).toBeNull();
  put.mockResolvedValue({ id: 'l-1', rev: 2, updatedAt: 0, data: changed });
  save.click();
  await asked;
  expect(left).toBe(true);
});

it('a change that waits to be stored outlives one that another device makes at that moment', async () => {
  vi.spyOn(prefs, 'get').mockImplementation((_key, or) => or as never);
  const theirs: LayoutDoc = { ...old, name: 'Theirs' };
  vi.spyOn(docs, 'get').mockResolvedValue({ id: 'l-1', rev: 5, updatedAt: 0, data: theirs });
  const put = vi.spyOn(docs, 'put').mockReturnValue(new Promise(() => undefined));
  vi.spyOn(docs, 'isDirty').mockImplementation(() => put.mock.calls.length > 0);
  const inside = workspace as unknown as { saveSoon(): void; onDoc(id: string, rev: number, remote: boolean): Promise<void>; follow(next: LayoutDoc): void };
  const follow = vi.spyOn(inside, 'follow').mockImplementation(() => undefined);
  inside.saveSoon();
  await inside.onDoc('l-1', 5, true);
  expect(put).toHaveBeenCalledWith('layout', 'l-1', changed);
  expect(follow).not.toHaveBeenCalled();
});

it('a change made just before autosave is turned off is still stored', () => {
  let auto = true;
  vi.spyOn(prefs, 'get').mockImplementation((key, or) => (key === 'layoutAutosave' ? auto : or) as never);
  vi.spyOn(prefs, 'set').mockImplementation(() => void (auto = false));
  const put = vi.spyOn(docs, 'put').mockReturnValue(new Promise(() => undefined));
  workspace.autosave = false;
  expect(put).toHaveBeenCalledWith('layout', 'l-1', changed);
  expect(workspace.unsaved).toBe(false);
});
