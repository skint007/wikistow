// A plugin's choices for the open account, as every app makes them (#1383):
// its page access, the places it can be given, and its settings, checked
// against its manifest. The web's Settings → Installed and the phone's
// You → Installed both go by these rules, and each says them in its own
// words. Pure, with nothing that loads libsodium (`plugin-manage.ts`).
import type { PluginScope } from '@wikistow/contracts';
import { PluginError, SETTINGS_LIMIT, type Json, type PageAccess } from '@wikistow/plugin-sdk';
import {
  misfit,
  settingFits,
  settingsFit,
  SettingsValue,
  type SettingField,
} from '@wikistow/plugin-sdk/manifest';
import { folderChain, foldersById } from './sharing-model.ts';

type Settings = Record<string, Json>;

/** A space or folder a plugin can be given, as the Page access picker lists it. */
export type AccessPlace = {
  /** `<spaceId>:<folderId>`, or `<spaceId>:` for the whole space. */
  value: string;
  label: string;
  spaceId: string;
  folderId: string | null;
};

/**
 * Every place in `spaces`, in their order: the whole space when this
 * person holds it (`top` is its name), then each folder its tree lists, by
 * its path, under the space's name when they hold it. `words` names the
 * whole space and a folder whose name couldn't be opened.
 */
export function accessPlaces(
  spaces: readonly {
    spaceId: string;
    /** The space's name, or null for one they hold only folders of. */
    top: string | null;
    folders: readonly { id: string; parentId: string | null; name: string | null }[];
  }[],
  words: { wholeSpace: (name: string) => string; unreadable: () => string },
): AccessPlace[] {
  return spaces.flatMap(({ spaceId, top, folders }) => {
    const byId = foldersById(folders);
    return [
      ...(top === null
        ? []
        : [{ value: `${spaceId}:`, label: words.wholeSpace(top), spaceId, folderId: null }]),
      ...folders.map((folder) => ({
        value: `${spaceId}:${folder.id}`,
        label: [
          ...(top === null ? [] : [top]),
          ...folderChain(byId, folder.id).map((f) => f.name ?? words.unreadable()),
        ].join(' / '),
        spaceId,
        folderId: folder.id,
      })),
    ];
  });
}

/** `scope`'s place among `places`, or null where it is no longer one of them, as a folder deleted. */
export const placeOf = (places: readonly AccessPlace[], scope: PluginScope): AccessPlace | null =>
  places.find((place) => place.spaceId === scope.spaceId && place.folderId === scope.folderId) ??
  null;

/**
 * `scopes` with `place` given at `access`, in place of what it had there,
 * capped by what its manifest asks for (`most`): only reading, unless it
 * asks to write.
 */
export function withScope(
  scopes: readonly PluginScope[],
  place: Pick<AccessPlace, 'spaceId' | 'folderId'>,
  access: PluginScope['access'],
  most: PageAccess,
): PluginScope[] {
  const scope: PluginScope = {
    spaceId: place.spaceId,
    folderId: place.folderId,
    access: most === 'write' ? access : 'read',
  };
  const others = scopes.filter(
    (other) => other.spaceId !== scope.spaceId || other.folderId !== scope.folderId,
  );
  return [...others, scope];
}

/**
 * The settings to keep after a change, checked as the web's runtime checks
 * every change, the person's and the plugin's own: `next` is given what is
 * stored without the values its fields no longer take (an update changed a
 * field), which read as defaults, so they go rather than failing every
 * change after. Throws the plugin's refusal for one that isn't a JSON
 * object, is over `SETTINGS_LIMIT`, or holds a value a field doesn't take.
 */
export function checkedSettings(
  fields: readonly SettingField[] | undefined,
  stored: Settings,
  next: (fitting: Settings) => unknown,
): Settings {
  const fitting = Object.fromEntries(
    Object.entries(stored).filter(([key, value]) => {
      const field = fields?.find((declared) => declared.key === key);
      return !field || settingFits(field, value);
    }),
  );
  const read = SettingsValue.safeParse(next(fitting));
  if (!read.success) throw new PluginError('invalid', 'Settings are a JSON object');
  const value = read.data;
  if (!settingsFit(value))
    throw new PluginError('too-large', `Settings hold at most ${SETTINGS_LIMIT / 1024} KB`);
  const wrong = misfit(fields, value);
  if (wrong) throw new PluginError('invalid', `${wrong.label} can’t be that value`);
  return value;
}

/** A text or number field, as the app draws it. */
export type TypedField = Extract<SettingField, { type: 'text' | 'number' }>;

/** Whether two texts typed in `field` give the same value: `7.0` is 7. */
export const sameTyped = (field: TypedField, one: string, other: string) =>
  one === other ||
  (field.type === 'number' &&
    one.trim() !== '' &&
    other.trim() !== '' &&
    Number(one) === Number(other));

/** What is typed in `field`, as the value stored would show it: `05` as 5. */
export const plainTyped = (field: TypedField, typed: string) =>
  field.type === 'number' && typed.trim() !== '' ? String(Number(typed)) : typed;

/** The value typed in `field`, or null where it doesn't take it, as a number out of its range. */
export function typedValue(field: TypedField, typed: string): Json | null {
  if (field.type === 'text') return typed;
  if (typed.trim() === '') return null;
  const value = Number(typed);
  return settingFits(field, value) ? value : null;
}

/** A setting's value as its text field shows it. */
export const typedText = (value: Json | undefined) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : '';

/**
 * The plugins off on this device only (#312) that the account still
 * approves: one removed is forgotten, so a later install starts on.
 */
export const offStill = (off: readonly string[], approved: readonly { id: string }[]) =>
  off.filter((id) => approved.some((approval) => approval.id === id));
