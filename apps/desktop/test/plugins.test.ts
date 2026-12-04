import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { desktopPlugins } from '../src/plugins/plugins.ts';

// Deleting one folder can be held or made to fail, as Windows does while a
// program holds a file in it open; root, as CI runs, ignores folder modes.
const held = vi.hoisted(() => ({
  folder: null as string | null,
  answer: null as Promise<void> | null,
}));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    rm: (path: string, options?: Parameters<typeof actual.rm>[1]) =>
      path === held.folder && held.answer ? held.answer : actual.rm(path, options),
  };
});

const THEME = join(import.meta.dirname, '..', '..', '..', 'examples', 'plugins', 'dusk-theme');

const folders: string[] = [];
/** The plugins installed under `data`, by ID; `.staging` holds only copies awaiting approval. */
const installed = async (data: string) =>
  (await readdir(join(data, 'plugins'))).filter((name) => name !== '.staging');
afterEach(async () => {
  held.folder = null;
  held.answer = null;
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

/** A theme plugin installed in a new data folder. */
async function withPlugin() {
  const data = await mkdtemp(join(tmpdir(), 'wikistow-plugins-'));
  folders.push(data);
  const plugins = desktopPlugins(data);
  await plugins.load();
  const { token, manifest } = await plugins.pick(THEME, false);
  await plugins.approve(token);
  expect(await installed(data)).toEqual([manifest.id]);
  expect(await nextLaunch(data)).toHaveLength(1);
  return { data, plugins, id: manifest.id };
}

/** The plugins the next launch would load. */
async function nextLaunch(data: string) {
  const next = desktopPlugins(data);
  await next.load();
  return next.list(false).plugins;
}

describe('desktopPlugins', () => {
  it('removes a plugin, files and all, even when its state can’t be written', async () => {
    const { data, plugins, id } = await withPlugin();
    // A folder where the write goes makes every save fail.
    await mkdir(join(data, 'plugins.json.next'));
    // Removed for this launch, and its files gone, so no later one runs it.
    await plugins.remove(id);
    expect(plugins.list(false).plugins).toEqual([]);
    expect(await installed(data)).toEqual([]);
  });

  it('keeps a removal when its files can’t be deleted', async () => {
    const { data, plugins, id } = await withPlugin();
    held.folder = join(data, 'plugins', id);
    held.answer = Promise.reject(Object.assign(new Error('EPERM'), { code: 'EPERM' }));
    held.answer.catch(() => {});
    await expect(plugins.remove(id)).rejects.toMatchObject({ code: 'EPERM' });
    // Else the next launch finds it still installed and enabled.
    expect(await nextLaunch(data)).toEqual([]);
  });

  it('keeps quitting waiting until a removal is done', async () => {
    const { data, plugins, id } = await withPlugin();
    let release = () => {};
    held.folder = join(data, 'plugins', id);
    held.answer = new Promise<void>((resolve) => (release = resolve));
    const removing = plugins.remove(id);
    let settled = false;
    const settling = plugins.settled().then(() => (settled = true));
    // Saved, and its files still being deleted: quitting now would leave
    // them, so it must wait.
    await vi.waitFor(async () => expect(await nextLaunch(data)).toEqual([]));
    expect(plugins.busy()).toBe(true);
    expect(settled).toBe(false);
    release();
    await removing;
    await settling;
    expect(plugins.busy()).toBe(false);
  });

  it('stops quitting waiting for a removal that stalls', async () => {
    const { data, plugins, id } = await withPlugin();
    held.folder = join(data, 'plugins', id);
    // A network drive that stops answering never finishes the deletion.
    held.answer = new Promise<void>(() => {});
    void plugins.remove(id);
    await vi.waitFor(async () => expect(await nextLaunch(data)).toEqual([]));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let settled = false;
      const settling = plugins.settled(5_000).then(() => (settled = true));
      await vi.advanceTimersByTimeAsync(4_999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await settling;
      expect(plugins.busy()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
