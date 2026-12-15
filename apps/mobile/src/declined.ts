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

/** The declines owed, kept on the phone, one write at a time. */
export class OwedDeclines {
  readonly #store: SecretText;
  #writes: Promise<unknown> = Promise.resolve();

  constructor(store: SecretText) {
    this.#store = store;
  }

  async #read(): Promise<Kept> {
    const text = await this.#store.read().catch(() => null);
    if (!text) return [];
    try {
      const parsed = Kept.safeParse(JSON.parse(text));
      return parsed.success ? parsed.data : [];
    } catch {
      return [];
    }
  }

  /** Change the list, after any change before it: another account's are dropped. */
  #change(account: DeclineAccount, change: (mine: OwedDecline[]) => OwedDecline[]) {
    const run = this.#writes.then(async () => {
      const all = await this.#read();
      const mine = all
        .filter((each) => each.server === account.server && each.accountId === account.accountId)
        .map(({ id, keyHash }) => ({ id, keyHash }));
      const next = change(mine).map((each) => ({ ...account, ...each }));
      await this.#store.write(JSON.stringify(next));
    });
    this.#writes = run.catch(() => {});
    return run;
  }

  /** The account's declines owed, oldest first. */
  async owed(account: DeclineAccount): Promise<OwedDecline[]> {
    await this.#writes;
    return (await this.#read())
      .filter((each) => each.server === account.server && each.accountId === account.accountId)
      .map(({ id, keyHash }) => ({ id, keyHash }));
  }

  /** A decline about to go: its warnings are owed until `seen`. */
  note(account: DeclineAccount, decline: OwedDecline): Promise<void> {
    return this.#change(account, (mine) => [
      ...mine.filter((each) => each.keyHash !== decline.keyHash),
      decline,
    ]);
  }

  /** Its warnings were seen, or nothing is owed for it. */
  seen(account: DeclineAccount, decline: Pick<OwedDecline, 'keyHash'>): Promise<void> {
    return this.#change(account, (mine) => mine.filter((each) => each.keyHash !== decline.keyHash));
  }
}
