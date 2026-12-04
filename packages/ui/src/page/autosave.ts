import { PageTooLarge } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { paced, type Pace, type Paced } from '../lib/paced';

export type SaveStatus = 'saved' | 'pending' | 'saving' | 'conflict' | 'too-large' | 'error';

/**
 * Save edits shortly after typing stops: one second after the last change,
 * and at least every ten seconds while typing continues. One save runs at a
 * time (`paced`); edits made during it wait for their own timer, or for `flush()`,
 * unless it reads its edit only as it sends (`takeWaiting()`). A
 * conflict (someone else saved first, found by a save or reported with
 * `conflict()`) stops autosave until the person decides what to keep. An
 * edit too large to save (`PageTooLarge`) waits for the next, which is tried
 * as usual. Any other refusal stops autosave too, and `onStatus` gets it
 * with the `'error'` status, so the person can be told why. A save that
 * finds saving stopped before it sends, as one that waited, returns false:
 * its edit stays unsaved, and the status stays as the stop set it.
 */
export class Autosave<T> {
  #status: SaveStatus = 'saved';
  #pending: { value: T } | null = null;
  #stopped = false;
  /** A save has been sent and not yet answered; a run with nothing to save isn't one. */
  #saving = false;
  readonly #save: (value: T) => Promise<void | false>;
  readonly #onStatus: (status: SaveStatus, error?: unknown) => void;
  readonly #paced: Paced;

  constructor(
    save: (value: T) => Promise<void | false>,
    onStatus: (status: SaveStatus, error?: unknown) => void,
    pace: Pace = { quietMs: 1000, atMostMs: 10_000 },
  ) {
    this.#save = save;
    this.#onStatus = onStatus;
    this.#paced = paced(pace, () => this.#run());
  }

  get status(): SaveStatus {
    return this.#status;
  }

  #set(status: SaveStatus, error?: unknown) {
    this.#status = status;
    this.#onStatus(status, error);
  }

  /** Save the pending edit; true if edits made during the save wait, for a flush to save too. */
  async #run(): Promise<boolean> {
    const next = this.#pending;
    if (!next || this.#stopped) return false;
    this.#pending = null;
    this.#set('saving');
    let tooLarge = false;
    this.#saving = true;
    await this.#save(next.value).then(
      (sent) => {
        if (sent !== false) return this.#set(this.#pending ? 'pending' : 'saved');
        // Unsaved again: told, so what shows the stop can offer what it holds.
        this.#pending ??= next;
        this.#set(this.#status);
      },
      (error: unknown) => {
        // Keep the unsaved edit, so "save mine" can still use it.
        this.#pending ??= next;
        tooLarge = error instanceof PageTooLarge;
        if (tooLarge) return this.#set('too-large');
        this.#stopped = true;
        if (error instanceof ApiError && error.code === 'stale-head') this.#set('conflict');
        else this.#set('error', error);
      },
    );
    this.#saving = false;
    // A timer's save leaves newer edits to the timer `schedule` set for them,
    // or typing would save every round trip. One too large waits for the next
    // edit, whose timer saves it.
    return this.#pending !== null && !this.#stopped && !tooLarge;
  }

  /** `value` is the latest edit: save it once typing pauses. */
  schedule(value: T) {
    this.#pending = { value };
    if (this.#stopped) return;
    this.#set('pending');
    this.#paced.schedule();
  }

  /** Save anything outstanding now; resolves once it is stored (or failed). */
  flush(): Promise<void> {
    return this.#paced.flush();
  }

  /**
   * `value` is an edit someone else's save stopped before it could be saved,
   * as a change made offline that came back as a conflict: unsaved, and
   * stopped at once, until `resume()`.
   */
  hold(value: T) {
    this.#pending = { value };
    this.conflict();
  }

  /** Someone else saved first: stop saving, keeping any edit, until `resume()`. */
  conflict() {
    this.#paced.cancel();
    this.#stopped = true;
    this.#set('conflict');
  }

  /** After a conflict is resolved: forget the stop, optionally with the edit still to save. */
  resume() {
    this.#stopped = false;
    this.#set(this.#pending ? 'pending' : this.#saving ? 'saving' : 'saved');
  }

  /**
   * The save under way reads its edit only now, as one that waited before
   * sending: the edits made meanwhile are in it, so none waits after it.
   */
  takeWaiting() {
    this.#paced.cancel();
    this.#pending = null;
    if (this.#status === 'pending') this.#set('saving');
  }

  /**
   * Drop the edit waiting to be saved, as when a live session's saver
   * saves it instead (ADR 0015 decision 5). A save under way goes on.
   */
  discard() {
    this.#paced.cancel();
    this.#pending = null;
    if (!this.#stopped && !this.#saving) this.#set('saved');
  }

  /** The edit not yet saved, if any. */
  unsaved(): T | null {
    return this.#pending?.value ?? null;
  }

  /** A save has been sent and not yet answered. */
  isSaving(): boolean {
    return this.#saving;
  }

  isStopped(): boolean {
    return this.#stopped;
  }
}
