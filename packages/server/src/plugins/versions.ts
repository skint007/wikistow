// Library versions' files and rows, kept together under each hash's lock.
import { eq, sql } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { pluginVersions } from '../db/schema/index.ts';
import type { PluginStore } from './store.ts';

/**
 * Held by everything that stores or removes a version's files or row:
 * uploads, catalog imports, removals and the sweep, so none deletes files
 * a row is about to name, nor names files being deleted. A row lock can't
 * do it, since the row may not exist yet, or may be gone while its files
 * remain. As attachments' `lockBlob`.
 */
export const lockPluginHash = (tx: Pick<Database, 'execute'>, hash: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`wikistow:plugin:${hash}`}))`);

/**
 * Store a version's files and add its row together, under its hash's lock:
 * `row` adds the row in that transaction, returning false to add none.
 */
export async function storeVersion<T>(
  db: Database,
  store: PluginStore,
  hash: string,
  files: ReadonlyMap<string, Uint8Array>,
  row: (tx: Database) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await lockPluginHash(tx, hash);
    await store.put(hash, files);
    return row(tx as unknown as Database);
  });
}

/**
 * Delete a version's files if no row names them, under its hash's lock,
 * and if `writtenBefore`, only files written before then. Callers that
 * delete a row run this after that delete commits, never inside it: had
 * the commit failed, the row would be left without its files.
 */
export async function deleteUnlistedVersion(
  db: Database,
  store: PluginStore,
  hash: string,
  { writtenBefore }: { writtenBefore?: Date } = {},
) {
  return db.transaction(async (tx) => {
    await lockPluginHash(tx, hash);
    const [listed] = await tx
      .select({ hash: pluginVersions.hash })
      .from(pluginVersions)
      .where(eq(pluginVersions.hash, hash));
    if (listed) return false;
    if (writtenBefore) {
      const written = await store.writtenAt(hash);
      if (written === null || written >= writtenBefore) return false;
    }
    await store.delete(hash);
    return true;
  });
}
