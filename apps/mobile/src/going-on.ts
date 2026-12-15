// Going on outside a page's live session once it is over for the phone
// (ADR 0015 decision 12, #1253), as the web's draft view goes on: the
// client library decides which draft the editor goes on from and with what
// (`goOnOutside`), and this applies it to the phone's own saving
// (`EditSession.goOn`). The phone joins only on opening and keeps nothing
// for a next join, so it has none of the web's waiting-change or rejoin steps.
import type { AttachmentRef, PageId, PagePayload, RevisionId } from '@wikistow/client';
import type { goOnOutside, extensionsOver, heldExtensions } from '@wikistow/client';
import type { LiveParticipant, ParticipantState } from '@wikistow/client/live';
import type { EditBase, EditLibrary, EditSession } from './editing.ts';

/** The client library's calls going on outside a session makes. */
export interface GoingOnLibrary {
  goOnOutside: typeof goOnOutside;
  heldExtensions: typeof heldExtensions;
  extensionsOver: typeof extensionsOver;
}

export type GoingOnPhone = {
  library: GoingOnLibrary & Pick<EditLibrary, 'revisePayload'>;
  /** The editing session, waiting while the phone was in the session. */
  editing: EditSession;
  /** The draft the session was joined from. */
  before: EditBase | null;
  /** Show this text in the editor instead of what it holds, with the files it lists. */
  replace(markdown: string, attachments: readonly AttachmentRef[]): void;
  /** Picks for links the session never saved, against the table of the draft it goes on from. */
  picks(base: PagePayload | null): Iterable<readonly [string, string]>;
};

/**
 * What the session left the editor with, taken once as it was over for the
 * phone, held: nothing read later decides anything.
 */
export type HandedOver = {
  /** The document as the session was over, which stays so; null if it held a value it refused. */
  document: PagePayload | null;
  /** The editor's text then, its last edit said; null if neither it nor the app can tell. */
  text: string | null;
};

/**
 * Go on outside `participant`'s session, over for the phone as `state`
 * says, from what it left the editor with (`handed`): from the draft the
 * client library says, with its text, saved there unless the head holds it
 * all, or held for **Merge…** where the person's typing overlaps the head
 * or the document may hold text nobody typed.
 */
export async function goOnFromSession(
  participant: LiveParticipant,
  state: ParticipantState,
  handed: HandedOver,
  phone: GoingOnPhone,
): Promise<void> {
  const { library, editing } = phone;
  // The document as the session was over: what the editor shows, and its
  // title, files and data, which the editor doesn't hold apart.
  const { document } = handed;
  const from = document ?? phone.before?.payload ?? null;
  const taken = document?.markdown ?? null;
  // The editor's text as it was handed over, else the document's.
  const text = handed.text ?? taken;
  // Typed since the document had it: the editor is held, so this stays.
  const typedSince = () => text !== taken;
  const going = await library.goOnOutside(participant, state, {
    typedSince,
    typed: () => ({
      content: {
        title: from?.title ?? '',
        markdown: text ?? from?.markdown ?? '',
        attachments: from?.attachments ?? [],
      },
      extensions: library.heldExtensions(from?.extensions ?? {}),
    }),
    before: () => {
      const before = phone.before;
      if (!before) return null;
      const { title, markdown, attachments } = before.payload;
      return {
        base: before.revisionId,
        payload: before.payload,
        content: { title, markdown, attachments },
        extensions: {},
      };
    },
  });
  if (editing.closed) return;
  // The person's text, whole, on top of `base`: what the document deleted,
  // the next save deletes too.
  const onto = (base: PagePayload, content: PagePayload) =>
    library.revisePayload(
      { kind: 'current', payload: base },
      {
        title: content.title,
        markdown: content.markdown,
        attachments: content.attachments,
        extensions: library.extensionsOver(
          base.extensions,
          library.heldExtensions(content.extensions),
        ),
      },
    );
  // What the person has now, as `typed` says it, on `base`.
  const typedOnto = (base: PagePayload) =>
    onto(base, { ...(from ?? base), markdown: text ?? from?.markdown ?? base.markdown });
  const at = (revisionId: RevisionId, payload: PagePayload): EditBase => ({
    revisionId,
    region: null,
    payload,
  });
  let shown: string;
  // The draft whose link table the person's own picks the session never
  // saved are checked against; none when nothing of theirs goes on.
  let picksFrom: PagePayload | null;
  switch (going.kind) {
    case 'back':
      // Nothing of the person's: the draft it goes back to, as it is.
      // Others' picks are theirs to save; the person's own still go (`picks`).
      editing.goOn({ base: at(going.base, going.payload), payload: null, then: 'idle' });
      shown = going.payload.markdown;
      picksFrom = going.payload;
      break;
    case 'overlap':
      // Merge… from the latest draft it compared, theirs the head, the base
      // the typing is put back from, as the web's merge reads it.
      editing.goOn({
        base: at(going.base, going.head.payload),
        payload: going.ours,
        then: 'hold',
        mergeBase: going.basePayload,
      });
      shown = going.ours.markdown;
      picksFrom = going.head.payload;
      break;
    case 'putBack': {
      // Merged by block, which leaves aside what the document never holds
      // (the link table among it): on the head, the head's table kept.
      const merged = onto(going.head.payload, going.merged);
      editing.goOn({
        base: at(going.head.revisionId, going.head.payload),
        payload: merged,
        then: going.same ? 'idle' : 'save',
      });
      shown = merged.markdown;
      picksFrom = going.head.payload;
      break;
    }
    case 'review': {
      // From the draft it joined from, held for Merge… with theirs: never
      // saved over a draft unasked.
      const { before } = going;
      const payload = typedOnto(before.payload);
      editing.goOn({
        base: at(before.base, before.payload),
        payload,
        then: going.theirs ? 'hold' : 'idle',
        mergeBase: going.basePayload,
      });
      shown = payload.markdown;
      picksFrom = before.payload;
      break;
    }
    case 'onward': {
      // A `saveOver` draft it couldn't read goes on the payload it had as its base.
      const now = editing.current;
      const basePayload = going.base?.payload ?? now.payload;
      const base = going.base ? at(going.base.revisionId, basePayload) : now;
      const payload = going.document ? onto(basePayload, going.document) : typedOnto(basePayload);
      // Over a session draft that differed from what it showed, it saves
      // even what reads the same (`saveOver`), as the web's does.
      const saveOver = state.kind === 'stopped' && state.saveOver !== null;
      editing.goOn({
        base,
        payload,
        then: going.save ? 'save' : 'idle',
        force: saveOver,
        // A save of the person's typing that meets someone else's: Merge…
        // from the base it would be put back from, as the web's keeps it.
        mergeBase: going.save ? going.basePayload : null,
      });
      shown = payload.markdown;
      picksFrom = basePayload;
      break;
    }
    case 'waiting':
    case 'kept':
      // The phone gives no port that leads here.
      return;
  }
  if (text !== shown) phone.replace(shown, editing.files());
  // The person's own picks the session never saved go with the saves outside it.
  if (picksFrom) {
    for (const [key, pageId] of phone.picks(picksFrom)) editing.chooseLink(key, pageId as PageId);
  }
}
