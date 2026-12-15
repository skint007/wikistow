// A page's live session on the phone (ADR 0015, #1253). The participant
// runs here, in the app, with the keys and the stream, exactly as the web
// runs it (`joinLive`, `participantPorts`): its fold, stop and recovery
// rules are the client library's own. The editor's page binds to a copy of
// its document (`MirrorHost`, `MirrorCopy`), where the person types; only
// Yjs updates, carets and who's editing cross the bridge.
//
// When the session is over for the phone (it stopped, ended, the phone went
// offline, or a clash, `MirrorHost.take`), the editor goes on outside it,
// saving as before, from the draft the participant says to go on from
// (`LiveParticipant.settle`).
import type {
  AttachmentRef,
  ClientContext,
  DirectoryEntry,
  PagePayload,
  Region,
  RevisionId,
} from '@wikistow/client';
import type {
  DocumentChange,
  FromMirror,
  Handed,
  LiveParticipant,
  MirrorHost,
  NotJoined,
  ParticipantStatus,
  ToMirror,
} from '@wikistow/client/live';
import type { PageId, SpaceId } from '@wikistow/contracts';

/** The client library's live calls the phone makes, loaded only with the editor, with Yjs. */
export interface LiveLibrary {
  joinLive(
    ports: ReturnType<LiveLibrary['participantPorts']>,
    opening: { revisionId: RevisionId; payload: PagePayload; region: Region },
  ): Promise<LiveParticipant | NotJoined>;
  participantPorts: typeof import('@wikistow/client/live').participantPorts;
  pageRegionNow(ctx: ClientContext, page: { spaceId: SpaceId; pageId: PageId }): Promise<Region>;
  MirrorHost: new (participant: LiveParticipant, send: (message: ToMirror) => void) => MirrorHost;
  /** Bytes as the copy's messages carry them, base64url, without libsodium (`decodeBytes`). */
  decodeBytes(text: string): Uint8Array;
  /** A stop's `why` when the session holds something of a newer format (`UPDATE_APP_WHY`). */
  updateAppWhy: string;
}

/** Someone else editing, as the editor's page draws their carets. */
export type LivePersonShown = {
  id: string;
  name: string | null;
  joins: { joinId: string; cursor: { anchor: string; head: string } | null }[];
};

/** What the session says to the editor's page, beside the copy's own messages. */
export type ToEditorLive =
  | ToMirror
  | { type: 'livePeople'; people: LivePersonShown[] }
  | { type: 'liveEnd' };

/** Why the session is over for the phone. */
export type LiveOver =
  /** Stopped, ended or left, as the participant says (`state`). */
  | { kind: 'state'; state: ParticipantStatus['state'] }
  /** The participant made items of the person's own while the copy did: the copy's edit can't go in. */
  | { kind: 'clash' };

/** Who to show for the people in a session, by their identity IDs: null for someone not named yet. */
export type NameOf = (id: string) => string | null;

/** The client library's calls naming people makes. */
export interface Naming {
  lookupPeople(ctx: ClientContext, ids: readonly string[]): Promise<DirectoryEntry[]>;
  describePerson: typeof import('@wikistow/client').describePerson;
}

/**
 * The names of the people with these identity IDs, as the web names them
 * (`describePerson`, section 8.2): the person themselves; their contact
 * label once pinned; someone new by the directory's name, if it could be
 * their label; else by their key's fingerprint. Read once from the
 * directory; one it can't read now is named by a pin alone.
 */
export async function namesOf(
  naming: Naming,
  ctx: ClientContext,
  ids: readonly string[],
  words: { you: string; unnamed: string; unknown: string },
): Promise<Map<string, string>> {
  const entries = await naming.lookupPeople(ctx, ids).catch(() => [] as DirectoryEntry[]);
  const found = new Map(entries.map((entry) => [entry.identity.id as string, entry]));
  const said = {
    you: words.you,
    unknown: words.unknown,
    unnamed: (fingerprint: string) => words.unnamed.replace('{{fingerprint}}', fingerprint),
  };
  const names = new Map<string, string>();
  for (const id of ids) {
    names.set(id, naming.describePerson(ctx, id, found.get(id) ?? null, null, said).name);
  }
  return names;
}

/**
 * The phone's part in a page's live session: the participant, the copy
 * of its document the editor's page binds to, and the person's caret.
 */
export class PhoneLive {
  readonly participant: LiveParticipant;
  readonly #library: LiveLibrary;
  readonly #post: (message: ToEditorLive) => void;
  readonly #over: (why: LiveOver) => void;
  // The copy's host, kept once the session is over for what the copy said after (`copyPayload`).
  #host: MirrorHost | null = null;
  #editor: 'source' | 'visual' = 'source';
  #ended = false;
  readonly #stops: (() => void)[] = [];
  #nameOf: NameOf = () => null;

  constructor(
    library: LiveLibrary,
    participant: LiveParticipant,
    hooks: {
      /** To the editor's page, in order. */
      post(message: ToEditorLive): void;
      /** The session is over for the phone, once: the editor goes on outside it. */
      over(why: LiveOver): void;
      /** Its status changed: who's editing, and what's saved. */
      status(status: ParticipantStatus): void;
      /** The document's link choices changed, the person's own or someone else's (`linkTable`). */
      links?(): void;
    },
  ) {
    this.#library = library;
    this.participant = participant;
    this.#post = (message) => hooks.post(message);
    this.#over = (why) => hooks.over(why);
    this.#stops.push(
      participant.subscribe((status) => {
        if (this.#ended) return;
        hooks.status(status);
        if (status.state.kind !== 'live') this.#end({ kind: 'state', state: status.state });
        else this.#tellPeople(status);
      }),
    );
    // As a choice made in the copy comes back, or another's comes in.
    const links = participant.document.map('links');
    const chosen = () => {
      if (!this.#ended) hooks.links?.();
    };
    links.observe(chosen);
    this.#stops.push(() => links.unobserve(chosen));
  }

  /** The editor in which the person's cursor is, as their presence says (protocol section 5.10). */
  get editor(): 'source' | 'visual' {
    return this.#editor;
  }

  /** Whether the phone is in the session still. */
  get live(): boolean {
    return !this.#ended;
  }

  /**
   * The editor's page is there: the copy it binds to, as the document is
   * now. Drawn afresh, the page gets a new copy, and the old one is let go.
   */
  attach(): Extract<ToMirror, { type: 'liveOpen' }> | null {
    if (this.#ended) return null;
    const old = this.#host;
    old?.close();
    const host = new this.#library.MirrorHost(this.participant, (message) => this.#post(message));
    this.#host = host;
    const opening = host.opening();
    queueMicrotask(() => {
      if (this.#host !== host || this.#ended) return;
      // What the copy before never made, as it was drawn again first: made in this one.
      const carried = [...(old?.handed() ?? []), ...this.#unhanded.splice(0)];
      for (const { change, taken } of carried) host.change(change, taken);
      // Who's editing, once the copy is open.
      this.#tellPeople(this.participant.status());
    });
    return opening;
  }

  /**
   * A message of the copy's: the person's own edit, put in as theirs. Once
   * the session is over for the phone, kept for the copy's text (`copyPayload`).
   */
  take(message: FromMirror): void {
    const host = this.#host;
    if (!host) return;
    const taken = host.take(message);
    if (this.#ended) return;
    if (taken === 'clash') this.#end({ kind: 'clash' });
    else if (taken === 'not-live') {
      this.#end({ kind: 'state', state: this.participant.status().state });
    }
  }

  /**
   * The editor's page as this side can tell it, once the session is over
   * and the page can't say: the document, with what the copy said after.
   */
  copyPayload(): PagePayload | null {
    return this.#host?.copyPayload() ?? null;
  }

  /** Whether the copy's text can't be built here, as an edit of its own clashed after the session was over. */
  get copyClashed(): boolean {
    return this.#host?.untakenClash ?? false;
  }

  // The pages the person picked for links in the session, by key: each the
  // person's until the copy's edit making it is in the document (`taken`),
  // then while the document still holds it.
  readonly #picked = new Map<string, { pageId: string; taken: boolean }>();
  readonly #unhanded: Handed[] = [];

  /** The person picked `pageId` for links written `key`: made in the copy, and remembered as theirs. */
  pick(key: string, pageId: string): void {
    if (this.#ended) return;
    const picked = { pageId, taken: false };
    this.#picked.set(key, picked);
    const change: DocumentChange = {
      entries: [{ root: 'links', key, value: JSON.stringify(pageId) }],
    };
    const taken = () => {
      picked.taken = true;
    };
    // With no copy yet, the first one made takes it.
    if (this.#host) this.#host.change(change, taken);
    else this.#unhanded.push({ change, taken });
  }

  #choice(key: string): string | undefined {
    const value = this.participant.document.map('links').get(key);
    if (value === undefined) return undefined;
    try {
      const pageId: unknown = JSON.parse(value);
      return typeof pageId === 'string' ? pageId : undefined;
    } catch {
      return undefined;
    }
  }

  /** The person's caret moved, in `editor`, as Yjs relative positions in base64url; null once gone. */
  cursor(editor: 'source' | 'visual', cursor: { anchor: string; head: string } | null) {
    if (this.#ended) return;
    let bytes: { anchor: Uint8Array; head: Uint8Array } | null = null;
    try {
      bytes = cursor && {
        anchor: this.#library.decodeBytes(cursor.anchor),
        head: this.#library.decodeBytes(cursor.head),
      };
    } catch {
      // A cursor that doesn't decode is none.
    }
    const moved = editor !== this.#editor;
    this.#editor = editor;
    this.participant.setCursor(bytes);
    if (moved) this.participant.presenceChanged();
  }

  /**
   * The link table the session's next save starts from, as the editor
   * shows it: the head's, with the choices its document holds (`links`).
   */
  linkTable(tableOf: (payload: PagePayload) => ReadonlyMap<string, string>): Map<string, string> {
    const { participant } = this;
    const table = new Map(participant.headPayload ? tableOf(participant.headPayload) : []);
    for (const [key, pageId] of this.#choices()) table.set(key, pageId);
    return table;
  }

  /**
   * The choices the document holds that `table`, the draft the editor goes
   * on from outside the session, doesn't: picks the session never saved,
   * sent with the next saves outside it.
   */
  unsavedChoices(table: ReadonlyMap<string, string>): [string, string][] {
    // The person's own only: someone else's are theirs to save. One still on
    // its way to the document, as the session ended before the copy's edit
    // making it came in, goes too; once in, one someone else chose over since
    // stands, whatever they chose.
    const found: [string, string][] = [];
    for (const [key, { pageId, taken }] of this.#picked) {
      if (taken && this.#choice(key) !== pageId) continue;
      if (table.get(key) !== pageId) found.push([key, pageId]);
    }
    return found;
  }

  #choices(): [string, string][] {
    const found: [string, string][] = [];
    for (const [key, value] of this.participant.document.map('links').entries()) {
      try {
        const pageId: unknown = JSON.parse(value);
        if (typeof pageId === 'string') found.push([key, pageId]);
      } catch {
        // One that doesn't read is no choice.
      }
    }
    return found;
  }

  /** A file the document lists, as someone in the session added it, by its ID; null if none. */
  attachment(id: string): AttachmentRef | null {
    const value = this.participant.document.map('attachments').get(id);
    if (value === undefined) return null;
    try {
      const ref = JSON.parse(value) as Partial<AttachmentRef>;
      return ref.id === id && typeof ref.mediaType === 'string' && typeof ref.size === 'number'
        ? (ref as AttachmentRef)
        : null;
    } catch {
      return null;
    }
  }

  /** How people are named now, as the app learns their names. */
  names(nameOf: NameOf): void {
    this.#nameOf = nameOf;
    if (!this.#ended) this.#tellPeople(this.participant.status());
  }

  #tellPeople(status: ParticipantStatus): void {
    if (!this.#host) return;
    const people = status.people.map((person) => ({
      id: person.id,
      name: this.#nameOf(person.id),
      joins: person.joins.map((join) => ({ joinId: join.joinId, cursor: join.cursor })),
    }));
    this.#post({ type: 'livePeople', people });
  }

  // Over for the phone: nothing more goes to the copy, and the editor's page
  // goes on with its text outside the session. At a clash the participant
  // is in the session still: closed at once, so its document stays as it is
  // now, and nothing anyone sends later reads as the person's typing undone.
  #end(why: LiveOver): void {
    if (this.#ended) return;
    this.#ended = true;
    if (why.kind === 'clash') this.participant.close();
    this.#host?.close();
    for (const stop of this.#stops.splice(0)) stop();
    this.#post({ type: 'liveEnd' });
    this.#over(why);
  }

  /**
   * Leave the session (ADR 0015 decision 5), as on leaving the editor:
   * what's unsent is sent and the document saved unless the head holds the
   * person's typing. Whether everything typed is saved.
   */
  async leave(): Promise<boolean> {
    const saved = await this.participant.leave().catch(() => false);
    this.#end({ kind: 'state', state: { kind: 'left' } });
    return saved;
  }

  /** Close without saving, as when the vault locks: the session's key is wiped. */
  close(): void {
    this.participant.close();
    this.#end({ kind: 'state', state: { kind: 'left' } });
  }
}
