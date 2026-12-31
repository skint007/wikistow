import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { z } from 'zod';

/**
 * Every small file the app keeps goes through here: written whole beside
 * itself as `<file>.next`, then moved into place, so a crash never leaves
 * half a file. Writes to one file run one at a time, in order.
 *
 * A failed write is always reported: the promise rejects (the sync write
 * throws), and the next write still runs. Each caller says what a failure
 * means for it; none is swallowed here.
 */

/** The mode a kept file gets unless its caller says otherwise: the person's alone. */
const PRIVATE = 0o600;
/** How many times a move into place is tried, and how long apart. */
const MOVE_TRIES = 10;
const MOVE_WAIT_MS = 50;
/**
 * What Windows answers a rename with while another program, such as the
 * clip helper or a browser reading a manifest, holds the file open.
 */
const HELD_OPEN = new Set(['EPERM', 'EACCES', 'EBUSY']);

/**
 * Move `from` to `to`, a file or a folder, trying again for a moment: on
 * Windows a program reading the old one holds it open for a few
 * milliseconds. Other failures are thrown at once.
 */
export async function moveIntoPlace(
  from: string,
  to: string,
  move: (from: string, to: string) => Promise<void> = rename,
): Promise<void> {
  for (let tries = 1; ; tries++) {
    try {
      return await move(from, to);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (tries >= MOVE_TRIES || !code || !HELD_OPEN.has(code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, MOVE_WAIT_MS));
    }
  }
}

/**
 * Write `data` to `path` whole: to `<path>.next`, then moved into place
 * (`moveIntoPlace`), with `mode` (600 unless given). Not queued; use
 * `oneAtATime`, or a kept file below, when writes can overlap.
 */
export async function writeWhole(
  path: string,
  data: string | Uint8Array,
  { mode = PRIVATE }: { mode?: number } = {},
): Promise<void> {
  const next = `${path}.next`;
  // A `.next` a crash left keeps its mode through `writeFile`; start afresh.
  await rm(next, { force: true });
  await writeFile(next, data, { mode });
  await moveIntoPlace(next, path);
}

/** Runs the steps it is given one at a time, in order; one failing doesn't stop the next. */
export function oneAtATime() {
  let queue: Promise<unknown> = Promise.resolve();
  return {
    run<T>(step: () => Promise<T>): Promise<T> {
      const done = queue.then(step);
      queue = done.catch(() => {});
      return done;
    },
    /** Once the steps queued so far have run, `step`, which nothing waits on after. */
    after<T>(step: () => Promise<T>): Promise<T> {
      return queue.then(step);
    },
  };
}

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';

const missingAsNull = (error: unknown) => {
  if (isMissing(error)) return null;
  throw error;
};

/** `text` as JSON that `schema` accepts, or null. */
function parsed<T>(schema: z.ZodType<T>, text: string | null): T | null {
  if (text === null) return null;
  try {
    const result = schema.safeParse(JSON.parse(text));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

/**
 * A JSON file the app keeps, such as its config or the plugins' state. Its
 * reads parse it with `schema`; writes are queued, whole, with `mode`.
 */
export function keptJson<T>(path: string, schema: z.ZodType<T>, { mode = PRIVATE } = {}) {
  const steps = oneAtATime();
  return {
    path,
    /** What was kept, or null if nothing was, or it can't be read or isn't what `schema` takes. */
    read: (): Promise<T | null> =>
      steps.after(async () => parsed(schema, await readFile(path, 'utf8').catch(() => null))),
    /**
     * What was kept, and whether there is a file at all, so one that isn't
     * what `schema` takes is told from none. One that can't be read for now
     * fails, so its reader can leave it be.
     */
    look: (): Promise<{ there: boolean; value: T | null }> =>
      steps.after(async () => {
        const text = await readFile(path, 'utf8').catch(missingAsNull);
        return { there: text !== null, value: parsed(schema, text) };
      }),
    write: (value: T): Promise<void> =>
      steps.run(() => writeWhole(path, JSON.stringify(value), { mode })),
    /** The file, and any half-written copy beside it. */
    remove: (): Promise<void> =>
      steps.run(async () => {
        await rm(path, { force: true });
        await rm(`${path}.next`, { force: true });
      }),
  };
}

/**
 * `keptJson` for a file that must be read and written synchronously, as the
 * window's place is written while the window closes. Sync writes can't
 * overlap. A move into place is tried once: waiting would block the app,
 * and its caller tries again at the next change.
 */
export function keptJsonSync<T>(path: string, schema: z.ZodType<T>, { mode = PRIVATE } = {}) {
  const next = `${path}.next`;
  return {
    path,
    read(): T | null {
      let text: string | null;
      try {
        text = readFileSync(path, 'utf8');
      } catch {
        text = null;
      }
      return parsed(schema, text);
    },
    write(value: T): void {
      rmSync(next, { force: true });
      writeFileSync(next, JSON.stringify(value), { mode });
      renameSync(next, path);
    },
  };
}

/**
 * A file the pages keep between launches (#3), such as the search index.
 * They seal it with a key only their unlocked vault has (`sealOnDevice`), so
 * this side only ever holds bytes it can't read. Writes and removals run one
 * at a time, in order, and reads wait for them.
 */
export function keptFile(path: string) {
  const steps = oneAtATime();
  return {
    /** What was kept, or null if nothing (or nothing readable) was. */
    read: () => steps.after(() => readFile(path).catch(() => null)),
    /**
     * What was kept, or null if nothing was; a file there that can't be
     * read fails, so its reader can leave it be rather than write over it.
     */
    readIfThere: () => steps.after(() => readFile(path).catch(missingAsNull)),
    write: (sealed: Uint8Array) => steps.run(() => writeWhole(path, sealed)),
    remove: () =>
      steps.run(async () => {
        await rm(path, { force: true });
        await rm(`${path}.next`, { force: true });
      }),
  };
}

/**
 * A folder of items the pages keep for offline use (ADR 0009), each sealed
 * as `keptFile` is and named as the pages name it. The names are checked by
 * the caller (`KEPT_ITEM_NAME`), so none leaves the folder. Each item is
 * written whole (`writeWhole`), mode 600. Changes run one at a time, in
 * order.
 */
export function keptFolder(path: string) {
  const steps = oneAtATime();
  const item = (name: string) => join(path, name);
  return {
    // Nothing for an item that isn't there; any other failure is thrown, so
    // a caller can tell a file it couldn't read from one that is gone.
    read: (name: string) => steps.after(() => readFile(item(name)).catch(missingAsNull)),
    write: (name: string, sealed: Uint8Array) =>
      steps.run(async () => {
        await mkdir(path, { recursive: true, mode: 0o700 });
        await writeWhole(item(name), sealed);
      }),
    remove: (names: readonly string[]) =>
      steps.run(async () => {
        for (const name of names) await rm(item(name), { force: true });
      }),
    /**
     * Each item, with its size; none for a folder not made yet, and a folder
     * that can't be listed for now fails, never reading as empty (#1552). One it
     * can't look at is listed all the same, its size unknown (0), rather
     * than left out, as a caller deciding what no item names would delete
     * what it names (#1049); reading it then fails as any read does.
     */
    list: () =>
      steps.after(async () => {
        const names = (await readdir(path).catch(missingAsNull)) ?? [];
        const items = await Promise.all(
          names
            .filter((name) => !name.endsWith('.next'))
            .map(async (name) => {
              // Gone since it was listed: not there (null). Else unknown (undefined).
              const found = await stat(item(name)).catch((error: unknown) =>
                isMissing(error) ? null : undefined,
              );
              if (found === undefined) return { name, size: 0 };
              return found?.isFile() ? { name, size: found.size } : null;
            }),
        );
        return items.filter((found) => found !== null);
      }),
    /** The whole folder, unfinished writes too. */
    clear: () => steps.run(() => rm(path, { recursive: true, force: true })),
  };
}
