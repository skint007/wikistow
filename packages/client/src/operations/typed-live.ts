import { JoinId, LiveSessionId, PageId, RevisionId } from '@wikistow/contracts';
import { z } from 'zod';
import { decodeUtf8, hash, utf8 } from '../encoding.ts';
import type { KeptItems, KeptSealer } from '../kept-store.ts';
import { parsePayload, type PagePayload } from '../payload.ts';

// What a live session may have taken of changes typed in it, beside the
// queue: an item of its own, as an app from before it reads entries strictly.
const TYPED = 't';

/** A text both a live session and a change typed in it hold, once the session has its join's messages up to `seq`. */
export type Served = { seq: number; base: PagePayload };

const Base = z.json().transform((json, ctx): PagePayload => {
  try {
    const opened = parsePayload(json);
    if (opened.kind === 'current') return opened.payload;
  } catch {
    // Reported below.
  }
  ctx.addIssue({ code: 'custom', message: 'Not a payload this app reads' });
  return z.NEVER;
});

const mark = {
  sessionId: LiveSessionId,
  joinId: JoinId,
  baseSeq: z.number().int().nonnegative(),
  seq: z.number().int().nonnegative().nullable(),
};
const TypedJson = z.record(
  PageId,
  z.object({
    ...mark,
    /** The version of the page's change as it was kept. */
    version: z.number().int(),
    /** The hash of the text kept then (`hashOf`), which the bases hold no more than. */
    typed: z.string(),
    served: z.array(z.object({ seq: z.number().int().positive(), base: Base })),
    /** The draft that change landed as. */
    landed: RevisionId.nullable(),
    at: z.number(),
  }),
);
type Typed = z.output<typeof TypedJson>;

// Which text the bases were kept beside: the same version can be made again
// with an older text, where the app went between the two writes of a keep.
const hashOf = ({ title, markdown }: PagePayload) => hash(utf8(JSON.stringify([title, markdown])));

// A session nobody is in lasts a minute, and one a day on has long had its draft folded in.
const KEPT_MS = 24 * 60 * 60 * 1000;
// Whole texts: only the latest few pages'.
const MOST_PAGES = 4;

// Without those kept longer ago than that, which the next write takes off the device.
const recent = (typed: Typed): Typed => {
  const now = Date.now();
  return Object.fromEntries(
    Object.entries(typed).filter(([, { at }]) => now - at >= 0 && now - at < KEPT_MS),
  );
};

/** The name it is kept under, by `sealer`. */
export const typedLiveName = (sealer: Pick<KeptSealer, 'name'>) =>
  TYPED + sealer.name('queued typed live');

/** As much of a page's entry as says what was kept beside it. */
type Entry = {
  id: PageId;
  version: number;
  live?:
    | ({ putIn: unknown; typed: PagePayload } & {
        [name in keyof typeof mark]: z.output<(typeof mark)[name]>;
      })
    | null
    | undefined;
};

/**
 * Typing a live session took that no draft holds is in the session and in
 * the change kept of it alike, once the connection drops in mid-sentence.
 * Merged from the last draft, the person's own words then count as added by
 * both (#1988). Which of its messages the session took isn't known as the
 * change is kept, as the last request may have got no answer. But only one
 * is ever on its way, so there are two states at most, and the base for each
 * is kept here, on the device that typed: for putting the change back into
 * the session, and, once the change was sent, for folding in the draft it
 * became. None kept, or not one for what the session turns out to hold,
 * and the person is asked, as before.
 */
export class TypedLive {
  readonly #items: KeptItems;
  readonly #sealer: KeptSealer;

  constructor(items: KeptItems, sealer: KeptSealer) {
    this.#items = items;
    this.#sealer = sealer;
  }

  #name = () => typedLiveName(this.#sealer);

  // None where it can't be read, for now or for good: the person is asked then.
  async #read(): Promise<Typed> {
    try {
      const sealed = await this.#items.read(this.#name());
      const opened = sealed && this.#sealer.open(this.#name(), sealed);
      if (!opened) return {};
      return recent(TypedJson.parse(JSON.parse(decodeUtf8(opened, 'typed live'))));
    } catch {
      return {};
    }
  }

  // Best effort: it never holds up keeping or sending a change.
  async #write(typed: Typed) {
    const latest = Object.entries(recent(typed))
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, MOST_PAGES);
    try {
      const plaintext = utf8(JSON.stringify(Object.fromEntries(latest)));
      await this.#items.write(this.#name(), this.#sealer.seal(this.#name(), plaintext));
    } catch {
      // Not kept: the person is asked.
    }
  }

  /**
   * `entry` was kept, `served` beside it: after it, so the person's own text
   * comes first on a device short of room. Only from within `queueExclusive`.
   */
  async keep({ id, version, live }: Entry, served: readonly Served[]) {
    const typed = await this.#read();
    const { [id]: before, ...others } = typed;
    if (!live || served.length === 0) {
      if (before) await this.#write(others);
      return;
    }
    const { sessionId, joinId, baseSeq, seq } = live;
    const which = { sessionId, joinId, baseSeq, seq, version, typed: hashOf(live.typed) };
    await this.#write({
      ...others,
      [id]: { ...which, served: [...served], landed: null, at: Date.now() },
    });
  }

  // What was kept beside `entry`, if its text still grows from that.
  #beside(typed: Typed, { id, version, live }: Entry) {
    const its = typed[id];
    const same =
      its &&
      live &&
      !live.putIn &&
      its.version <= version &&
      its.sessionId === live.sessionId &&
      its.joinId === live.joinId &&
      its.baseSeq === live.baseSeq &&
      its.seq === live.seq &&
      its.typed === hashOf(live.typed);
    return same ? its : null;
  }

  /** The bases kept beside `entry`. */
  async servedOf(entry: Entry): Promise<readonly Served[]> {
    return this.#beside(await this.#read(), entry)?.served ?? [];
  }

  /** `entry`, as it stood at `version`, landed as the draft `revisionId`. Only from within `queueExclusive`. */
  async landed(entry: Entry, version: number, revisionId: RevisionId) {
    if (!entry.live) return;
    const typed = await this.#read();
    const its = this.#beside(typed, { ...entry, version });
    if (!its) return;
    await this.#write({ ...typed, [entry.id]: { ...its, landed: revisionId, at: Date.now() } });
  }

  /** The join the draft `revisionId` of `pageId` was typed in, and the bases, if it was sent from here. */
  async ofDraft(pageId: PageId, revisionId: RevisionId): Promise<TypedFrom | null> {
    const its = (await this.#read())[pageId];
    if (!its || its.landed !== revisionId) return null;
    const { sessionId, joinId, served } = its;
    return { sessionId, joinId, served };
  }
}

/** Where a draft sent from this device was typed, and the texts its session may share with it. */
export type TypedFrom = { sessionId: LiveSessionId; joinId: JoinId; served: readonly Served[] };
