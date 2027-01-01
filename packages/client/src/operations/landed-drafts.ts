import { PageId, RevisionId, SpaceId } from '@wikistow/contracts';
import { z } from 'zod';
import { decodeUtf8, utf8 } from '../encoding.ts';
import { inTurn, listOrFail, type KeptItems, type KeptSealer } from '../kept-store.ts';
import type { PageRef } from './pages.ts';

/** What each is named after, beside its page's own tag, for any session to know it by. */
export const LANDED_PREFIX = 'landed-';
/** What the item of a page's is named for, under `LANDED_PREFIX`. */
export const landedItem = (pageId: PageId) => `landed ${pageId}`;

const LandedJson = z.strictObject({
  spaceId: SpaceId,
  pageId: PageId,
  id: RevisionId,
  /** The drafts it goes on from through this device's own saves alone, each saved on the one before it. */
  older: z.array(RevisionId),
  /** The version itself, as the keeper keeps one (`KeptContent`). */
  version: z.unknown(),
});
export type LandedDraft = z.output<typeof LandedJson>;
type Known = Map<PageId, Pick<LandedDraft, 'id' | 'older'>>;

/**
 * The draft of each page this device saved last, kept as the server took it
 * (#1868): the keeper follows a save a little later, and an app loaded again
 * offline before it did would show the page's text from before that save.
 * One item for each page, beside what the keeper writes and never named by
 * its index, so it waits for no turn of the keeper's.
 *
 * It rests on what the server does: it takes a draft only on top of the
 * page's head, and no head goes back to an earlier ID. So `older` are older
 * than it, and it stands in for one of those alone. Once the server names any
 * other head, which may be someone else's newer draft, it is let go of: the
 * page is then shown, and a conflict told, by what the keeper kept. First
 * `letGo` is given it, for the version to stay where a change waiting here is
 * based on it, as the server may let go of it too (#1975).
 */
export class LandedDrafts {
  readonly #items: KeptItems;
  readonly #sealer: KeptSealer;
  readonly #letGo: (landed: LandedDraft) => Promise<void>;
  // Reads and writes in the order asked, so what the server named after a
  // save landed is never overtaken by the write of that save.
  readonly #turn = inTurn();
  // Those this session knows of: what a tree's answer or a list asks of many
  // pages goes by these, never by a read for each.
  #known: Known = new Map();
  // Pages the server named another head of, whose item couldn't be let go of
  // for now, with which draft that was, or null if it couldn't be read: that
  // one counts as none. Another tab may have put a newer one in its place.
  readonly #over = new Map<PageId, RevisionId | null>();
  #closed = false;

  constructor(items: KeptItems, sealer: KeptSealer, letGo: (landed: LandedDraft) => Promise<void>) {
    this.#items = items;
    this.#sealer = sealer;
    this.#letGo = letGo;
  }

  #name = (pageId: PageId) => LANDED_PREFIX + this.#sealer.name(landedItem(pageId));

  // The item under `name`; null if there is none, or it doesn't open or isn't one.
  async #open(name: string): Promise<LandedDraft | null> {
    const sealed = await this.#items.read(name);
    const plaintext = sealed && this.#sealer.open(name, sealed);
    if (!plaintext) return null;
    try {
      return LandedJson.parse(JSON.parse(decodeUtf8(plaintext, 'kept item')));
    } catch {
      return null;
    }
  }

  async #read(pageId: PageId): Promise<LandedDraft | null> {
    const found = await this.#open(this.#name(pageId));
    const landed = found && !this.#isOver(found) ? found : null;
    if (landed) this.#known.set(pageId, { id: landed.id, older: landed.older });
    else this.#known.delete(pageId);
    return landed;
  }

  // Whether `landed` is the one its page was to let go of.
  #isOver({ pageId, id }: LandedDraft): boolean {
    const over = this.#over.get(pageId);
    return over !== undefined && (over === null || over === id);
  }

  // One that can't be read or written for now is as none: the page is shown as the keeper kept it.
  #inTurn<T>(work: () => Promise<T>): Promise<T | null> {
    return this.#turn(async () => (this.#closed ? null : work())).catch(() => null);
  }

  /** Learn which there are, as what's kept is read, listed in turn with their writes. */
  async load(): Promise<void> {
    await this.#inTurn(async () => {
      const known: Known = new Map();
      for (const { name } of await this.#items.list()) {
        if (!name.startsWith(LANDED_PREFIX)) continue;
        const landed = await this.#open(name).catch(() => null);
        if (landed && !this.#isOver(landed)) {
          known.set(landed.pageId, { id: landed.id, older: landed.older });
        }
      }
      this.#known = known;
    });
  }

  /** The server took `id`, a draft of `page`, on top of `basedOn`: once this ends, it is kept. */
  async keep(
    { spaceId, pageId }: PageRef,
    { id, basedOn, version }: { id: RevisionId; basedOn: RevisionId; version: unknown },
  ): Promise<void> {
    await this.#inTurn(async () => {
      // On top of another of its own, all that one goes on from is older too.
      const before = await this.#read(pageId).catch(() => null);
      // Another tab saved on top of this one, and was answered first.
      if (before?.older.includes(id)) return;
      const older = [...(before?.id === basedOn ? before.older : []), basedOn];
      const name = this.#name(pageId);
      // The one whose place it takes, also one to let go of that couldn't be for now. Where its
      // version can't be kept, as on a full device, this save is still.
      const there = await this.#open(name).catch(() => null);
      if (there && there.id !== id) await this.#letGo(there).catch(() => {});
      const landed = { spaceId, pageId, id, older, version };
      // Named and sealed at once, as a lock wipes the keys.
      const sealed = this.#sealer.seal(name, utf8(JSON.stringify(landed)));
      if (this.#closed) return;
      await this.#items.write(name, sealed);
      this.#known.set(pageId, { id: landed.id, older: landed.older });
      this.#over.delete(pageId);
    });
  }

  /**
   * The server named `head` as the page's: one that isn't the draft kept
   * here, nor older, may be newer, and that draft goes. With `listed`, one
   * of many in an answer, so only those known of are looked at.
   */
  heard(pageId: PageId, head: RevisionId, { listed = false }: { listed?: boolean } = {}): void {
    if (this.#closed || (listed && !this.#known.has(pageId))) return;
    void this.#inTurn(async () => {
      const covers = (landed: Pick<LandedDraft, 'id' | 'older'>) =>
        landed.id === head || landed.older.includes(head);
      // A live session names its head with each line: read again only where it may matter.
      const known = this.#known.get(pageId);
      if (known && covers(known)) return;
      const before = this.#over.get(pageId);
      // Counted as none until it is known to be, or is gone.
      if (before === undefined) this.#over.set(pageId, known?.id ?? null);
      const name = this.#name(pageId);
      const landed = await this.#open(name);
      if (landed) {
        const over = before !== undefined && this.#isOver(landed);
        if (over || !covers(landed)) {
          this.#over.set(pageId, landed.id);
          this.#known.delete(pageId);
          await this.#letGo(landed);
          if (this.#closed) return;
          await this.#items.remove([name]);
        }
      } else if (known || before !== undefined) {
        // Missing may be a read that failed, as some stores answer it: gone once it isn't listed.
        const listed = await listOrFail(this.#items);
        if (listed.some((item) => item.name === name)) return;
        this.#known.delete(pageId);
      }
      this.#over.delete(pageId);
    });
  }

  /** Whether this session knows of one for `pageId`. */
  has(pageId: PageId): boolean {
    return this.#known.has(pageId);
  }

  /** Whether this session knows `revisionId` to be one. */
  holds(revisionId: RevisionId): boolean {
    return [...this.#known.values()].some(({ id }) => id === revisionId);
  }

  /** The page's, or null if there is none, or it can't be read for now. */
  of(pageId: PageId): Promise<LandedDraft | null> {
    return this.#inTurn(() => this.#read(pageId));
  }

  /**
   * The draft that `draft`, one the page's goes on from, was saved on, which
   * its `older` says, each on the one before it. Undefined where that isn't
   * known, as for the first of them.
   */
  async basedOn({ spaceId, pageId }: PageRef, draft: RevisionId): Promise<RevisionId | undefined> {
    const landed = await this.of(pageId);
    if (landed?.spaceId !== spaceId) return undefined;
    return landed.older[landed.older.indexOf(draft) - 1];
  }

  /**
   * Let go of those of the items `names` that stand in for nothing: the page
   * isn't `listed` with a draft older than it any more, as once the keeper
   * followed, or it is sealed under another key. One that can't be read for
   * now stays.
   */
  async collect(
    names: readonly string[],
    listed: (page: PageRef) => RevisionId | null | undefined,
  ): Promise<void> {
    await this.#inTurn(async () => {
      for (const name of names) {
        if (!name.startsWith(LANDED_PREFIX) || this.#closed) continue;
        let landed: LandedDraft | null;
        try {
          landed = await this.#open(name);
        } catch {
          continue;
        }
        const head = landed && !this.#isOver(landed) && listed(landed);
        if (landed && head && landed.older.includes(head)) continue;
        try {
          if (landed) await this.#letGo(landed);
        } catch {
          continue;
        }
        if (this.#closed) return;
        await this.#items.remove([name]);
        if (!landed) continue;
        this.#known.delete(landed.pageId);
        this.#over.delete(landed.pageId);
      }
    });
  }

  /** Let go of every one, as once the server was restored from a backup, whose heads went back. */
  async clear(): Promise<void> {
    await this.#inTurn(async () => {
      const listed = (await this.#items.list()).map((item) => item.name);
      const names = listed.filter((name) => name.startsWith(LANDED_PREFIX));
      this.#known.clear();
      for (const name of names) {
        // The server may not have it any more. One that can't be kept, as once the vault locks,
        // goes all the same: left here, its page would show it as the newest from then on.
        const landed = await this.#open(name).catch(() => null);
        if (landed) await this.#letGo(landed).catch(() => {});
      }
      await this.#items.remove(names);
    });
  }

  close(): void {
    this.#closed = true;
    this.#known.clear();
  }
}
