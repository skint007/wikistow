import { PluginFile } from '@wikistow/plugin-sdk/manifest';
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** Where library plugins' files live. Postgres keeps their rows. */
export type PluginStore = {
  /**
   * Store a version's files under its hash, all at once: they are written
   * to staging and moved into place, so a crash never leaves half a
   * version under its name. If the hash is there already, its files stay
   * and are dated now, so the orphan sweep leaves them for the row that
   * names them.
   */
  put(hash: string, files: ReadonlyMap<string, Uint8Array>): Promise<void>;
  /** A file's bytes, or null if the version has no such file. */
  get(hash: string, path: string): Promise<Uint8Array<ArrayBuffer> | null>;
  delete(hash: string): Promise<void>;
  /** Stored versions with when each was written, for the orphan sweep. */
  list(): AsyncIterable<{ hash: string; writtenAt: Date }>;
  /** When a stored version was written, or null if none is stored. */
  writtenAt(hash: string): Promise<Date | null>;
  /** Remove staged versions older than `olderThanMs`, left by interrupted uploads. */
  clearStaging(olderThanMs: number): Promise<void>;
};

const HASH = /^[0-9a-f]{64}$/;
// A path with no way out of the version's folder.
const isPath = (path: string) => PluginFile.safeParse(path).success;

const isMissing = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'EISDIR');

const isTaken = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  (error.code === 'ENOTEMPTY' || error.code === 'EEXIST');

/**
 * Versions as folders under `dir/plugins/<hash>/`, beside the attachment
 * blobs, so backups take them with the blobs. Uploads are written into
 * `dir/plugin-staging` first. Hashes and paths are checked, so nothing can
 * escape `dir`.
 */
export function filePluginStore(dir: string): PluginStore {
  const versions = join(dir, 'plugins');
  const staging = join(dir, 'plugin-staging');
  const folderFor = (hash: string) => {
    if (!HASH.test(hash)) throw new Error('invalid plugin hash');
    return join(versions, hash);
  };

  return {
    async put(hash, files) {
      const target = folderFor(hash);
      const temporary = join(staging, randomBytes(12).toString('hex'));
      try {
        for (const [path, bytes] of files) {
          if (!isPath(path)) throw new Error('invalid plugin file path');
          const to = join(temporary, path);
          await mkdir(dirname(to), { recursive: true });
          await writeFile(to, bytes);
        }
        await mkdir(versions, { recursive: true });
        await rename(temporary, target).catch(async (error: unknown) => {
          // The same upload landed first; its files are these. Dated now,
          // as if written now, so the sweep's grace covers the row that
          // is about to name them.
          if (!isTaken(error)) throw error;
          const now = new Date();
          await utimes(target, now, now);
        });
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    },
    async get(hash, path) {
      if (!isPath(path)) return null;
      try {
        return await readFile(join(folderFor(hash), path));
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
    async delete(hash) {
      // Moved out of its name first, at once, so a delete cut short never
      // leaves part of a version under its hash for an upload to adopt.
      // What is left in staging, clearStaging removes.
      const aside = join(staging, `deleted-${randomBytes(12).toString('hex')}`);
      await mkdir(staging, { recursive: true });
      try {
        await rename(folderFor(hash), aside);
      } catch (error) {
        if (isMissing(error)) return;
        throw error;
      }
      await rm(aside, { recursive: true, force: true });
    },
    async writtenAt(hash) {
      try {
        return (await stat(folderFor(hash))).mtime;
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
    async *list() {
      const names = await readdir(versions).catch((error: unknown) => {
        if (isMissing(error)) return [];
        throw error;
      });
      for (const name of names) {
        if (!HASH.test(name)) continue;
        // One removed since the listing is skipped, not the whole sweep.
        const written = await stat(join(versions, name)).catch((error: unknown) => {
          if (isMissing(error)) return null;
          throw error;
        });
        if (written) yield { hash: name, writtenAt: written.mtime };
      }
    },
    async clearStaging(olderThanMs) {
      const names = await readdir(staging).catch((error: unknown) => {
        if (isMissing(error)) return [];
        throw error;
      });
      const cutoff = Date.now() - olderThanMs;
      for (const name of names) {
        const path = join(staging, name);
        const written = await stat(path).catch(() => null);
        if (written && written.mtimeMs < cutoff) await rm(path, { recursive: true, force: true });
      }
    },
  };
}
