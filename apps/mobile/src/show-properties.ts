// **Show properties**, as the web's Settings have it
// (`packages/ui/src/page/properties-shown.ts`): whether a page's Properties
// box starts open, rather than collapsed to one line. On by default on the
// phone, where the page screen draws its properties as a panel under the
// title (#1502); the web's is off. Kept on the phone (`showPropertiesChoice`),
// read once and followed by every page shown. Kept apart from the screens,
// so it runs in Node's tests.

/** Where the choice is kept: the phone's store, or a test's. */
export type ChoiceStore = {
  read: () => Promise<string | null>;
  write: (text: string) => Promise<void>;
};

/** The choice, read once from `store`, and whoever follows it. */
export class ShowProperties {
  #on = true;
  /** What the phone last kept, which a choice that couldn't be kept goes back to. */
  #stored = true;
  readonly #listeners = new Set<() => void>();
  readonly #store: ChoiceStore;
  /** The read from the store, which a choice made before it lands outlasts. */
  readonly read: Promise<void>;
  #chosen = false;

  constructor(store: ChoiceStore) {
    this.#store = store;
    this.read = store.read().then(
      (text) => {
        if (this.#chosen) return;
        // Only a choice of Off, kept, turns it off (#1502).
        this.#stored = text !== '0';
        this.#set(this.#stored);
      },
      () => {},
    );
  }

  readonly get = () => this.#on;

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  #set(on: boolean) {
    if (on === this.#on) return;
    this.#on = on;
    for (const listener of this.#listeners) listener();
  }

  /** Writes in the order chosen, one at a time. */
  #writes: Promise<unknown> = Promise.resolve();
  #latest = 0;

  /**
   * Chosen on this phone: shown at once, then kept, each write after the
   * last. Only the latest choice's failure puts the switch back, to what
   * the phone last kept; an older one's leaves the newer choice shown.
   */
  async choose(on: boolean): Promise<void> {
    this.#chosen = true;
    const choice = (this.#latest += 1);
    this.#set(on);
    const write = this.#writes.then(async () => {
      await this.#store.write(on ? '1' : '0');
      this.#stored = on;
    });
    this.#writes = write.catch(() => {});
    try {
      await write;
    } catch (error) {
      if (choice === this.#latest) this.#set(this.#stored);
      throw error;
    }
  }
}
