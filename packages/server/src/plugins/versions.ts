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
 * Store a version's files and add its row together, under its hash's
 * lock: `row` runs in that transaction, checks what it must, calls `put`
 * to write the files once it is sure they are wanted, and adds the row.
 * Nothing is written to disk before `put`.
 */
export async function storeVersion<T>(
  db: Database,
  store: PluginStore,
  hash: string,
  files: ReadonlyMap<string, Uint8Array>,
  row: (tx: Database, put: () => Promise<void>) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await lockPluginHash(tx, hash);
    return row(tx as unknown as Database, () => store.put(hash, files));
  });
}

/**
 * Delete a version's files if no row names them, under its hash's lock,
 * and if `writtenBefore`, only files written before then; `check` runs
 * first under the lock, and may throw to delete nothing. Callers that
 * delete a row run this after that delete commits, never inside it: had
 * the commit failed, the row would be left without its files.
 */
export async function deleteUnlistedVersion(
  db: Database,
  store: PluginStore,
  hash: string,
  { writtenBefore, check }: { writtenBefore?: Date; check?: (tx: Database) => Promise<void> } = {},
) {
  return db.transaction(async (tx) => {
    await lockPluginHash(tx, hash);
    await check?.(tx as unknown as Database);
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
