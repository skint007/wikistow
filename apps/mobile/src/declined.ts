// The warnings a decline owes (#1265): after **Not them?** declines
// someone's new key, the app names each space where an owner accepted that
// key (`declinedOwnerSpaces`). They are read after the decline's write, so
// a lock then would lose them with the screen, and the follow is gone from
// the list by then. So the decline is noted with the account before it
// goes, and the warnings are owed until the person has seen them: after the
// next unlock they are built again from the record. Nothing here names the
// phone, so it runs in Node's tests.
import { z } from 'zod';
import type { SecretText } from './session';

/** One decline whose warnings the person hasn't seen: whose key, and the new key declined. */
export type OwedDecline = { id: string; keyHash: string };

/** Whose they are: one account on one server. */
export type DeclineAccount = { server: string; accountId: string };

const Kept = z.array(
  z.strictObject({
    server: z.string(),
    accountId: z.string(),
    id: z.string(),
    keyHash: z.string(),
  }),
);
type Kept = z.infer<typeof Kept>;

/**
 * Whether the record holds the decline: the new key declined is in
 * `removed`. Otherwise it never landed, and nothing is owed.
 */
export const declineLanded = (
  removed: readonly { keyHash: string }[],
  owed: Pick<OwedDecline, 'keyHash'>,
): boolean => removed.some((entry) => entry.keyHash === owed.keyHash);

/**
 * `decline`, with `refresh`, which loads again what was opened under the key,
 * run once, as soon as the decline lands: not once its warnings are read. By
 * then the search index, which starts over as trust narrows, may have
 * downloaded pages the refresh makes it download again (#1561). The warnings,
 * or null if the decline landed (`landed`) and only reading them failed.
 */
export async function declineAndRefresh<Warnings>({
  decline,
  landed,
  refresh,
}: {
  decline: (landed: () => void) => Promise<Warnings>;
  landed: () => boolean;
  refresh: () => void;
}): Promise<Warnings | null> {
  let refreshed = false;
  const once = () => {
    if (refreshed) return;
    refreshed = true;
    refresh();
  };
  try {
    return await decline(once);
  } catch (error) {
    if (!landed()) throw error;
    once();
    return null;
  }
}

/**
 * What to do next with the declines carried into an unlock, those not
 * `handled` yet in it: show the first whose decline the record holds, and
 * drop, before it, those it doesn't hold, which never landed. Declines
 * started in this unlock are never among them: their own screen has them,
 * and an answer lost there leaves the record as it was until the next unlock.
 */
export function nextOwed(
  carried: readonly OwedDecline[],
  handled: ReadonlySet<string>,
  removed: readonly { keyHash: string }[],
): { show: OwedDecline | null; drop: OwedDecline[] } {
  const drop: OwedDecline[] = [];
  for (const each of carried) {
    if (handled.has(each.keyHash)) continue;
    if (declineLanded(removed, each)) return { show: each, drop };
    drop.push(each);
  }
  return { show: null, drop };
}

/** The declines owed, kept on the phone, one write at a time. */
export class OwedDeclines {
  readonly #store: SecretText;
  #writes: Promise<unknown> = Promise.resolve();
  /**
   * Seen while the app runs, by account and key: not owed again until it
   * restarts, even where the phone couldn't write that down.
   */
  readonly #seenHere = new Set<string>();

  constructor(store: SecretText) {
    this.#store = store;
  }

  /**
   * What's kept. A store that can't be read throws, so a change never
   * writes over warnings it couldn't see; only none kept, or what doesn't
   * parse, is an empty list.
   */
  async #read(): Promise<Kept> {
    const text = await this.#store.read();
    if (!text) return [];
    try {
      const parsed = Kept.safeParse(JSON.parse(text));
      return parsed.success ? parsed.data : [];
    } catch {
      return [];
    }
  }

  /** Change the account's list, after any change before it; other accounts' stay as they are. */
  #change(account: DeclineAccount, change: (mine: OwedDecline[]) => OwedDecline[]) {
    const run = this.#writes.then(async () => {
      const all = await this.#read();
      const isMine = (each: Kept[number]) =>
        each.server === account.server && each.accountId === account.accountId;
      const mine = all.filter(isMine).map(({ id, keyHash }) => ({ id, keyHash }));
      const next = [
        ...all.filter((each) => !isMine(each)),
        ...change(mine).map((each) => ({ ...account, ...each })),
      ];
      await this.#store.write(JSON.stringify(next));
    });
    this.#writes = run.catch(() => {});
    return run;
  }

  /** The account's declines owed, oldest first; none seen while the app runs. Throws if the store can't be read. */
  async owed(account: DeclineAccount): Promise<OwedDecline[]> {
    await this.#writes;
    return (await this.#read())
      .filter((each) => each.server === account.server && each.accountId === account.accountId)
      .filter((each) => !this.#seenHere.has(seenKey(account, each.keyHash)))
      .map(({ id, keyHash }) => ({ id, keyHash }));
  }

  /** A decline about to go: its warnings are owed until `seen`. */
  note(account: DeclineAccount, decline: OwedDecline): Promise<void> {
    this.#seenHere.delete(seenKey(account, decline.keyHash));
    return this.#change(account, (mine) => [
      ...mine.filter((each) => each.keyHash !== decline.keyHash),
      decline,
    ]);
  }

  /**
   * Its warnings were seen, or nothing is owed for it. Not owed again while
   * the app runs even if the phone can't write it down; after a restart,
   * then, they are shown once more.
   */
  seen(account: DeclineAccount, decline: Pick<OwedDecline, 'keyHash'>): Promise<void> {
    this.#seenHere.add(seenKey(account, decline.keyHash));
    return this.#change(account, (mine) => mine.filter((each) => each.keyHash !== decline.keyHash));
  }
}

const seenKey = (account: DeclineAccount, keyHash: string) =>
  JSON.stringify([account.server, account.accountId, keyHash]);
