// What a device keeps and couldn't read as it was to be sealed again under
// the person's new keys (protocol section 4.6): since when, and at how many
// unlocks, so an item that can never be read stops being waited for (#1596,
// #1613), and one held for a moment, as by a backup or a virus scan, never is.
import { z } from 'zod';
import { decodeUtf8, utf8 } from './encoding.ts';
import type { KeptItems, KeptSealer } from './kept-store.ts';

const UnreadJson = z.record(
  z.string(),
  z.strictObject({
    since: z.number(),
    /** When it was last counted. */
    last: z.number(),
    tries: z.number().int(),
  }),
);
type Unread = z.output<typeof UnreadJson>;

// Unreadable for good: counted this many times, the first this long before
// now. A program holding a file lets go of it well within a day, and one
// failure long after another says nothing of the time between.
const TRIES = 3;
const FOR_MS = 24 * 60 * 60 * 1000;
// Counted once in this long, so tabs or windows unlocking together, or one
// unlocked again at once, count as one, whichever asked the server first.
const APART_MS = 60 * 60 * 1000;

/**
 * The items one run couldn't read, counted over those before it, in a note
 * of its own beside what it counts (`what`). `take` comes before the run
 * reads any of them: it takes the note away, so the count goes on in memory,
 * and is kept again only by a run that couldn't read one once more (`raise`).
 * So none outlasts a run that may have read it, whatever happens to that run (#1717).
 */
export class UnreadCount {
  readonly #items: KeptItems;
  readonly #sealer: KeptSealer;
  readonly #name: string;
  readonly #seen: Unread;

  private constructor(items: KeptItems, sealer: KeptSealer, name: string, seen: Unread) {
    this.#items = items;
    this.#sealer = sealer;
    this.#name = name;
    this.#seen = seen;
  }

  /**
   * `listed` is what `items` holds, and `prefix` what the note's name starts
   * with there. A note that can't be removed, as while another program holds
   * it, is marked void beside it, for as long as it stays, and counts for
   * nothing, as one that can't be read or is damaged does. Where it can't be
   * marked either, this fails, and the run counts neither way.
   */
  static async take(
    items: KeptItems,
    sealer: KeptSealer,
    what: string,
    { listed, prefix = '' }: { listed: ReadonlySet<string>; prefix?: string },
  ): Promise<UnreadCount> {
    const [name, voided] = [prefix + sealer.name(what), prefix + sealer.name(`${what} void`)];
    // In the same step as the names, so it throws where the keys were wiped by
    // then: by wrong names the note would be missed, and outlast this run (#1693).
    const empty = sealer.seal(voided, utf8('{}'));
    const from = (seen: Unread) => new UnreadCount(items, sealer, name, seen);
    let opened: Uint8Array | null = null;
    if (listed.has(name)) {
      const sealed = await items.read(name).catch(() => null);
      try {
        await items.remove([name]);
      } catch {
        if (!listed.has(voided)) await items.write(voided, empty);
        return from({});
      }
      opened = sealed && sealer.open(name, sealed);
    }
    if (listed.has(voided)) {
      // One left only voids the next count too.
      await items.remove([voided]).catch(() => {});
      return from({});
    }
    try {
      return from(opened ? UnreadJson.parse(JSON.parse(decodeUtf8(opened, what))) : {});
    } catch {
      return from({});
    }
  }

  /**
   * Whether all of `names`, which this run couldn't read, can't be read for
   * good. Each is tried once more first (`reads`): one that reads now was
   * held for a moment, and counts from the start again. The rest are noted
   * for the runs to come, before the caller lets go of any, so a run cut
   * short goes on where it was. With `stops` false, as where the session
   * opens all the same and may read them itself, they are noted only once
   * they can't be read for good: no count outlasts such a session. `now` is
   * the server's time: a device's clock may be wrong by days, and an item
   * held for an hour would then be given up. Null where that isn't known:
   * what was counted stays as it was, and nothing is given up. One noted by
   * a clock set back since starts afresh.
   */
  async raise(
    names: readonly string[],
    {
      now,
      reads,
      stops = true,
    }: { now: number | null; reads: (name: string) => Promise<unknown>; stops?: boolean },
  ): Promise<boolean> {
    const unread: Unread = {};
    for (const name of names) {
      const read = await reads(name).then(
        () => true,
        () => false,
      );
      if (read) continue;
      const before = this.#seen[name];
      if (now === null) {
        if (before) unread[name] = before;
      } else if (!before || before.last - now >= APART_MS) {
        unread[name] = { since: now, last: now, tries: 1 };
      } else if (now - before.last < APART_MS) unread[name] = before;
      else unread[name] = { since: before.since, last: now, tries: before.tries + 1 };
    }
    const counts = Object.values(unread);
    if (counts.length === 0) return false;
    const forGood =
      now !== null &&
      counts.length === names.length &&
      counts.every(({ since, tries }) => tries >= TRIES && now - since >= FOR_MS);
    if (!stops && !forGood) return false;
    // Best effort: one not kept only counts from the start again.
    const sealed = this.#sealer.seal(this.#name, utf8(JSON.stringify(unread)));
    await this.#items.write(this.#name, sealed).catch(() => {});
    return forGood;
  }

  /** Once what was counted is gone from the device. Best effort: `take` drops one left. */
  async forget(): Promise<void> {
    await this.#items.remove([this.#name]).catch(() => {});
  }
}
