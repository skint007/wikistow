/**
 * The index the app sent the editor, as it is now: none yet (null, as also
 * while the app builds it again), one, or that its build failed. A read
 * before the app has sent one asks for it (`want`) and waits for it, so an
 * ask made as the editor opens isn't answered with nothing for good, as a
 * completion list would keep that answer (#1355).
 */
export class SentIndex<T> {
  #now: T | 'failed' | null = null;
  readonly #waiting = new Set<() => void>();

  /** What the app sent now. */
  set(now: T | 'failed' | null): void {
    this.#now = now;
    if (now === null) return;
    for (const resume of this.#waiting) resume();
    this.#waiting.clear();
  }

  /** The index, once the app has sent one, or null if its build failed. */
  async read(want: () => void): Promise<T | null> {
    while (this.#now === null) {
      want();
      await new Promise<void>((resume) => this.#waiting.add(resume));
    }
    return this.#now === 'failed' ? null : this.#now;
  }
}
