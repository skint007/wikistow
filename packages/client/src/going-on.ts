// Going on outside a live session once it is over for an app (ADR 0015
// decision 12, protocol section 5.10, **Putting typing back**): which draft
// the editor goes on from, and with what text. The web's draft view and the
// phone's editor both decide it here and apply what it says to their own
// saving, so neither keeps a copy of these rules. Outside the `live` entry,
// which loads Yjs: only its types are used here.

import type { RevisionId } from '@wikistow/contracts';
import { UNHELD_NAMESPACES } from './live/fold.ts';
import type { LiveParticipant, ParticipantState, PutBack } from './live/participant.ts';
import { addsOverlap, withinTime } from './merge/body.ts';
import { mergePayloads, resolve } from './merge/payload.ts';
import { revisePayload, type PagePayload } from './payload.ts';

type Extensions = PagePayload['extensions'];

/** What an editor holds of a page besides its extensions. */
export type GoingOnContent = Pick<PagePayload, 'title' | 'markdown' | 'attachments'>;

/** What `participant.settle()` says. */
export type Settled = Awaited<ReturnType<LiveParticipant['settle']>>;

/** The draft as the editor held it when it joined: what it goes back to having changed nothing. */
export type BeforeLive = {
  base: RevisionId;
  payload: PagePayload;
  content: GoingOnContent;
  extensions: Extensions;
};

/** `extensions` without those a session's document never holds, as edits made outside a session keep them. */
export const heldExtensions = (extensions: Extensions): Extensions =>
  Object.fromEntries(
    Object.entries(extensions).filter(([namespace]) => !UNHELD_NAMESPACES.has(namespace)),
  );

/**
 * `extensions`, the document's, as changes to `base`'s: each namespace
 * `base` has that they don't, but those the document never holds, is
 * deleted (`undefined`), as a change made outside a session deletes one.
 */
export function extensionsOver(base: Extensions, extensions: Extensions): Extensions {
  const changes: Record<string, unknown> = { ...extensions };
  for (const namespace of Object.keys(base)) {
    if (!UNHELD_NAMESPACES.has(namespace) && !Object.hasOwn(extensions, namespace)) {
      changes[namespace] = undefined;
    }
  }
  return changes as Extensions;
}

/**
 * `yours`, an edit of `base`, merged by block onto `current` (ADR 0013's
 * merge), the extensions a live document never holds aside; null where
 * they overlap, or the merge takes longer than a second.
 */
export function mergeByBlock(
  base: PagePayload,
  yours: PagePayload,
  current: PagePayload,
  {
    addsOverlap: adds = false,
  }: {
    /** Both sides adding at one place overlaps, as when putting typing back: never both kept. */
    addsOverlap?: boolean;
  } = {},
): PagePayload | null {
  const strip = (payload: PagePayload) => ({
    ...payload,
    extensions: heldExtensions(payload.extensions),
  });
  try {
    const resolved = withinTime(1_000, () => {
      const run = () => mergePayloads(strip(base), strip(yours), strip(current));
      const merge = adds ? addsOverlap(run) : run();
      if (merge.overlaps.length > 0) return { ok: false, merge } as const;
      return resolve(merge, {}, { review: false });
    });
    return resolved.ok ? resolved.payload : null;
  } catch {
    return null;
  }
}

/**
 * What going on outside a session asks of the editor that was in it. Its
 * text was taken from the document as the session was over, and the
 * editor's last edit read: `typedSince` says whether the person typed
 * since, read afresh each time it is asked.
 */
export type GoingOnPorts<W> = {
  /** Whether the person typed in the editor since its text was taken from the document, read afresh. */
  typedSince(): boolean | Promise<boolean>;
  /**
   * The same as `typedSince` once the session has settled, without reading
   * the editor afresh: only what it has said. The web's view takes a change
   * kept or put in that the head holds as gone before it reads the editor
   * again. By default, `typedSince`.
   */
  changedSince?(): boolean;
  /** The editor's text as `typedSince` last read it, and its extensions. */
  typed(): { content: GoingOnContent; extensions: Extensions };
  /** The draft as the editor held it on joining, taken: asked once. */
  before(): BeforeLive | null;
  /**
   * Nothing of the person's is in the session: a change kept here or put
   * in, waiting for the page, that the editor goes on from instead (the
   * web's offline queue). None where the app keeps none.
   */
  waiting?(): W | null | Promise<W | null>;
  /** The session's drafts, and what putting typing back takes, kept from here on (null after a `saveOver`). */
  leftWith?(left: { drafts: readonly RevisionId[]; putBack: PutBack | null }): void;
  /** The base typing is put back from, as kept now; by default the `putBack().outside` it left with. */
  putBackBase?(): PagePayload | null;
  /**
   * Its join went and it may join again: keep what the session didn't take
   * on this device, for the next join to put back (ADR 0015 decision 10).
   * Whether it is kept. None where the app joins only on opening.
   */
  keepForRejoin?(settled: Settled): Promise<boolean>;
  /**
   * Take in where it goes on, at once: called in the same turn as the last
   * read of the editor it was decided on, so nothing the editor says in
   * between (a file's link going in) is put over by an older text.
   */
  wentOn?(going: GoingOn<W>): void;
};

/** Where the editor goes on from, outside the session, and with what. */
export type GoingOn<W> =
  /** Nothing of the person's: back to the latest session draft its document holds, or the draft as it opened. */
  | {
      kind: 'back';
      base: RevisionId;
      payload: PagePayload;
      content: GoingOnContent;
      extensions: Extensions;
    }
  /** Nothing of the person's: on from the change waiting here (`waiting`). */
  | { kind: 'waiting'; waiting: W }
  /** Kept on the device for the next join (`keepForRejoin`). */
  | { kind: 'kept' }
  /**
   * The person's typing, put back by block onto `head`, overlaps there,
   * or the base may count another's text as theirs: **Merge…** with
   * `head` from `base`, the latest draft it compared, `ours` the text.
   */
  | {
      kind: 'overlap';
      base: RevisionId;
      /** The payload the person's typing is put back from, which **Merge…** takes as its base. */
      basePayload: PagePayload;
      head: { revisionId: RevisionId; payload: PagePayload };
      ours: PagePayload;
    }
  /** The person's typing, put back by block onto `head`: `merged`, the same as the head's if `same`. */
  | {
      kind: 'putBack';
      head: { revisionId: RevisionId; payload: PagePayload };
      merged: PagePayload;
      same: boolean;
    }
  /**
   * Its document may hold text nobody typed, and the head couldn't be
   * read: from the draft it joined from, held for **Merge…** with
   * `theirs`, never saved over a draft unasked.
   */
  | {
      kind: 'review';
      before: BeforeLive;
      theirs: RevisionId | null;
      /**
       * The payload the person's typing would be put back from, holding what
       * others typed that this app took in: **Merge…**'s base, where there is one.
       */
      basePayload: PagePayload | null;
    }
  /**
   * On from `base` (none: as it was), with the document's payload as its
   * text unless the person typed since (`document`, null then), saved
   * there unless `save` is false, as when the head holds it all. A base
   * whose payload is null is a `saveOver` draft the app couldn't read: its
   * payload is the one the editor holds as its base.
   */
  | {
      kind: 'onward';
      base: { revisionId: RevisionId; payload: PagePayload | null } | null;
      document: PagePayload | null;
      save: boolean;
      /**
       * The payload the person's typing would be put back from, for a
       * **Merge…** its save may meet: none after a `saveOver`, which saves
       * over that draft whole.
       */
      basePayload: PagePayload | null;
    };

/**
 * Go on from what `participant`'s session held, as a writer outside it,
 * once it ended, stopped or was left (`state`): saved first on the head at
 * an end, unless that holds it (`settle`); then back to what it opened if
 * nothing of the person's is in it; else kept for the next join; else the
 * person's own typing put back by block onto the head, where the document
 * doesn't hold it or may hold text nobody typed; else held for **Merge…**
 * when the head couldn't be read; else on from the draft `settle` says,
 * saved there unless the head holds it.
 */
export async function goOnOutside<W>(
  participant: LiveParticipant,
  state: ParticipantState,
  ports: GoingOnPorts<W>,
): Promise<GoingOn<W>> {
  // Whether the person typed since, at once where the editor says at once:
  // no turn between that read and taking in what it decides.
  const typedSince = (): boolean | Promise<boolean> => ports.typedSince();
  const done = (going: GoingOn<W>): GoingOn<W> => {
    ports.wentOn?.(going);
    return going;
  };
  // At an end, its own document is saved on the head unless that holds it.
  const settled = await participant.settle({ save: state.kind !== 'stopped' });
  let asked = ports.changedSince ? ports.changedSince() : typedSince();
  let typed = typeof asked === 'boolean' ? asked : await asked;
  const before = ports.before();
  const saveOver = state.kind === 'stopped' ? state.saveOver : null;
  const head = settled.atHead ? settled.base : null;
  if (!settled.mine && !typed && !saveOver && (head || before)) {
    // Nothing of the person's is in it: the latest session draft its
    // document holds, or else the draft as it opened. Others' typing not
    // saved yet is theirs to save.
    const back: BeforeLive | null = head
      ? {
          base: head.revisionId,
          payload: head.payload,
          content: {
            title: head.payload.title,
            markdown: head.payload.markdown,
            attachments: head.payload.attachments,
          },
          extensions: {},
        }
      : before;
    // A change kept or put in that the head holds goes; one it doesn't is
    // still the person's, waiting here, which the editor goes on from.
    const found = ports.waiting ? ports.waiting() : null;
    const waiting = found instanceof Promise ? await found : found;
    // Typed while that was read: the person's text goes on as below.
    asked = typedSince();
    typed = typeof asked === 'boolean' ? asked : await asked;
    if (!typed && waiting !== null) return done({ kind: 'waiting', waiting });
    if (back && !typed) return done({ kind: 'back', ...back });
  }
  // What putting the person's typing back takes. Saved over a draft that
  // differed, it joins afresh: nothing to put back.
  const putBack = participant.putBack();
  ports.leftWith?.({ drafts: participant.sessionDrafts(), putBack: saveOver ? null : putBack });
  const outside = putBack.outside && putBack.ours && !saveOver ? putBack.outside : null;
  if (
    state.kind === 'stopped' &&
    state.rejoin &&
    !saveOver &&
    settled.mine &&
    !settled.provisional &&
    ports.keepForRejoin
  ) {
    // Its join went, as offline: what the session didn't take waits on this
    // device, held back, and goes in when it joins again (ADR 0015 decision
    // 10), never as a save from outside the session meanwhile.
    if (await ports.keepForRejoin(settled)) return done({ kind: 'kept' });
  }
  if (!saveOver && !(settled.atHead && !settled.provisional)) {
    // Its document doesn't hold the head, or may hold text nobody typed:
    // never saved over a draft. Only the person's own typing goes back,
    // merged by block onto the head. From a base that may count another's
    // text as the person's (#1100), never merged on its own: Merge… instead.
    const base = ports.putBackBase ? ports.putBackBase() : outside;
    const document = settled.payload;
    if (base && document) {
      const head = await participant.headDraft();
      if (head) {
        // The person's: the document, and what they typed in the editor
        // since it left, read again now, as they may have typed while the
        // head was read.
        let ours = document;
        asked = typedSince();
        if (typeof asked === 'boolean' ? asked : await asked) {
          const { content, extensions } = ports.typed();
          ours = revisePayload(
            { kind: 'current', payload: document },
            { ...content, extensions: extensionsOver(document.extensions, extensions) },
          );
        }
        const merged = putBack.uncertain
          ? null
          : mergeByBlock(base, ours, head.payload, { addsOverlap: true });
        if (!merged) {
          return done({
            kind: 'overlap',
            base: participant.status().checked,
            basePayload: base,
            head,
            ours,
          });
        }
        // Nothing of the person's that the head lacks: nothing to save.
        const same =
          merged.title === head.payload.title &&
          merged.markdown === head.payload.markdown &&
          JSON.stringify(merged.attachments) === JSON.stringify(head.payload.attachments) &&
          JSON.stringify(heldExtensions(merged.extensions)) ===
            JSON.stringify(heldExtensions(head.payload.extensions));
        return done({ kind: 'putBack', head, merged, same });
      }
    }
  }
  if (settled.provisional && before) {
    // The head couldn't be read: a document that may hold text nobody
    // typed is never saved over a draft unasked. The person chooses, with
    // Merge…, from the base kept beside it.
    return done({
      kind: 'review',
      before,
      theirs: settled.base?.revisionId ?? participant.status().head,
      basePayload: ports.putBackBase ? ports.putBackBase() : outside,
    });
  }
  const base = saveOver
    ? { revisionId: saveOver, payload: settled.base?.payload ?? null }
    : settled.base;
  // Read again: a keep or the head read above may have waited on the device or the server.
  asked = typedSince();
  typed = typeof asked === 'boolean' ? asked : await asked;
  return done({
    kind: 'onward',
    base,
    document: settled.payload && !typed ? settled.payload : null,
    save: !settled.saved || !!saveOver || typed,
    basePayload: saveOver ? null : ports.putBackBase ? ports.putBackBase() : outside,
  });
}
