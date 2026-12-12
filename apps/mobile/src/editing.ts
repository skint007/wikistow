import type {
  Autosave,
  OpenedPayload,
  Pace,
  PagePayload,
  PayloadChanges,
  Region,
  RevisionId,
  SaveStatus,
} from '@wikistow/client';
import type { pageOperations } from '@wikistow/client';

type Written = Awaited<ReturnType<typeof pageOperations.saveDraft>>;

/** The client library's calls editing makes, once libsodium is ready (`device.ts`). */
export interface EditLibrary {
  Autosave: typeof Autosave;
  revisePayload(previous: OpenedPayload, changes: PayloadChanges): PagePayload;
}

/** The draft an edit builds on: the version saved last, in its region, with its payload. */
export type EditBase = { revisionId: RevisionId; region: Region; payload: PagePayload };

/** Save a new draft on top of `basedOn` (`pageOperations.saveDraft`, for this page). */
export type SaveDraft = (input: {
  basedOn: RevisionId;
  basedOnRegion: Region;
  payload: PagePayload;
}) => Promise<Written>;

/**
 * A page's text being edited on the phone, saved as drafts as the web
 * saves them (`Autosave`): a second after typing stops, and at least every
 * ten seconds while it goes on, one save at a time, each on top of the
 * last. Not in a live session (ADR 0015 decision 8): someone else's save
 * meanwhile is a conflict (`stale-head`), which stops saving, keeping the
 * text; so does any other failure, as offline, until `retry`.
 */
export class EditSession {
  #base: EditBase;
  readonly #save: SaveDraft;
  readonly #library: EditLibrary;
  readonly #autosave: Autosave<string>;

  constructor(
    library: EditLibrary,
    base: EditBase,
    save: SaveDraft,
    onStatus: (status: SaveStatus, error?: unknown) => void,
    pace?: Pace,
  ) {
    this.#library = library;
    this.#base = base;
    this.#save = save;
    this.#autosave = new library.Autosave<string>(
      (markdown) => this.#write(markdown),
      onStatus,
      ...(pace ? [pace] : []),
    );
  }

  async #write(markdown: string): Promise<void> {
    const base = this.#base;
    const payload = this.#library.revisePayload(
      { kind: 'current', payload: base.payload },
      { markdown },
    );
    const written = await this.#save({
      basedOn: base.revisionId,
      basedOnRegion: base.region,
      payload,
    });
    // The next builds on this one, with the link table entries its links use.
    this.#base = { revisionId: written.revisionId, region: written.region, payload: written.inUse };
  }

  /** The text as the editor holds it now: saved once typing pauses. */
  edit(markdown: string) {
    this.#autosave.schedule(markdown);
  }

  /** Save what's waiting now; resolves once it is saved, or saving failed. */
  flush(): Promise<void> {
    return this.#autosave.flush();
  }

  /** After a failure, as offline: save what's waiting again. */
  retry(): Promise<void> {
    if (this.#autosave.status === 'conflict') return Promise.resolve();
    this.#autosave.resume();
    return this.#autosave.flush();
  }

  get status(): SaveStatus {
    return this.#autosave.status;
  }

  /** The text not yet saved, if any. */
  unsaved(): string | null {
    return this.#autosave.unsaved();
  }

  /** The version the next save builds on. */
  get base(): RevisionId {
    return this.#base.revisionId;
  }
}
