// A participant's document kept in step with an editor's copy of it in
// another JavaScript world, as the phone's editor page is in its WebView
// (#1253): the participant, with the keys and the stream, stays in the
// app, and the editor binds to the copy, as the web's binds to the
// participant's own document. Only Yjs updates cross between them.
//
// One rule makes the two documents one: the person's own items, under the
// main join's client ID, are made only in the copy, where the editor
// types. The app never edits the document itself; it hands the copy what
// it would change (`MirrorHost.change`). Its participant makes items under
// that ID itself only in rare cases (putting back what a copy took out
// twice, section 5.10; taking in a gone join's link choices as a fold
// does), said to the copy as any other change, and an edit of the copy's
// made at the same time then can't go in: that's a clash, which ends the
// copy's part.
//
// What crosses is base64url (`encodeBytes`, `decodeBytes`), worked out
// here, not by libsodium, which the editor's page doesn't load.
import type { IdentityId } from '@wikistow/contracts';
import type { PagePayload } from '../payload.ts';
import * as Y from 'yjs';
import { LiveDocument } from './document.ts';
import type { DocumentChange, LiveParticipant } from './participant.ts';
import { applyChange } from './participant.ts';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const VALUES = new Map(Array.from({ length: 64 }, (_, value) => [ALPHABET.charAt(value), value]));

/** `bytes` as base64url without padding, as section 3.1 writes bytes. */
export function encodeBytes(bytes: Uint8Array): string {
  let text = '';
  for (let at = 0; at < bytes.length; at += 3) {
    const a = bytes[at]!;
    const b = bytes[at + 1];
    const c = bytes[at + 2];
    text += ALPHABET[a >> 2]! + ALPHABET[((a & 3) << 4) | ((b ?? 0) >> 4)]!;
    if (b !== undefined) text += ALPHABET[((b & 15) << 2) | ((c ?? 0) >> 6)]!;
    if (c !== undefined) text += ALPHABET[c & 63]!;
  }
  return text;
}

/** The bytes `text` holds, base64url with or without padding; throws on anything else. */
export function decodeBytes(text: string): Uint8Array {
  const bare = text.replace(/=+$/, '');
  if (bare.length % 4 === 1) throw new Error('Not base64url');
  const bytes = new Uint8Array(Math.floor((bare.length * 3) / 4));
  let bits = 0;
  let count = 0;
  let at = 0;
  for (let i = 0; i < bare.length; i++) {
    const value = VALUES.get(bare.charAt(i));
    if (value === undefined) throw new Error('Not base64url');
    bits = (bits << 6) | value;
    count += 6;
    if (count >= 8) {
      count -= 8;
      bytes[at++] = (bits >> count) & 255;
    }
  }
  return bytes;
}

/** From the app to the editor's copy, as JSON: Yjs updates in base64url (`encodeBytes`). */
export type ToMirror =
  /** Start from the document as it is, under the join's own client ID. */
  | { type: 'liveOpen'; state: string; clientId: number }
  /** A change to put in, made by `sender`, or none of this app's typing (null: the person elsewhere, or the app). */
  | { type: 'liveUpdate'; update: string; sender: IdentityId | null }
  /**
   * A change of the person's own to make in the copy, as `MirrorHost.change`
   * was asked: the copy names `id` among the `applied` of the edit it makes.
   */
  | { type: 'liveChange'; id: number; change: DocumentChange };

/** From the editor's copy to the app. */
export type FromMirror =
  /**
   * An edit of the person's own, as the copy made it, with the app's
   * changes (`liveChange`) it made, by their IDs: an edit with an empty
   * update (`''`) only says those changes were made and changed nothing.
   */
  { type: 'liveEdit'; update: string; applied?: number[] };

/** The origin of changes the app hands the copy, which the editor takes as not its own typing. */
export const MIRROR_REMOTE = Symbol('live-mirror-remote');
/** The origin of the person's own changes in the copy, as the editor makes them. */
export const MIRROR_LOCAL = Symbol('live-mirror-local');

/** What became of an edit of the copy's in the app's document. */
export type Taken =
  /** In, and sent as the person's own. */
  | 'taken'
  /** Not in: the participant isn't in the session any more. */
  | 'not-live'
  /** Not in: the participant made items of the person's own meanwhile (`Clash`). */
  | 'clash';

/**
 * Put `update` into `doc` within the transaction open now, as the
 * document's own: its items under the document's client ID were made by
 * the same person's other copy, never by someone else using that ID. Yjs's
 * `applyUpdate` marks the transaction another's, and a transaction of
 * another's that brings items under the document's own ID makes Yjs give
 * the document a new ID once it ends; marked its own again, it keeps it.
 */
function applyAsOwn(doc: Y.Doc, update: Uint8Array): void {
  Y.applyUpdate(doc, update);
  if (doc._transaction) doc._transaction.local = true;
}

/** What the app's side uses of the participant. */
export type MirroredParticipant = Pick<
  LiveParticipant,
  'document' | 'localOrigin' | 'edit' | 'status' | 'onBeforeRemote' | 'headPayload'
>;

/** A change the app handed the copy, and what to call once the copy's edit making it is in. */
export type Handed = { change: DocumentChange; taken?: () => void };

/**
 * The app's side: `participant`'s document, every change to it that
 * isn't the copy's own said to the copy (`send`), and the copy's edits put
 * in as the person's own. The participant is never edited here otherwise.
 */
export class MirrorHost {
  readonly #participant: MirroredParticipant;
  readonly #send: (message: ToMirror) => void;
  readonly #stops: (() => void)[] = [];
  // Who made the change about to go in, as the participant says just
  // before it, then of each transaction once it ends: Yjs tells of a
  // transaction's end before its update.
  #sender: IdentityId | null = null;
  readonly #senders = new WeakMap<Y.Transaction, IdentityId>();
  // Set while the copy's edit goes in, which isn't said back.
  #taking = false;
  #closed = false;
  // Changes handed to the copy that no edit of its own has brought in yet, by ID.
  readonly #handed = new Map<number, Handed>();
  #nextId = 1;
  // The copy's edits that couldn't go in as the participant was no longer in
  // the session: the copy holds them, and they build its text here (`copyPayload`).
  readonly #untaken: Uint8Array[] = [];
  // Where the next untaken edit must start for the copy's text to be built
  // here; none once one didn't (`copyPayload` can't tell it then).
  #untakenFrom: number | null = null;
  #untakenClash = false;

  constructor(participant: MirroredParticipant, send: (message: ToMirror) => void) {
    this.#participant = participant;
    this.#send = send;
    const doc = participant.document.doc;
    this.#stops.push(
      participant.onBeforeRemote((senderId) => {
        this.#sender = senderId;
      }),
    );
    const ended = (transaction: Y.Transaction) => {
      if (this.#sender !== null) this.#senders.set(transaction, this.#sender);
      this.#sender = null;
    };
    doc.on('afterTransaction', ended);
    this.#stops.push(() => doc.off('afterTransaction', ended));
    const told = (
      update: Uint8Array,
      _origin: unknown,
      _doc: Y.Doc,
      transaction: Y.Transaction,
    ) => {
      if (this.#closed) return;
      const sender = this.#senders.get(transaction) ?? null;
      // The copy's own, which it has. Anything else goes to it, the
      // participant's own changes under the main join's ID included.
      if (this.#taking) return;
      // Yjs doesn't catch what its listeners throw: nothing here throws past it.
      try {
        send({ type: 'liveUpdate', update: encodeBytes(update), sender });
      } catch {
        // Said to no one: the copy is gone.
      }
    };
    doc.on('update', told);
    this.#stops.push(() => doc.off('update', told));
  }

  /** What the copy starts from: the document now, under the main join's client ID. */
  opening(): Extract<ToMirror, { type: 'liveOpen' }> {
    const doc = this.#participant.document.doc;
    return {
      type: 'liveOpen',
      state: encodeBytes(Y.encodeStateAsUpdate(doc)),
      clientId: doc.clientID,
    };
  }

  /**
   * Put the copy's edit in as the person's own (`participant.edit`): only
   * when it starts where the person's own items stand here, so nothing the
   * participant made under the same ID meanwhile is taken for it. Once in,
   * the changes it says it made (`applied`) are the document's: each one's
   * `taken` is called. One that can't go in as the participant left the
   * session, or this was closed, is kept for the copy's text (`copyPayload`).
   */
  take(message: FromMirror): Taken {
    const bytes = message.update === '' ? null : decodeBytes(message.update);
    const participant = this.#participant;
    if (this.#closed || participant.status().state.kind !== 'live') {
      if (bytes) this.#keepUntaken(bytes);
      return 'not-live';
    }
    const doc = participant.document.doc;
    if (bytes) {
      const from = Y.parseUpdateMeta(bytes).from.get(doc.clientID);
      if (from !== undefined && from !== Y.getState(doc.store, doc.clientID)) return 'clash';
      this.#taking = true;
      try {
        participant.edit(() => applyAsOwn(doc, bytes));
      } finally {
        this.#taking = false;
      }
      if (participant.status().state.kind !== 'live') return 'not-live';
    }
    for (const id of message.applied ?? []) {
      const handed = this.#handed.get(id);
      this.#handed.delete(id);
      try {
        handed?.taken?.();
      } catch {
        // The caller's own failure stays its own.
      }
    }
    return 'taken';
  }

  /**
   * A change of the person's own the app would make (`participant.change`),
   * made in the copy instead: `taken` once the copy's edit making it is in
   * the document here, never if the copy goes first (`handed`).
   */
  change(change: DocumentChange, taken?: () => void): void {
    if (this.#closed) return;
    const id = this.#nextId++;
    this.#handed.set(id, { change, ...(taken && { taken }) });
    this.#send({ type: 'liveChange', id, change });
  }

  // Kept for the copy's text, if it starts where the person's own items
  // stand, here and in those kept before: one the participant made items
  // under the same ID ahead of, before it stopped, would be dropped by Yjs.
  #keepUntaken(bytes: Uint8Array): void {
    if (this.#untakenClash) return;
    const doc = this.#participant.document.doc;
    const at = this.#untakenFrom ?? Y.getState(doc.store, doc.clientID);
    let meta: { from: Map<number, number>; to: Map<number, number> };
    try {
      meta = Y.parseUpdateMeta(bytes);
    } catch {
      this.#untakenClash = true;
      return;
    }
    const from = meta.from.get(doc.clientID);
    if (from !== undefined && from !== at) {
      this.#untakenClash = true;
      return;
    }
    this.#untaken.push(bytes);
    this.#untakenFrom = meta.to.get(doc.clientID) ?? at;
  }

  /**
   * Whether the copy's text can't be built here: an edit of its own that
   * couldn't go in clashed with the participant's (`copyPayload` is null).
   */
  get untakenClash(): boolean {
    return this.#untakenClash;
  }

  /** The changes handed to the copy that it hasn't brought in yet, in order: a new copy is handed them again. */
  handed(): Handed[] {
    return [...this.#handed.values()];
  }

  /**
   * The copy's page as this side can tell it, once the copy can't say: the
   * document, with the copy's edits that came after the participant left
   * the session (`take`). Null if it can't be built.
   */
  copyPayload(): PagePayload | null {
    if (this.#untakenClash) return null;
    const participant = this.#participant;
    try {
      const copy = new LiveDocument(participant.document.doc.clientID);
      copy.apply(Y.encodeStateAsUpdate(participant.document.doc), MIRROR_REMOTE);
      for (const update of this.#untaken) copy.apply(update, MIRROR_REMOTE);
      return copy.payload(participant.headPayload);
    } catch {
      return null;
    }
  }

  /** Nothing more is said to the copy. */
  close(): void {
    this.#closed = true;
    for (const stop of this.#stops.splice(0)) stop();
  }
}

/**
 * The editor's side: a copy of the participant's document (`document`),
 * under the main join's client ID, which the editor binds to. The person's
 * edits made in it go to the app (`send`); the app's changes come in
 * (`take`), each heard of first (`onBeforeRemote`), as the participant's
 * own listeners hear them.
 */
export class MirrorCopy {
  readonly document: LiveDocument;
  readonly localOrigin: unknown = MIRROR_LOCAL;
  readonly #beforeRemote = new Set<(senderId: IdentityId | null) => void>();
  #closed = false;
  // The app's change being made now, named in the edit it makes.
  #applying: number | null = null;
  readonly #send: (message: FromMirror) => void;

  constructor(
    opening: Extract<ToMirror, { type: 'liveOpen' }>,
    send: (message: FromMirror) => void,
  ) {
    this.document = new LiveDocument(opening.clientId);
    this.#send = send;
    this.#putIn(decodeBytes(opening.state));
    this.document.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (this.#closed || origin !== MIRROR_LOCAL) return;
      const applying = this.#applying;
      this.#applying = null;
      this.#say({
        type: 'liveEdit',
        update: encodeBytes(update),
        ...(applying !== null && { applied: [applying] }),
      });
    });
  }

  #say(message: FromMirror): void {
    try {
      this.#send(message);
    } catch {
      // Said to no one: the app is gone.
    }
  }

  // Within a transaction of the copy's own: Yjs gives a document a new client
  // ID when another's transaction brings items under its own.
  #putIn(update: Uint8Array): void {
    this.document.edit(() => applyAsOwn(this.document.doc, update), MIRROR_REMOTE);
  }

  /** A message from the app. */
  take(message: ToMirror): void {
    if (this.#closed) return;
    if (message.type === 'liveUpdate') {
      for (const listener of this.#beforeRemote) {
        try {
          listener(message.sender);
        } catch {
          // A listener's own failure stays its own.
        }
      }
      this.#putIn(decodeBytes(message.update));
    } else if (message.type === 'liveChange') {
      // Named in the edit it makes, or, changing nothing, said made all the same.
      this.#applying = message.id;
      try {
        this.edit((document) => applyChange(document, message.change));
      } finally {
        if (this.#applying === message.id) {
          this.#applying = null;
          this.#say({ type: 'liveEdit', update: '', applied: [message.id] });
        }
      }
    }
  }

  /** Make a change of the person's own, said to the app. */
  edit(change: (document: LiveDocument) => void): void {
    if (this.#closed) return;
    this.document.edit(() => change(this.document), MIRROR_LOCAL);
  }

  /** Hear once a change of the app's is in, as the editor shows the parts it doesn't bind to. */
  onRemote(listener: () => void): () => void {
    const ended = (transaction: Y.Transaction) => {
      if (this.#closed || transaction.origin !== MIRROR_REMOTE) return;
      try {
        listener();
      } catch {
        // A listener's own failure stays its own.
      }
    };
    this.document.doc.on('afterTransaction', ended);
    return () => this.document.doc.off('afterTransaction', ended);
  }

  /** Hear just before the app's change goes in, with who made it, as `LiveParticipant.onBeforeRemote`. */
  onBeforeRemote(listener: (senderId: IdentityId | null) => void): () => void {
    this.#beforeRemote.add(listener);
    return () => void this.#beforeRemote.delete(listener);
  }

  /** Nothing more is said or taken in: the editor goes on outside the session. */
  close(): void {
    this.#closed = true;
    this.#beforeRemote.clear();
  }

  get closed(): boolean {
    return this.#closed;
  }
}
