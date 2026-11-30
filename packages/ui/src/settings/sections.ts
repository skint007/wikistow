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
 * One setting: a row of Settings. `name` is the row's heading and
 * `explanation` the fuller text about it, which the row shows where the
 * person acts on it (its form, its dialog, or behind its info button).
 * Search reads both, and its `words`.
 */
export type Setting = {
  /** Unique across Settings. `/settings/<section>#<id>` opens the row's form, if it has one. */
  id: string;
  name: string;
  explanation: string;
  /**
   * Other words a person might search for it by, which neither its name nor
   * its explanation has, such as "2fa". Never shown.
   */
  words?: string;
  /**
   * Kept on this device only, not with the account. Such rows sit in a card
   * of their own, headed "On this browser" or "On this computer".
   */
  here?: true;
};

/** The headings the sidebar lists its sections under. */
export const SECTION_GROUPS = [
  { id: 'you', title: 'You' },
  { id: 'app', title: 'This app' },
  { id: 'plugins', title: 'Plugins' },
] as const;

export type SectionGroup = (typeof SECTION_GROUPS)[number]['id'];

/**
 * Every section of Settings, in the sidebar's order, with the rows it
 * holds, in the order it shows them. This is the one list of what Settings
 * has: the sidebar, its search, each section's page and the old
 * `/settings#…` links all read it. A row some devices leave out is still
 * listed here; `useShownSettings` (`shown.ts`) leaves those out.
 *
 * The Plugins sections hold no rows: each draws its own page. Search finds
 * one by its title, its note and its `words`: other words a person might
 * search for it by, which are never shown.
 */
export const SETTINGS_SECTIONS = [
  {
    id: 'account',
    group: 'you',
    to: '/settings/account',
    title: 'Account',
    note: 'How people see you, and your email',
    words: 'profile',
    icon: User,
    rows: [
      {
        id: 'name',
        name: 'Name',
        explanation:
          'People see it when they share with you. Nobody else on this server can use the same name.',
        words: 'username display',
      },
      {
        id: 'avatar',
        name: 'Avatar',
        explanation:
          'A picture, or your initial on a colour. Anyone with the picture’s link can see it.',
        words: 'photo profile image',
      },
      {
        id: 'email',
        name: 'Email',
        explanation:
          'You sign in with it, and mail about your account goes there. A new address works once you open the link we send to it.',
      },
    ],
  },
  {
    id: 'sign-in',
    group: 'you',
    to: '/settings/sign-in',
    title: 'Sign-in',
    note: 'How you sign in, and where you are signed in',
    words: 'security login',
    icon: LogIn,
    rows: [
      {
        id: 'password',
        name: 'Password',
        explanation:
          'Changing it signs you out everywhere else. Your vault passphrase stays the same.',
      },
      {
        id: 'two-factor',
        name: 'Two-factor sign-in',
        explanation:
          'A code from an authenticator app at every sign-in, with backup codes for when you lose your phone.',
        words: '2fa mfa totp otp verification',
      },
      {
        id: 'passkeys',
        name: 'Passkeys',
        explanation:
          'Sign in with a fingerprint, face or security key, without the password or a code.',
        words: 'webauthn biometric',
      },
      {
        id: 'desktop-apps',
        name: 'Desktop apps',
        explanation:
          'Computers signed in with the WikiStow desktop app. Signing one out here ends its session there.',
        words: 'devices sessions',
      },
    ],
  },
  {
    id: 'vault',
    group: 'you',
    to: '/settings/vault',
    title: 'Vault and keys',
    note: 'Locking your vault, and the keys that open it',
    words: 'security encryption',
    icon: KeyRound,
    rows: [
      {
        id: 'lock-when-idle',
        name: 'Lock when idle',
        explanation: 'Locks the vault with nobody using WikiStow. Typing is saved first.',
        words: 'timeout autolock inactive',
        here: true,
      },
      {
        id: 'remember-unlock',
        name: 'Remember unlock',
        explanation:
          'Opens your vault on later visits without the passphrase, until you lock it or sign out. Anyone who can use this browser profile can read it.',
        here: true,
      },
      {
        id: 'replace-keys',
        name: 'Replace my keys',
        explanation:
          'If your keys may have leaked, make new ones. You choose a new passphrase and get a new recovery key.',
        words: 'rotate compromised stolen',
      },
      {
        id: 'replaced-keys',
        name: 'People who replaced their keys',
        explanation:
          'This app followed them to their new keys. Check a new fingerprint with them, or say it wasn’t them.',
        words: 'contacts verify',
      },
    ],
  },
  {
    id: 'appearance',
    group: 'app',
    to: '/settings/appearance',
    title: 'Appearance',
    note: 'How WikiStow looks',
    words: 'theme look',
    icon: Palette,
    rows: [
      {
        id: 'palette',
        name: 'Palette',
        explanation:
          'Light, Midnight slate, Warm charcoal or OLED black, or whichever your system uses. It follows your account, on every device.',
        words: 'theme dark mode colours colors',
      },
      {
        id: 'plugin-themes',
        name: 'Plugin themes',
        explanation: 'Themes your plugins add. Preview one before you use it.',
        here: true,
      },
    ],
  },
  {
    id: 'pages',
    group: 'app',
    to: '/settings/pages',
    title: 'Pages',
    note: 'Working with pages and folders',
    words: 'notes documents',
    icon: FileText,
    rows: [
      {
        id: 'ask-before-moving',
        name: 'Ask before moving',
        explanation:
          'Dropping a page or folder opens Move to…, for you to press Move. Off, a drop moves it at once, with Undo.',
        words: 'drag confirm',
        here: true,
      },
      {
        id: 'show-properties',
        name: 'Show properties',
        explanation: 'Starts a page’s properties open, not collapsed to one line.',
        words: 'tags fields',
        here: true,
      },
      {
        id: 'browser-clipping',
        name: 'Browser clipping',
        explanation:
          'Whether the WikiStow extension in your browser can save pages to this computer as drafts.',
        words: 'web clipper',
        here: true,
      },
    ],
  },
  {
    id: 'offline',
    group: 'app',
    to: '/settings/offline',
    title: 'Offline and search',
    note: 'What this device keeps',
    words: 'storage',
    icon: HardDrive,
    rows: [
      {
        id: 'keep-for-offline',
        name: 'Keep for offline',
        explanation:
          'Every page, or only the pages you open here. Pages stay readable on this device after someone removes your access, until the app is back online.',
        words: 'download sync',
        here: true,
      },
      {
        id: 'search-by-meaning',
        name: 'Search by meaning',
        explanation:
          'Finds pages close in meaning to what you search for, below the pages with its words. It indexes your pages in the background on this device, and nothing you search for or write leaves it. Turning it off deletes that index.',
        words: 'semantic',
        here: true,
      },
    ],
  },
  {
    id: 'ai',
    group: 'app',
    to: '/settings/ai',
    title: 'AI assistant',
    note: 'Set up by whoever runs the server',
    words: 'chat',
    icon: Sparkles,
    rows: [
      {
        id: 'ai-provider',
        name: 'AI provider',
        explanation:
          'The AI provider this server sends the assistant’s conversations to, its model, a connection check, and where your messages go.',
        words: 'llm',
      },
    ],
  },
  {
    id: 'installed',
    group: 'plugins',
    to: '/settings/installed',
    title: 'Installed',
    note: 'The plugins you installed',
    words: 'manage update remove uninstall page access shortcuts',
    icon: Puzzle,
    rows: [],
  },
  {
    id: 'catalog',
    group: 'plugins',
    to: '/settings/catalog',
    title: 'Catalog',
    note: 'Plugins from the public plugin catalog',
    words: 'community browse find install add',
    icon: LayoutGrid,
    rows: [],
  },
  {
    id: 'this-server',
    group: 'plugins',
    to: '/settings/this-server',
    title: 'This server',
    note: 'Plugins that people on this server uploaded',
    words: 'upload library shared',
    icon: Server,
    rows: [],
  },
  {
    id: 'build-and-test',
    group: 'plugins',
    to: '/settings/build-and-test',
    title: 'Build and test',
    note: 'For making plugins, and for when one misbehaves',
    words: 'development folder workshop safe mode broken',
    icon: Hammer,
    rows: [],
  },
] as const satisfies readonly {
  id: string;
  group: SectionGroup;
  to: string;
  title: string;
  note: string;
  words: string;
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

/** The setting with this ID: its name and its explanation. */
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

/** The Plugins sections that have no page of their own yet, and show the old Plugins page. */
type OnOldPage = 'installed' | 'catalog' | 'this-server' | 'build-and-test';

/** What the old Plugins page's address says beside its path. */
export type OldPluginsSearch = {
  tab?: 'library' | undefined;
  /** Which sidebar entry opened the Library tab, where it wasn't Catalog. */
  section?: 'this-server' | 'build-and-test' | undefined;
};

/**
 * Where a Plugins section leads until it has a page of its own (#793 to
 * #795): the Plugins page from before sections, on its Installed tab or
 * its Library tab. This server and Build and test share the Library tab
 * with Catalog, so the address says which of them was asked for.
 */
export const OLD_PLUGINS_PAGE = {
  installed: { to: '/settings/plugins', search: {} },
  catalog: { to: '/settings/plugins', search: { tab: 'library' } },
  'this-server': { to: '/settings/plugins', search: { tab: 'library', section: 'this-server' } },
  'build-and-test': {
    to: '/settings/plugins',
    search: { tab: 'library', section: 'build-and-test' },
  },
} as const satisfies Record<OnOldPage, { to: '/settings/plugins'; search: OldPluginsSearch }>;

/** Whether an address is `/settings` itself, which shows the list of sections. */
export const isSectionList = (pathname: string) => pathname.replace(/\/+$/, '') === '/settings';

/**
 * The section an address under `/settings` shows, or null for the list
 * itself (`/settings`) and for an address Settings doesn't have. A page
 * under a section, such as one plugin's under Installed, is that
 * section's. The old Plugins page is Installed's, and on its Library tab
 * Catalog's, or whichever of This server and Build and test its address names.
 */
export function sectionAt(
  pathname: string,
  search: { tab?: unknown; section?: unknown } = {},
): SectionId | null {
  const path = pathname.replace(/\/+$/, '');
  if (path === '/settings/plugins') {
    if (search.tab !== 'library') return 'installed';
    return search.section === 'this-server' || search.section === 'build-and-test'
      ? search.section
      : 'catalog';
  }
  return SETTINGS_SECTIONS.find(({ to }) => path === to || path.startsWith(`${to}/`))?.id ?? null;
}
