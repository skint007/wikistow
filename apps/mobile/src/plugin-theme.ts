// The plugin theme chosen on this phone (#1270), as the web keeps the one
// chosen in a browser (`packages/ui/src/theme/plugin-theme.ts`): on this
// device only, every other keeping the account's palette, and shown while
// its plugin is turned on and offers it (`chosenTheme`). Choosing a
// built-in palette leaves it. Kept apart from the screens, so it runs in
// Node's tests.
import { readThemeChoice, type ThemeChoice } from '@wikistow/client/plugin-themes';
import type { ChoiceStore } from './show-properties';

/** A theme a running plugin offers, with its stylesheet read. */
export type PhoneTheme = {
  pluginId: string;
  pluginName: string;
  id: string;
  name: string;
  base: 'light' | 'dark';
  css: string;
};

/** What the phone kept, or none for anything it can't read. */
function readKept(text: string | null): ThemeChoice | null {
  try {
    return text === null ? null : readThemeChoice(JSON.parse(text));
  } catch {
    return null;
  }
}

/** The theme chosen here, read once from `store`, and whoever follows it. */
export class PluginThemeChoice {
  #chosen: ThemeChoice | null = null;
  #changed = false;
  readonly #listeners = new Set<() => void>();
  readonly #store: ChoiceStore;
  /** Writes in the order chosen, one at a time. */
  #writes: Promise<unknown> = Promise.resolve();
  /** The read from the store, which a choice made before it lands outlasts. */
  readonly read: Promise<void>;

  constructor(store: ChoiceStore) {
    this.#store = store;
    this.read = store.read().then(
      (text) => {
        if (!this.#changed) this.#set(readKept(text));
      },
      () => {},
    );
  }

  readonly get = () => this.#chosen;

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  #set(next: ThemeChoice | null) {
    const same =
      next?.pluginId === this.#chosen?.pluginId && next?.themeId === this.#chosen?.themeId;
    if (same) return;
    this.#chosen = next;
    for (const listener of this.#listeners) listener();
  }

  /**
   * Show `next` on this phone from now on, or with null, the palette: at
   * once, then kept, each write after the last. One that can't be kept
   * still shows until the app starts again.
   */
  choose(next: ThemeChoice | null): Promise<void> {
    this.#changed = true;
    this.#set(next);
    const text = next ? JSON.stringify(next) : '';
    const write = this.#writes.then(() => this.#store.write(text)).catch(() => {});
    this.#writes = write;
    return write;
  }
}
