// The hand-over out of a page's live session on the phone (#1253): the
// moment the session is over for the phone until its editing session has
// gone on outside it. The editor's page is another runtime, so every read
// of it is a round trip, and it may be drawn afresh meanwhile. So one
// snapshot decides it (`HandOver`), taken once: the document as the
// session was over, which stays so (`PhoneLive` closes the participant at
// a clash), and the editor's text, read once while the editor is held.
// Everything after reads the snapshot, never a live value: going on
// (`goOnFromSession`), a recovery meanwhile, an editor drawn afresh.
import type { PagePayload } from '@wikistow/client';
import type { ParticipantState } from '@wikistow/client/live';
import type { EditSession } from './editing.ts';
import { goOnFromSession, type GoingOnPhone } from './going-on.ts';
import type { LiveOver, PhoneLive } from './live.ts';

/**
 * Who holds the editor (`hold`): leaving, Lock and Sign out, and each
 * hand-over. Held while any does, an editor drawn afresh too (`held`); let
 * go only once none does.
 */
export class EditorHolds {
  readonly #holders = new Set<symbol>();
  readonly #post: (on: boolean) => void;

  constructor(post: (on: boolean) => void) {
    this.#post = post;
  }

  /** `holder` holds the editor, as it may already. */
  by(holder: symbol): void {
    this.#holders.add(holder);
    this.#post(true);
  }

  /** `holder` lets go: the editor too, once nothing else holds it. */
  release(holder: symbol): void {
    if (!this.#holders.delete(holder)) return;
    if (this.#holders.size === 0) this.#post(false);
  }

  /** Whether anything holds it now. */
  get held(): boolean {
    return this.#holders.size > 0;
  }
}

/** The hand-over out of a live session, as one snapshot. */
export type HandOver = {
  phone: PhoneLive;
  /** As the session was over for the phone: a clash closed it then. */
  state: ParticipantState;
  /** The document as the session was over for the phone, which stays so. */
  document: PagePayload | null;
  /** The editor's text, read once while held; null until then, or if neither it nor the app can tell. */
  text: string | null;
  /** That read, under way: a recovery meanwhile waits for it, never reads apart. */
  reading: Promise<string | null> | null;
  /**
   * The editor's text as it last said it once its copy was closed (`ended`),
   * so it holds everything the copy did: an edit it said as the read blurred
   * a field, though the read itself never came back.
   */
  saidAfter: string | null;
  /** The editor's text as it said it after it was read, as a file's link put in: taken in after. */
  late: string | null;
  /** Over at a clash: the document lacks the edit that clashed. */
  clash: boolean;
};

/** The snapshot, taken as the session is over for the phone (`PhoneLive`'s `over`). */
export function handOverOf(phone: PhoneLive, why: LiveOver): HandOver {
  let document: PagePayload | null;
  try {
    document = phone.participant.currentPayload();
  } catch {
    // A value the document refused: the editor's text is all there is.
    document = null;
  }
  return {
    phone,
    // A clash closed the participant as it was: it goes on as if stopped there.
    state:
      why.kind === 'state'
        ? why.state
        : { kind: 'stopped', why: 'clash', saveOver: null, rejoin: false },
    document,
    text: null,
    reading: null,
    saidAfter: null,
    late: null,
    clash: why.kind === 'clash',
  };
}

/**
 * The editor's text as the hand-over has it, or can tell while the editor
 * can't say: read; else as it said it once its copy was closed; else after
 * a clash as it last said it (`said`; the document lacks the edit that
 * clashed, and so does the copy's text built here); else the document with
 * what the copy said after the session was over, newer than anything it
 * said while in it.
 */
export function handedText(over: HandOver, said: string | null): string | null {
  return (
    over.text ??
    over.saidAfter ??
    (over.clash || over.phone.copyClashed ? said : null) ??
    over.phone.copyPayload()?.markdown ??
    over.document?.markdown ??
    said
  );
}

/** What going on asks of the editor's screen. */
export type HandOverPorts = {
  /** The editing session, waiting while the phone was in the session; null or closed once gone. */
  editing(): EditSession | null;
  /** The editor's text, settled: a long paste being checked in first; null if it doesn't say in time. */
  read(): Promise<string | null>;
  /** The editor's text as it last said it while in the session. */
  said(): string | null;
  /** All `goOnFromSession` asks but the editing session. */
  going: Omit<GoingOnPhone, 'editing'>;
};

/**
 * Go on outside the session from `over`: the editor's text read once,
 * then the client library's rules applied to the editing session. If the
 * session can't say where to go on from, from the draft it joined from with
 * the editor's text, where a save meets the conflict if anyone saved since.
 * The participant is closed after, its key wiped, whatever happened.
 */
export async function goOnFrom(over: HandOver, ports: HandOverPorts): Promise<void> {
  const { participant } = over.phone;
  try {
    const editing = ports.editing();
    if (!editing || editing.closed) return;
    over.reading = ports.read();
    // Read first: what the editor said meanwhile (`saidAfter`) counts.
    const read = await over.reading;
    over.text = handedText({ ...over, text: read }, ports.said());
    if (editing.closed) return;
    try {
      await goOnFromSession(
        participant,
        over.state,
        { document: over.document, text: over.text },
        { ...ports.going, editing },
      );
    } catch {
      const before = ports.going.before;
      if (before && !editing.closed) {
        editing.goOn({
          base: before,
          payload: over.text === null ? null : { ...before.payload, markdown: over.text },
          then: 'save',
        });
      }
    }
  } finally {
    participant.close();
  }
}
