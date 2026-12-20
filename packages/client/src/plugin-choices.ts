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
 * What a text or number field holds as it is typed and saved, as every
 * app's settings draw it: what shows, whether what was typed doesn't fit,
 * and which save says what. It is committed on blur or Enter when it
 * changed and fits, and as it goes if what was typed wasn't sent.
 *
 * A new value, from here or elsewhere (`shown`), replaces what is typed
 * only if nothing was typed since the value before, or since what was
 * sent, or it is what was typed: an earlier save landing after the field
 * went and came back leaves what was typed since. While a save is on its
 * way, any value landing leaves what is typed too, so a later save typed
 * meanwhile, which may yet fail, keeps its text.
 */
export class TypedEntry {
  /** The field as its manifest has it now: an update may change its range. */
  field: TypedField;
  #text: string;
  #wrong = false;
  /**
   * What was last sent, until it settles, so it isn't sent again by a
   * blur after Enter or by going: while it is on its way, what is typed is
   * an edit only if it differs from it, so the value stored is sent if
   * typed back. Only its own save settles it, not a value like it
   * arriving, as an earlier save of the same text may land first.
   */
  #sent: { text: string; saved: boolean } | null = null;
  /** The value shown last, as text. */
  #was: string;

  constructor(field: TypedField, shown: string) {
    this.field = field;
    this.#text = shown;
    this.#was = shown;
  }

  /** What the field shows. */
  get text(): string {
    return this.#text;
  }

  /** Whether what was last committed doesn't fit the field. */
  get wrong(): boolean {
    return this.#wrong;
  }

  /** The person typed `text`. */
  type(text: string) {
    this.#text = text;
  }

  #same = (one: string, other: string) => sameTyped(this.field, one, other);

  /** The value stored is `shown` now, as text (`typedText`). */
  shown(shown: string) {
    if (this.#was === shown) return;
    const before = this.#sent?.text ?? this.#was;
    this.#was = shown;
    if (this.#sent && !this.#sent.saved) return;
    this.#sent = null;
    if (this.#same(this.#text, before) || this.#same(this.#text, shown)) this.#text = shown;
  }

  /**
   * Commit what is typed: the value to save, with how to settle it once
   * it is saved or refused; null where there is nothing to send, or what
   * is typed doesn't fit (`wrong`).
   */
  commit(): { value: Json; settle: (saved: boolean) => void } | null {
    if (this.#same(this.#text, this.#sent?.text ?? this.#was)) {
      this.#wrong = false;
      this.#text = plainTyped(this.field, this.#text);
      return null;
    }
    const value = typedValue(this.field, this.#text);
    this.#wrong = value === null;
    if (value === null) return null;
    const mine = { text: this.#text, saved: false };
    this.#sent = mine;
    return {
      value,
      settle: (saved) => {
        if (this.#sent !== mine) return;
        // Refused, it can be sent again.
        if (!saved) this.#sent = null;
        // Saved, and its value shown already, or still, as when the value
        // stored was typed back: what is typed shows it, unless typed since.
        else if (this.#same(mine.text, this.#was)) {
          this.#sent = null;
          if (this.#same(this.#text, mine.text)) this.#text = this.#was;
        }
        // Saved before its value is shown: that value arriving settles it.
        else mine.saved = true;
      },
    };
  }
}

/**
 * The plugins off on this device only (#312) that the account still
 * approves: one removed is forgotten, so a later install starts on.
 */
export const offStill = (off: readonly string[], approved: readonly { id: string }[]) =>
  off.filter((id) => approved.some((approval) => approval.id === id));

/**
 * Whether a plugin's page access went from `was` to less in `now` (#1470):
 * some place it was given, or writing there, isn't given now. A scope is
 * kept by one for the same folder, or for its whole space, giving as much.
 * A folder now given through a folder above it counts as taken away, as no
 * tree is read here: what goes by this then starts the plugin afresh, which
 * loses nothing.
 */
export function accessNarrows(was: readonly PluginScope[], now: readonly PluginScope[]): boolean {
  return was.some(
    (scope) =>
      !now.some(
        (kept) =>
          kept.spaceId === scope.spaceId &&
          (kept.folderId === null || kept.folderId === scope.folderId) &&
          (kept.access === 'write' || scope.access === 'read'),
      ),
  );
}
