// Reading the person's contacts record again as the server says it changed
// (#1442): one read at a time, one more after it for any change heard
// meanwhile, and a read that fails for want of the server tried again after
// a pause, so a change heard is never lost to a refusal like a proxy's 429.
// A record that fails its checks isn't used (`readNewerContacts`) and isn't
// read again until the next change: the session goes on with the record it
// checked, as it does without hearing of it, and its next write or unlock
// meets the same failure and stops there. Kept apart from the screens, so it runs in
// Node's tests.

/** The first pause after a read that failed, doubled after each in a row, up to the longest. */
export const READ_AGAIN_MS = 2_000;
const LONGEST_MS = 30_000;

/** How a failed read ends, rather than being tried again. */
export type ReadEnds = {
  /** The record failed its checks: not taken, and not read again until the next change. */
  failed: (error: unknown) => boolean;
  /** The server said the session is over: asked about, as anywhere in the app (`recheck`). */
  signedOut: (error: unknown) => boolean;
};

export class RecordReads {
  readonly #read: () => Promise<unknown>;
  readonly #ends: ReadEnds;
  readonly #on: { signedOut: () => void };
  readonly #signal: AbortSignal;
  #running = false;
  #again = false;
  #stopped = false;

  constructor(
    read: () => Promise<unknown>,
    ends: ReadEnds,
    on: { signedOut: () => void },
    signal: AbortSignal,
  ) {
    this.#read = read;
    this.#ends = ends;
    this.#on = on;
    this.#signal = signal;
  }

  /** A change was heard, or may have been missed: read now, or once the read under way ends. */
  heard() {
    if (this.#stopped || this.#signal.aborted) return;
    if (this.#running) {
      this.#again = true;
      return;
    }
    void this.#run();
  }

  async #run() {
    this.#running = true;
    let pause = READ_AGAIN_MS;
    try {
      do {
        this.#again = false;
        try {
          await this.#read();
          pause = READ_AGAIN_MS;
        } catch (error) {
          if (this.#signal.aborted) return;
          // Not taken: nothing more until the next change heard.
          if (this.#ends.failed(error)) continue;
          if (this.#ends.signedOut(error)) {
            this.#stopped = true;
            this.#on.signedOut();
            return;
          }
          // Tried again, after a pause, whatever is heard meanwhile.
          await rest(pause, this.#signal);
          pause = Math.min(pause * 2, LONGEST_MS);
          this.#again = true;
        }
      } while (this.#again && !this.#signal.aborted);
    } finally {
      this.#running = false;
    }
  }
}

// Wait `ms`, or less if `signal` aborts first.
function rest(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });
}
