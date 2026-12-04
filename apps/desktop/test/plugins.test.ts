import { chmod, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { desktopPlugins } from '../src/plugins/plugins.ts';

const THEME = join(import.meta.dirname, '..', '..', '..', 'examples', 'plugins', 'dusk-theme');

const folders: string[] = [];
/** The plugins installed under `data`, by ID; `.staging` holds only copies awaiting approval. */
const installed = async (data: string) =>
  (await readdir(join(data, 'plugins'))).filter((name) => name !== '.staging');
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

describe('desktopPlugins', () => {
  it('removes a plugin, files and all, even when its state can’t be written', async () => {
    const data = await mkdtemp(join(tmpdir(), 'wikistow-plugins-'));
    folders.push(data);
    const plugins = desktopPlugins(data);
    await plugins.load();
    const { token, manifest } = await plugins.pick(THEME, false);
    await plugins.approve(token);
    expect(await installed(data)).toEqual([manifest.id]);

    // A folder where the write goes makes every save fail.
    await mkdir(join(data, 'plugins.json.next'));
    // Removed for this launch, and its files gone, so no later one runs it.
    await plugins.remove(manifest.id);
    expect(plugins.list(false).plugins).toEqual([]);
    expect(await installed(data)).toEqual([]);
  });

  it('keeps a removal when its files can’t be deleted', async () => {
    const data = await mkdtemp(join(tmpdir(), 'wikistow-plugins-'));
    folders.push(data);
    const plugins = desktopPlugins(data);
    await plugins.load();
    const { token, manifest } = await plugins.pick(THEME, false);
    await plugins.approve(token);

    // As Windows refuses while something holds a file in the folder open.
    await chmod(join(data, 'plugins', manifest.id), 0o500);
    try {
      await expect(plugins.remove(manifest.id)).rejects.toThrow();
    } finally {
      await chmod(join(data, 'plugins', manifest.id), 0o700);
    }
    // Else the next launch finds it still installed and enabled.
    const next = desktopPlugins(data);
    await next.load();
    expect(next.list(false).plugins).toEqual([]);
  });
});
