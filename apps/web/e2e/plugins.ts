// Plugins that specs upload to the server's library (#858). The library is
// the server's, and the first account to upload an ID owns it for good
// (`packages/server/src/plugins/library.ts`). One server serves a whole
// shard, every repeat and every retry, each with a new person, so a fixed
// ID would be refused the second time: each attempt uploads its own.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, uniqueTag } from './fixtures';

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

/** Write a plugin's files into `dist` by hand: a manifest, and a ui file if it has app code. */
export function writePlugin(dist: string, manifest: Record<string, unknown>, ui?: string) {
  writeFileSync(
    join(dist, 'wikistow-plugin.json'),
    JSON.stringify({ api: 1, ...manifest, ...(ui && { ui: 'ui.js' }) }),
  );
  if (ui) writeFileSync(join(dist, 'ui.js'), ui);
  return dist;
}

/** A new plugin folder written by hand (`writePlugin`); returns its path. */
export const pluginFolder = (manifest: Record<string, unknown>, ui?: string) =>
  writePlugin(mkdtempSync(join(tmpdir(), 'plugin-')), manifest, ui);

/**
 * Upload a plugin folder under Settings → This server, which installs it
 * for the uploader, and wait until the page says so (`said`, its name and
 * version). `via: 'link'` gets there by the Settings sidebar's link, from
 * a Settings section already open; otherwise by its address.
 */
export async function uploadPlugin(
  page: Page,
  dist: string,
  said: string,
  { via = 'address' }: { via?: 'address' | 'link' } = {},
) {
  if (via === 'link')
    await page
      .getByRole('navigation', { name: 'Settings' })
      .getByRole('link', { name: 'This server' })
      .click();
  else await page.goto('/settings/this-server');
  await page.getByLabel('Plugin folder').setInputFiles(dist);
  await page.getByRole('dialog').getByRole('button', { name: 'Upload' }).click();
  await expect(page.getByText(`Uploaded and installed ${said}.`)).toBeVisible({ timeout: 15_000 });
}

/** A plugin's row under This server. */
export const libraryRow = (page: Page, name: string) =>
  page.getByRole('list', { name: 'Plugins on this server' }).getByRole('listitem', { name });

/** Whether the page fits its window, with nothing to scroll sideways to. */
export const pageFits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
