// A plugin's choices under You → Installed (#1383), as the web's plugin
// pane makes them: its page access, its declared settings, and Off on this
// phone. The rules are the client library's (`@wikistow/client/plugin-manage`):
// which places it can be given, capped by its manifest, and how settings
// are checked. What is sent, and how the phone says it, is here; the
// screen's parts are `screens/PluginChoices.tsx`.
import type { ClientContext } from '@wikistow/client';
import {
  accessPlaces,
  checkedSettings,
  type AccessPlace,
  type Json,
  type SettingField,
} from '@wikistow/client/plugin-manage';
import type { InstalledPlugin, PluginScope } from '@wikistow/contracts';
import { openedName, shown } from './pages';
import { approvalsOf } from './plugin-settings';
import { filled, type Words } from './words';

export type ChoiceWords = Words['pluginChoices'];

type Metadata = Parameters<typeof openedName>[0];

/** A space and its folders, as the Pages tab lists them, for the places a plugin can be given. */
export type SpaceFolders = {
  spaceId: string;
  /** The space's metadata where the person holds it; null for one they hold only folders of. */
  space: { metadata: Metadata } | null;
  folders: readonly { id: string; parentId: string | null; metadata: Metadata }[];
};

/**
 * Every space and folder the person can give a plugin, by path, as the
 * web's Page access picker lists them (`accessPlaces`), in the phone's words.
 */
export function placesOf(
  w: ChoiceWords,
  unreadable: string,
  spaces: readonly SpaceFolders[],
): AccessPlace[] {
  return accessPlaces(
    spaces.map(({ spaceId, space, folders }) => ({
      spaceId,
      top: space ? shown(openedName(space.metadata) ?? w.unnamed) : null,
      folders: folders.map((folder) => {
        const name = openedName(folder.metadata);
        return {
          id: folder.id,
          parentId: folder.parentId,
          name: name === null ? null : shown(name),
        };
      }),
    })),
    { wholeSpace: (name) => filled(w.wholeSpace, { name }), unreadable: () => unreadable },
  );
}

/** The spaces to list places in: the person's own, then those shared with them, each once. */
export const spaceIdsOf = (
  spaces: readonly { id: string }[],
  shared: readonly { share: { spaceId: string } }[],
): string[] => [
  ...new Set([...spaces.map((space) => space.id), ...shared.map((item) => item.share.spaceId)]),
];

/** A line of the plugin's page access: "Notes: read". */
export const scopeLine = (w: ChoiceWords, place: string, access: PluginScope['access']) =>
  filled(access === 'write' ? w.lineWrite : w.lineRead, { place });

const client = () => import('@wikistow/client');

/** Replace a plugin's page access for the account, on every device. */
export async function setAccess(
  ctx: ClientContext,
  pluginId: string,
  scopes: readonly PluginScope[],
) {
  const { pluginOperations } = await client();
  await pluginOperations.setPluginAccess(ctx, pluginId, scopes);
}

/** A plugin's settings as the account's record holds them now, without its declared defaults. */
export const storedSettings = (ctx: ClientContext, pluginId: string): Record<string, Json> =>
  approvalsOf(ctx).find(({ id }) => id === pluginId)?.settings ?? {};

/**
 * Settings changes, one after another in a session, as the web's runtime
 * keeps them: each is checked against what the one before it left
 * (`checkedSettings`), and sent only then. Until a field's last change
 * settles, its value is that change's (`queued`): what every control of
 * it shows and compares with, on any screen, opened again too, so the
 * last change made is the one that holds.
 */
export class SettingsSaves {
  #last: Promise<unknown> = Promise.resolve();
  /** Each field's last change not settled yet, by `<pluginId>\n<key>`, with its number. */
  readonly #queued = new Map<string, { value: Json; at: number }>();
  #count = 0;
  readonly #listeners = new Set<() => void>();
  /** How many times each plugin's changes were forgotten (`forget`), by its ID. */
  readonly #forgotten = new Map<string, number>();

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  /** How many times what is queued changed: what controls draw again by. */
  changes = () => this.#count;

  /** The values of `pluginId`'s fields whose last change hasn't settled. */
  queued(pluginId: string): Record<string, Json> {
    const out: Record<string, Json> = {};
    for (const [at, { value }] of this.#queued) {
      const [id, key] = at.split('\n') as [string, string];
      if (id === pluginId) out[key] = value;
    }
    return out;
  }

  /**
   * `pluginId` is being removed: its changes not sent yet are never sent,
   * and show no more, so none reaches an install of it made after.
   */
  forget(pluginId: string) {
    this.#forgotten.set(pluginId, (this.#forgotten.get(pluginId) ?? 0) + 1);
    for (const at of [...this.#queued.keys()])
      if (at.startsWith(`${pluginId}\n`)) this.#queued.delete(at);
    this.#told();
  }

  #told() {
    this.#count += 1;
    for (const listener of [...this.#listeners]) listener();
  }

  /**
   * Set `patch` of `plugin`'s settings, checked against its manifest's
   * fields. Resolves once it is kept; rejects with why it wasn't.
   */
  save(ctx: ClientContext, plugin: InstalledPlugin, patch: Record<string, Json>): Promise<void> {
    const id = plugin.manifest.id;
    const at = (this.#count += 1);
    const keys = Object.keys(patch).map((key) => `${id}\n${key}`);
    for (const [index, key] of Object.keys(patch).entries())
      this.#queued.set(keys[index]!, { value: patch[key]!, at });
    this.#told();
    const install = this.#forgotten.get(id) ?? 0;
    const done = this.#last.then(async () => {
      // Forgotten since, as its plugin was removed: not sent.
      if ((this.#forgotten.get(id) ?? 0) !== install) return;
      const { pluginOperations } = await client();
      const value = checkedSettings(plugin.manifest.settings, storedSettings(ctx, id), (kept) => ({
        ...kept,
        ...patch,
      }));
      await pluginOperations.setPluginSettings(ctx, id, value);
    });
    const settled = () => {
      let any = false;
      for (const key of keys) {
        if (this.#queued.get(key)?.at !== at) continue;
        this.#queued.delete(key);
        any = true;
      }
      if (any) this.#told();
    };
    done.then(settled, settled);
    this.#last = done.catch(() => {});
    return done;
  }
}

const saves = new WeakMap<ClientContext, SettingsSaves>();

/** The session's `SettingsSaves`. */
export function settingsSavesIn(ctx: ClientContext): SettingsSaves {
  let own = saves.get(ctx);
  if (!own) {
    own = new SettingsSaves();
    saves.set(ctx, own);
  }
  return own;
}

/** What a number field asks for when what was typed doesn't fit: "Enter a number from 1 to 10." */
export function enterText(w: ChoiceWords, field: SettingField): string {
  const { min, max } = field.type === 'number' ? field : {};
  if (min !== undefined && max !== undefined)
    return filled(w.enterBetween, { min: String(min), max: String(max) });
  if (min !== undefined) return filled(w.enterFrom, { min: String(min) });
  if (max !== undefined) return filled(w.enterTo, { max: String(max) });
  return w.enter;
}
