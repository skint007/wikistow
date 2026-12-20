// The library plugins turned off on this phone only (#312, #1383), as the
// web keeps those off in one browser: on this phone, by server and person,
// until turned back on. They stay on for the account, on every other device.
import type { ClientContext } from '@wikistow/client';
import type { PlainNote } from './session';

/** Whose choices they are: the server's installation and the person. */
export const offHereKey = (ctx: Pick<ClientContext, 'installationId' | 'identity'>) =>
  `${ctx.installationId}/${ctx.identity.public.id}`;

/** One session's plugins off here, as `PhonePlugins` and You's plugin screens read and change them. */
export type OffHere = {
  get(): readonly string[];
  set(pluginIds: readonly string[]): void;
};

/**
 * Every person's plugins off on this phone, in one file (`note`), by
 * `offHereKey`. Read once; a choice that can't be written stays for this
 * run of the app.
 */
export class PluginsOffHere {
  readonly #note: PlainNote;
  #kept: Map<string, string[]> | null = null;

  constructor(note: PlainNote) {
    this.#note = note;
  }

  #all(): Map<string, string[]> {
    if (this.#kept) return this.#kept;
    const kept = new Map<string, string[]>();
    try {
      const raw: unknown = JSON.parse(this.#note.read() ?? '{}');
      if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
        for (const [key, ids] of Object.entries(raw)) {
          // Lenient: an ID that isn't a string is dropped, not the rest.
          if (Array.isArray(ids))
            kept.set(
              key,
              ids.filter((id): id is string => typeof id === 'string'),
            );
        }
      }
    } catch {
      // Unreadable: none off here, as on a fresh phone.
    }
    this.#kept = kept;
    return kept;
  }

  /** The plugins off here for `key`. */
  get(key: string): readonly string[] {
    return this.#all().get(key) ?? [];
  }

  set(key: string, pluginIds: readonly string[]): void {
    const all = this.#all();
    const ids = [...new Set(pluginIds)];
    if (ids.length === 0) all.delete(key);
    else all.set(key, ids);
    try {
      if (all.size === 0) this.#note.clear();
      else this.#note.write(JSON.stringify(Object.fromEntries(all)));
    } catch {
      // Not kept: it holds for this run of the app.
    }
  }

  /** `ctx`'s session's own. */
  of(ctx: Pick<ClientContext, 'installationId' | 'identity'>): OffHere {
    const key = offHereKey(ctx);
    return { get: () => this.get(key), set: (ids) => this.set(key, ids) };
  }
}
