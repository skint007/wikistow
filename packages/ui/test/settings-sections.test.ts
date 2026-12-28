import { describe, expect, it } from 'vite-plus/test';
import { i18n } from '../src/i18n';
import {
  isSectionList,
  SECTION_GROUPS,
  SETTINGS_SECTIONS,
  sectionAt,
  sectionForHash,
  sectionOf,
  settingOf,
  type Setting,
  type SettingId,
} from '../src/settings/sections';
import { shownSections } from '../src/settings/shown-sections';
import { settingsTextIn } from '../src/settings/text';

// Every section and row with its English text from the catalog.
const SHOWN = shownSections(settingsTextIn(i18n), () => true);

// Settings' sections (#791): one list of every section and the rows it
// holds, which the sidebar, each section's page and the old links read.

describe('the sections of Settings', () => {
  it('holds every setting in exactly one section, under a name of its own', () => {
    const rows = SETTINGS_SECTIONS.flatMap((section): readonly Setting[] => section.rows);
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
    for (const row of rows) expect(settingOf(row.id as SettingId)).toBe(row);
    // Each with text of its own in the catalog.
    const named = SHOWN.flatMap((section) => section.rows);
    expect(new Set(named.map((row) => row.name)).size).toBe(rows.length);
    for (const row of named) {
      expect(row.name, row.id).not.toBe('');
      expect(row.explanation.length, row.id).toBeGreaterThan(20);
    }
    for (const section of SHOWN) {
      expect(section.title, section.id).not.toBe('');
      expect(section.note, section.id).not.toBe('');
      expect(section.groupTitle, section.id).not.toBe('');
    }
    // A row's name never doubles as a section's address or an old group's.
    const sections: string[] = SETTINGS_SECTIONS.map((section) => section.id);
    expect(rows.filter((row) => sections.includes(row.id))).toEqual([]);
  });

  it('lists them as the issue does', () => {
    const names = (id: Parameters<typeof sectionOf>[0]) =>
      SHOWN.find((section) => section.id === id)?.rows.map((row) => row.name);
    expect(SHOWN.map((section) => section.title)).toEqual([
      'Account',
      'Sign-in',
      'Vault and keys',
      'Appearance',
      'Pages',
      'Offline and search',
      'AI assistant',
      'Installed',
      'Catalog',
      'This server',
      'Build and test',
    ]);
    expect(names('account')).toEqual(['Name', 'Avatar', 'Email', 'Show me in the list of people']);
    expect(names('sign-in')).toEqual([
      'Password',
      'Two-factor sign-in',
      'Passkeys',
      'Desktop and phone apps',
    ]);
    expect(names('vault')).toEqual([
      'Lock when idle',
      'Remember unlock',
      'Passphrase',
      'Replace my keys',
      'People who replaced their keys',
    ]);
    expect(names('appearance')).toEqual(['Language', 'Palette', 'Plugin themes']);
    expect(names('pages')).toEqual([
      'Daily notes',
      'Ask before moving',
      'Show properties',
      'Browser clipping',
    ]);
    expect(names('offline')).toEqual(['Keep for offline', 'Search by meaning']);
    expect(names('ai')).toEqual(['AI provider']);
    // Every section sits under one of the sidebar's headings, at its own address.
    const groups: string[] = SECTION_GROUPS.map((group) => group.id);
    for (const section of SETTINGS_SECTIONS) {
      expect(groups).toContain(section.group);
      expect(section.to).toBe(`/settings/${section.id}`);
    }
  });

  it('keeps rows kept on the device together, so each section has at most two cards', () => {
    for (const section of SETTINGS_SECTIONS) {
      const rows: readonly Setting[] = section.rows;
      const here = rows.map((row) => row.here === true);
      const changes = here.filter((each, index) => index > 0 && each !== here[index - 1]).length;
      expect(changes, section.id).toBeLessThanOrEqual(1);
    }
  });
});

describe('links from before Settings had sections', () => {
  it('opens the section that holds most of an old group', () => {
    expect(sectionForHash('account')).toEqual({ to: '/settings/account' });
    expect(sectionForHash('security')).toEqual({ to: '/settings/sign-in' });
    expect(sectionForHash('appearance')).toEqual({ to: '/settings/appearance' });
    expect(sectionForHash('pages')).toEqual({ to: '/settings/pages' });
    expect(sectionForHash('plugins')).toEqual({ to: '/settings/installed' });
    expect(sectionForHash('ai')).toEqual({ to: '/settings/ai' });
  });

  it('opens a row’s section, keeping the hash that opens its form', () => {
    expect(sectionForHash('password')).toEqual({ to: '/settings/sign-in', hash: 'password' });
    expect(sectionForHash('two-factor')).toEqual({ to: '/settings/sign-in', hash: 'two-factor' });
    expect(sectionForHash('passkeys')).toEqual({ to: '/settings/sign-in', hash: 'passkeys' });
    expect(sectionForHash('name')).toEqual({ to: '/settings/account', hash: 'name' });
    expect(sectionForHash('email')).toEqual({ to: '/settings/account', hash: 'email' });
    expect(sectionForHash('replace-keys')).toEqual({ to: '/settings/vault', hash: 'replace-keys' });
  });

  it('leaves any other hash, and none, alone', () => {
    expect(sectionForHash('')).toBeNull();
    expect(sectionForHash('nothing-here')).toBeNull();
    expect(sectionForHash('constructor')).toBeNull();
    expect(sectionForHash('__proto__')).toBeNull();
  });
});

describe('the section an address shows', () => {
  it('is none for the list itself', () => {
    expect(sectionAt('/settings')).toBeNull();
    expect(sectionAt('/settings/')).toBeNull();
  });

  it('is the section of that address, and of any page under it', () => {
    expect(sectionAt('/settings/vault')).toBe('vault');
    expect(sectionAt('/settings/sign-in/')).toBe('sign-in');
    expect(sectionAt('/settings/installed/note-refactor')).toBe('installed');
    expect(sectionAt('/settings/pagesetup')).toBeNull();
    expect(sectionAt('/settings/nowhere')).toBeNull();
  });

  it('is each Plugins entry’s own, and none for the old Plugins page, which only leads on', () => {
    for (const id of ['installed', 'catalog', 'this-server', 'build-and-test'] as const)
      expect(sectionAt(sectionOf(id).to)).toBe(id);
    expect(sectionAt('/settings/plugins')).toBeNull();
  });

  it('tells the list itself from an address Settings doesn’t have', () => {
    expect(isSectionList('/settings')).toBe(true);
    expect(isSectionList('/settings/')).toBe(true);
    expect(isSectionList('/settings/nowhere')).toBe(false);
    expect(isSectionList('/settings/vault')).toBe(false);
  });
});
