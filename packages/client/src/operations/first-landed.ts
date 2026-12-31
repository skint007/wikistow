import { PageId, RevisionId } from '@wikistow/contracts';
import { z } from 'zod';
import { decodeUtf8, utf8 } from '../encoding.ts';
import type { KeptItems, KeptSealer } from '../kept-store.ts';

// Which version of its waiting change each page made here lately was made
// with, beside the queue: an item of its own, as an app from before it reads
// entries strictly.
const FIRST = 'f';

const FirstsJson = z.record(
  PageId,
  z.object({
    /** The page's first draft, whose ID it had while it waited here too. */
    revisionId: RevisionId,
    /** The version of the page's change it was made with. */
    version: z.number(),
    at: z.number(),
  }),
);
type Firsts = z.output<typeof FirstsJson>;

// How long a tab may sleep without hearing that a page was made, and still be told so as it saves.
const KEPT_MS = 7 * 24 * 60 * 60 * 1000;

/** The name it is kept under, by `sealer`. */
export const firstLandedName = (sealer: Pick<KeptSealer, 'name'>) =>
  FIRST + sealer.name('queued first drafts');

/**
 * A page made on this device keeps its first draft's ID as the server makes
 * it. So a view that opened the page while it waited here, or saved into it,
 * builds on that ID whether or not it holds what another window typed before
 * the page was made, and the server takes its save either way (#1817). This
 * says which version of the change the page was made with, to every tab and
 * window, from the turn of the queue in which the change goes: before any of
 * them can find it gone.
 */
export class FirstLanded {
  readonly #items: KeptItems;
  readonly #sealer: KeptSealer;

  constructor(items: KeptItems, sealer: KeptSealer) {
    this.#items = items;
    this.#sealer = sealer;
  }

  // None where it doesn't open, as sealed under another key. One that can't be read for now throws.
  async #read(): Promise<Firsts> {
    const name = firstLandedName(this.#sealer);
    const sealed = await this.#items.read(name);
    const opened = sealed && this.#sealer.open(name, sealed);
    if (!opened) return {};
    try {
      return FirstsJson.parse(JSON.parse(decodeUtf8(opened, 'first drafts')));
    } catch {
      return {};
    }
  }

  /**
   * `pageId` was made with its change as it stood at `version`, as the draft
   * `revisionId`, which holds all of it: not one still waiting for its files.
   * Best effort: it never holds up what landed, nor drops what is noted of
   * other pages. Only from within `queueExclusive`.
   */
  async note(pageId: PageId, { revisionId, version }: { revisionId: RevisionId; version: number }) {
    const at = Date.now();
    try {
      const recent = Object.entries(await this.#read()).filter(([, first]) => {
        const age = at - first.at;
        return age >= 0 && age < KEPT_MS;
      });
      const firsts = { ...Object.fromEntries(recent), [pageId]: { revisionId, version, at } };
      const name = firstLandedName(this.#sealer);
      await this.#items.write(name, this.#sealer.seal(name, utf8(JSON.stringify(firsts))));
    } catch {
      // Not kept: a view that lacks what was typed isn't told so, as before.
    }
  }

  /**
   * Whether a view building on `basedOn`, which last saw version `seen` of
   * the page's change, lacks some of the text the page was made with. Null
   * for a view that saw no change here: it opened the draft itself. Not
   * known to where the note can't be read for now: a save then goes as it
   * would without one.
   */
  async lacks(pageId: PageId, basedOn: RevisionId, seen: number | null): Promise<boolean> {
    if (seen === null) return false;
    const first = (await this.#read().catch((): Firsts => ({})))[pageId];
    return first !== undefined && first.revisionId === basedOn && seen < first.version;
  }
}
