// Plugins that specs upload to the server's library (#858). The library is
// the server's, and the first account to upload an ID owns it for good
// (`packages/server/src/plugins/library.ts`). One server serves a whole
// shard, every repeat and every retry, each with a new person, so a fixed
// ID would be refused the second time: each attempt uploads its own.
import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { uniqueTag } from './fixtures';

type Named = { id: string; name: string };

/**
 * `plugin` with an ID and a name of this attempt's own, as
 * `dusk-17649876543211` and `Dusk 17649876543211`, so its rows can't be
 * another attempt's either.
 */
export function ownPlugin<T extends Named>(plugin: T): Omit<T, keyof Named> & Named {
  const tag = uniqueTag();
  return { ...plugin, id: `${plugin.id}-${tag}`, name: `${plugin.name} ${tag}` };
}

/**
 * A copy of the plugin folder `from`, leaving out `node_modules` and `dist`,
 * whose manifest has this attempt's own ID and name (`ownPlugin`). Returns
 * the copy's folder, with the ID and name it was given.
 */
export async function ownCopy(from: string): Promise<Named & { folder: string }> {
  const folder = await mkdtemp(join(tmpdir(), 'plugin-'));
  await cp(from, folder, {
    recursive: true,
    filter: (source) => !['node_modules', 'dist'].includes(relative(from, source).split(sep)[0]!),
  });
  const file = join(folder, 'wikistow-plugin.json');
  const manifest = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  const { id, name } = manifest;
  if (typeof id !== 'string' || typeof name !== 'string')
    throw new Error(`${file} names no plugin ID or name`);
  const own = ownPlugin({ ...manifest, id, name });
  await writeFile(file, JSON.stringify(own));
  return { folder, id: own.id, name: own.name };
}
