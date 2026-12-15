// The editor's side of a live session on the phone (ADR 0015, #1253): a
// copy of the participant's document, which the app keeps (`MirrorCopy`),
// that both editors bind to as the web's bind to the participant's own
// (`useLiveSource`). What the person types goes to the app as Yjs updates,
// and their caret with it; who else is editing comes from the app.
import { splitFrontmatter, type AttachmentRef } from '@wikistow/client';
import {
  applyChange,
  decodeBytes,
  encodeBytes,
  MirrorCopy,
  type ToMirror,
} from '@wikistow/client/live';
import { colourOf } from '@/page/editor/source/live-colours';
import type { LiveSource, RemoteCaret } from '@/page/editor/source/live';
import type { MarkdownParts } from '@/page/editor/surface';
import { joinPage } from '@/page/properties';
import { send } from './bridge';

/** Someone else editing, as the app names them, with each of their joins' carets in `body`. */
export type LivePerson = {
  id: string;
  /** As the app shows them; null while it can't tell yet. */
  name: string | null;
  joins: { joinId: string; cursor: { anchor: string; head: string } | null }[];
};

/** The session as the editor takes part in it: its source for both editors, and what the app says. */
export class EditorLive {
  readonly copy: MirrorCopy;
  readonly source: LiveSource;
  #carets: RemoteCaret[] = [];
  readonly #caretListeners = new Set<() => void>();
  #names = new Map<string, string>();
  #editor: 'source' | 'visual' = 'source';

  constructor(opening: Extract<ToMirror, { type: 'liveOpen' }>) {
    this.copy = new MirrorCopy(opening, (message) => send(message));
    const copy = this.copy;
    this.source = {
      text: copy.document.text('body'),
      edit: (change) => copy.edit(() => change()),
      localOrigin: copy.localOrigin,
      carets: () => this.#carets,
      onCarets: (listener) => {
        this.#caretListeners.add(listener);
        return () => void this.#caretListeners.delete(listener);
      },
      cursor: (cursor, editor = 'source') => {
        // A cursor gone from an editor it had already left for the other.
        if (cursor === null && editor !== this.#editor) return;
        this.#editor = editor;
        send({
          type: 'liveCursor',
          editor,
          cursor: cursor && { anchor: encodeBytes(cursor.anchor), head: encodeBytes(cursor.head) },
        });
      },
      onBeforeRemote: (listener) => copy.onBeforeRemote(listener),
      nameOf: (id) => this.#names.get(id) ?? null,
      active: () => !copy.closed,
    };
  }

  /** A message of the app's for the copy. */
  take(message: ToMirror): void {
    this.copy.take(message);
  }

  /** Who else is editing now, as the app says: their carets drawn by their names and colours. */
  people(people: LivePerson[]): void {
    const carets: RemoteCaret[] = [];
    const names = new Map<string, string>();
    for (const person of people) {
      if (person.name !== null) names.set(person.id, person.name);
      for (const join of person.joins) {
        if (!join.cursor) continue;
        try {
          carets.push({
            key: `${person.id} ${join.joinId}`,
            name: person.name ?? '…',
            colour: colourOf(person.id),
            anchor: decodeBytes(join.cursor.anchor),
            head: decodeBytes(join.cursor.head),
          });
        } catch {
          // A cursor that doesn't decode shows nothing.
        }
      }
    }
    this.#names = names;
    this.#carets = carets;
    for (const listener of this.#caretListeners) listener();
  }

  /**
   * The editor's text after the person edited it: each part into its own
   * part of the document as the smallest change, as the web's session puts
   * it (`DraftSession.edit`), the parts as the editor holds them, never
   * split again, so body text that reads like frontmatter stays in the body.
   */
  edited(markdown: string, held: MarkdownParts | undefined): void {
    const parts = held && joinPage(held.frontmatter, held.body) === markdown ? held : null;
    const { frontmatter, body } = parts ?? splitFrontmatter(markdown);
    this.copy.edit((document) =>
      applyChange(document, { texts: { frontmatter: frontmatter ?? '', body } }),
    );
  }

  /**
   * The document's parts as they are now, for the editor to show those it
   * doesn't bind to (the frontmatter, as Properties holds it) once a change
   * of someone else's is in, as the web's session shows them (`#fromDocument`).
   */
  parts(): MarkdownParts {
    const frontmatter = this.copy.document.text('frontmatter').toJSON();
    return {
      frontmatter: frontmatter === '' ? null : frontmatter,
      body: this.source.text.toJSON(),
    };
  }

  /** The files the document lists, as anyone in the session added them. */
  attachments(): AttachmentRef[] {
    const found: AttachmentRef[] = [];
    for (const [id, value] of this.copy.document.map('attachments').entries()) {
      try {
        const ref = JSON.parse(value) as Partial<AttachmentRef>;
        if (ref.id === id && typeof ref.mediaType === 'string' && typeof ref.size === 'number') {
          found.push(ref as AttachmentRef);
        }
      } catch {
        // One that doesn't read is no file.
      }
    }
    return found;
  }

  /** Hear once someone else's change is in. */
  onRemote(listener: () => void): () => void {
    return this.copy.onRemote(listener);
  }

  /** The session is over for this editor: it goes on with its text outside it. */
  close(): void {
    this.copy.close();
    this.#carets = [];
    for (const listener of this.#caretListeners) listener();
  }
}
