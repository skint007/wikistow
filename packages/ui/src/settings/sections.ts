import {
  FileText,
  Hammer,
  HardDrive,
  KeyRound,
  LayoutGrid,
  LogIn,
  Palette,
  Puzzle,
  Server,
  Sparkles,
  User,
  type LucideIcon,
} from 'lucide-react';

/**
 * One setting: a row of Settings. Its text is in the `settings` catalog,
 * under `rows.<id>`: `name` is the row's heading and `explanation` the
 * fuller text about it, which the row shows where the person acts on it
 * (its form, its dialog, or behind its info button). `words` are other
 * words a person might search for it by, such as "2fa", which neither its
 * name nor its explanation has; never shown. `useSettingsText` reads them.
 */
export type Setting = {
  /** Unique across Settings. `/settings/<section>#<id>` opens the row's form, if it has one. */
  id: string;
  /**
   * Kept on this device only, not with the account. Such rows sit in a card
   * of their own, headed "On this browser" or "On this computer".
   */
  here?: true;
};

/** The headings the sidebar lists its sections under; their titles are `groups.<id>` in the catalog. */
export const SECTION_GROUPS = [{ id: 'you' }, { id: 'app' }, { id: 'plugins' }] as const;

export type SectionGroup = (typeof SECTION_GROUPS)[number]['id'];

/**
 * Every section of Settings, in the sidebar's order, with the rows it
 * holds, in the order it shows them. This is the one list of what Settings
 * has: the sidebar, its search, each section's page and the old
 * `/settings#…` links all read it. A row some devices leave out is still
 * listed here; `useShownSettings` (`shown.ts`) leaves those out.
 *
 * A section's title, note and `words` are in the `settings` catalog, under
 * `sections.<id>`. The Plugins sections hold no rows: each draws its own
 * page. Search finds one by its title, its note and its `words`: other
 * words a person might search for it by, which are never shown.
 */
export const SETTINGS_SECTIONS = [
  {
    id: 'account',
    group: 'you',
    to: '/settings/account',
    icon: User,
    rows: [{ id: 'name' }, { id: 'avatar' }, { id: 'email' }, { id: 'listed' }],
  },
  {
    id: 'sign-in',
    group: 'you',
    to: '/settings/sign-in',
    icon: LogIn,
    rows: [{ id: 'password' }, { id: 'two-factor' }, { id: 'passkeys' }, { id: 'desktop-apps' }],
  },
  {
    id: 'vault',
    group: 'you',
    to: '/settings/vault',
    icon: KeyRound,
    rows: [
      { id: 'lock-when-idle', here: true },
      { id: 'remember-unlock', here: true },
      { id: 'change-passphrase' },
      { id: 'replace-keys' },
      { id: 'replaced-keys' },
    ],
  },
  {
    id: 'appearance',
    group: 'app',
    to: '/settings/appearance',
    icon: Palette,
    rows: [{ id: 'language' }, { id: 'palette' }, { id: 'plugin-themes', here: true }],
  },
  {
    id: 'pages',
    group: 'app',
    to: '/settings/pages',
    icon: FileText,
    rows: [
      { id: 'daily-notes' },
      { id: 'ask-before-moving', here: true },
      { id: 'show-properties', here: true },
      { id: 'browser-clipping', here: true },
    ],
  },
  {
    id: 'offline',
    group: 'app',
    to: '/settings/offline',
    icon: HardDrive,
    rows: [
      { id: 'keep-for-offline', here: true },
      { id: 'search-by-meaning', here: true },
    ],
  },
  {
    id: 'ai',
    group: 'app',
    to: '/settings/ai',
    icon: Sparkles,
    rows: [{ id: 'ai-provider' }],
  },
  {
    id: 'installed',
    group: 'plugins',
    to: '/settings/installed',
    icon: Puzzle,
    rows: [],
  },
  {
    id: 'catalog',
    group: 'plugins',
    to: '/settings/catalog',
    icon: LayoutGrid,
    rows: [],
  },
  {
    id: 'this-server',
    group: 'plugins',
    to: '/settings/this-server',
    icon: Server,
    rows: [],
  },
  {
    id: 'build-and-test',
    group: 'plugins',
    to: '/settings/build-and-test',
    icon: Hammer,
    rows: [],
  },
] as const satisfies readonly {
  id: string;
  group: SectionGroup;
  to: string;
  icon: LucideIcon;
  rows: readonly Setting[];
}[];

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];
export type SectionId = SettingsSection['id'];
export type SettingId = SettingsSection['rows'][number]['id'];

/** The section with this ID. */
export const sectionOf = <Id extends SectionId>(id: Id) =>
  SETTINGS_SECTIONS.find((section) => section.id === id) as Extract<SettingsSection, { id: Id }>;

const ROWS: ReadonlyMap<string, Setting & { id: SettingId }> = new Map(
  SETTINGS_SECTIONS.flatMap((section) => section.rows.map((row) => [row.id, row] as const)),
);

/** The setting with this ID. Its text comes from `useSettingsText`. */
export const settingOf = (id: SettingId) => ROWS.get(id) as Setting & { id: SettingId };

/**
 * The groups Settings had as one page, which other places linked to as
 * `/settings#<group>`, and the section that now holds most of each.
 */
const OLD_GROUPS: ReadonlyMap<string, SectionId> = new Map([
  ['account', 'account'],
  ['security', 'sign-in'],
  ['appearance', 'appearance'],
  ['pages', 'pages'],
  ['plugins', 'installed'],
  ['ai', 'ai'],
]);

/**
 * Where a `/settings#<hash>` link from before sections leads: the section
 * for an old group's name, or the section holding the row of that name,
 * with the hash kept so the row's form opens. Null for any other hash.
 */
export function sectionForHash(
  hash: string,
): { to: SettingsSection['to']; hash?: SettingId } | null {
  const group = OLD_GROUPS.get(hash);
  if (group) return { to: sectionOf(group).to };
  for (const section of SETTINGS_SECTIONS) {
    const row = section.rows.find((each) => each.id === hash);
    if (row) return { to: section.to, hash: row.id };
  }
  return null;
}

/** Whether an address is `/settings` itself, which shows the list of sections. */
export const isSectionList = (pathname: string) => pathname.replace(/\/+$/, '') === '/settings';

/**
 * The section an address under `/settings` shows, or null for the list
 * itself (`/settings`) and for an address Settings doesn't have. A page
 * under a section, such as one plugin's under Installed, is that section's.
 */
export function sectionAt(pathname: string): SectionId | null {
  const path = pathname.replace(/\/+$/, '');
  return SETTINGS_SECTIONS.find(({ to }) => path === to || path.startsWith(`${to}/`))?.id ?? null;
}
