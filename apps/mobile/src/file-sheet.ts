// Opening one of a page's files in the reader (#1319), as the web's
// attachment link downloads it (`AttachmentLink`). A tap on the file opens
// a sheet that names it while it is decrypted; once it is, the sheet shows
// Share…, and only a tap there hands it to the phone's share sheet, from
// which it opens in an app or goes elsewhere. Nothing leaves the phone
// without a tap the person makes on what's in front of them: a file
// decrypted after its sheet closed (the page left, locked, or changed so it
// no longer has the file) has nothing to go to, and is deleted. Kept apart
// from the screen, so it runs in Node's tests.

/** A file of a page as the sheet opens it: its name and what it is. */
export type SheetFile = { id: string; name: string; blobHash: string };

/** A decrypted file written for the share sheet, in a folder of its own, which `remove` deletes. */
export type Written = { uri: string; folder: string; remove: () => void };

/** What the sheet shows: the file it names, and how far it is. */
export type SheetState<F extends SheetFile = SheetFile> = {
  /** Each sheet's own, so a later one is told from it. */
  id: number;
  file: F;
  /** Decrypting; ready for Share…; not kept on the phone, offline; or it failed. */
  state: 'decrypting' | 'ready' | 'notKept' | 'failed';
} | null;

/** What the sheet does with a file, so it can be tried without a phone. */
export type SheetOperations<F extends SheetFile> = {
  /** Whether the file can be read now: offline, only one the phone keeps or holds in its queue. */
  readable: (file: F) => Promise<boolean>;
  /** The file's bytes, decrypted, kept for offline as one opened (`{ opened: true }`). */
  read: (file: F) => Promise<Uint8Array>;
  /** Every file decrypted before gone, the one handed out last included. */
  forget: () => void;
  /** `bytes` written as `file`, for the share sheet. */
  write: (file: F, bytes: Uint8Array) => Promise<Written>;
  /** Whether `error` says the server no longer knows the session, which signs the phone out. */
  signedOut: (error: unknown) => boolean;
  /** The phone signed out, as anywhere a request finds the session ended. */
  signOut: () => void;
};

/**
 * The sheet of one page view: at most one file open at a time, the one
 * the person tapped, until they share it or the sheet closes.
 */
export class FileSheet<F extends SheetFile> {
  #state: SheetState<F> = null;
  #next = 0;
  #written: Written | null = null;
  readonly #listeners = new Set<() => void>();
  readonly #operations: SheetOperations<F>;

  constructor(operations: SheetOperations<F>) {
    this.#operations = operations;
  }

  /** What it shows now: the same object until it changes, for `useSyncExternalStore`. */
  get = (): SheetState<F> => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(state: SheetState<F>) {
    this.#state = state;
    for (const listener of this.#listeners) listener();
  }

  /** Whether the sheet `id` is still the one open. */
  #open(id: number): boolean {
    return this.#state?.id === id;
  }

  /** `file` tapped: its sheet opens, and it is decrypted. Nothing while another's is open. */
  open(file: F): void {
    if (this.#state) return;
    const id = ++this.#next;
    this.#set({ id, file, state: 'decrypting' });
    void this.#read(id, file);
  }

  async #read(id: number, file: F) {
    const operations = this.#operations;
    try {
      if (!(await operations.readable(file))) {
        if (this.#open(id)) this.#set({ id, file, state: 'notKept' });
        return;
      }
      const bytes = await operations.read(file);
      if (!this.#open(id)) return;
      // One file at a time on the phone too: the one handed out before goes.
      operations.forget();
      const written = await operations.write(file, bytes);
      if (!this.#open(id)) {
        written.remove();
        return;
      }
      this.#written = written;
      this.#set({ id, file, state: 'ready' });
    } catch (error) {
      // The session ended, whether or not the sheet is still open: signed out, as anywhere.
      if (operations.signedOut(error)) {
        if (this.#open(id)) this.close();
        operations.signOut();
        return;
      }
      if (this.#open(id)) this.#set({ id, file, state: 'failed' });
    }
  }

  /**
   * Share… tapped on a file ready: the sheet closes, and the file is
   * handed back, for the share sheet once this one has gone. Its file stays
   * until the next is opened, or the session ends, as the app it goes to
   * may read it after the share sheet closes. Null where none is ready.
   */
  share(): Written | null {
    if (this.#state?.state !== 'ready' || !this.#written) return null;
    const written = this.#written;
    this.#written = null;
    this.#set(null);
    return written;
  }

  /** The sheet closed: its file, if decrypted, is deleted, and one still decrypting has nowhere to go. */
  close(): void {
    this.#written?.remove();
    this.#written = null;
    if (this.#state) this.#set(null);
  }
}
