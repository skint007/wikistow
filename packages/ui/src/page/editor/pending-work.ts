/**
 * Work an editor has under way that changes its text only once it's done:
 * a long paste the visual editor checks off the page's thread before it
 * goes in, or files being uploaded before their links go in. Whatever reads
 * the editor's text to replace it whole, as a merge does, waits for it
 * first (`settled`), or what it puts in would land on the text replaced.
 */
export class PendingWork {
  #count = 0;
  #waiting: (() => void)[] = [];

  /** Count `work` as under way until it settles, either way. */
  add(work: Promise<unknown>): void {
    this.#count += 1;
    const over = () => {
      this.#count -= 1;
      if (this.#count > 0) return;
      const waiting = this.#waiting;
      this.#waiting = [];
      for (const done of waiting) done();
    };
    void work.then(over, over);
  }

  /** Whether any is under way now. */
  pending(): boolean {
    return this.#count > 0;
  }

  /**
   * Settles once none is under way: what was under way as it was asked,
   * and anything started before that's over too.
   */
  settled(): Promise<void> {
    if (this.#count === 0) return Promise.resolve();
    return new Promise((resolve) => this.#waiting.push(resolve));
  }
}
