import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { libraryPlugins } from '../src/plugins/library.ts';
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
  it('forgets what plugins may do and their settings for an account signed out of, and no other’s', async () => {
    const { data, plugins, id } = await withPlugin();
    for (const account of ['sam', 'a1:sam', 'a2:sam']) {
      await plugins.setAccess(account, id, []);
      await plugins.setSettings(account, id, { of: account });
      await plugins.setOffHere(account, [id]);
    }
    await plugins.forgetAccounts((name) => name.startsWith('a1:'));
    const next = desktopPlugins(data);
    await next.load();
    expect(next.settings('a1:sam')).toEqual({});
    expect(next.access('a1:sam')).toEqual({});
    expect(next.offHere('a1:sam')).toEqual([]);
    for (const account of ['sam', 'a2:sam']) {
      expect(next.settings(account)).toEqual({ [id]: { of: account } });
      expect(next.access(account)).toEqual({ [id]: [] });
      expect(next.offHere(account)).toEqual([id]);
    }
    // The plugin itself is the computer's.
    expect(next.list(false).plugins).toHaveLength(1);
  });

  it('gives up a library download as its account is signed out of, and leaves no copy', async () => {
    const data = await mkdtemp(join(tmpdir(), 'wikistow-library-'));
    folders.push(data);
    await mkdir(join(data, 'library-plugins', 'old', 'a'.repeat(64)), { recursive: true });
    let asked = () => {};
    const asking = new Promise<void>((resolve) => (asked = resolve));
    const library = libraryPlugins(data, (_path, signal) => {
      asked();
      return new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(new Error('Given up'))),
      );
    });
    const syncing = library.sync([{ id: 'probe', hash: 'b'.repeat(64), enabled: true }]);
    await asking;
    await library.end();
    expect(await syncing).toMatchObject({ plugins: [] });
    await expect(library.sync([])).rejects.toThrow();
    expect(await readdir(data)).toEqual([]);
  });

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
