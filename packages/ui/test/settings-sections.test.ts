import { describe, expect, it } from 'vite-plus/test';
import {
  isSectionList,
  OLD_PLUGINS_PAGE,
  SECTION_GROUPS,
  SETTINGS_SECTIONS,
  sectionAt,
  sectionForHash,
  sectionOf,
  settingOf,
  type Setting,
  type SettingId,
} from '../src/settings/sections';

// Settings' sections (#791): one list of every section and the rows it
// holds, which the sidebar, each section's page and the old links read.

describe('the sections of Settings', () => {
  it('holds every setting in exactly one section, under a name of its own', () => {
    const rows = SETTINGS_SECTIONS.flatMap((section): readonly Setting[] => section.rows);
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
    expect(new Set(rows.map((row) => row.name)).size).toBe(rows.length);
    for (const row of rows) {
      expect(row.explanation.length).toBeGreaterThan(20);
      expect(settingOf(row.id as SettingId)).toBe(row);
    }
    // A row's name never doubles as a section's address or an old group's.
    const sections: string[] = SETTINGS_SECTIONS.map((section) => section.id);
    expect(rows.filter((row) => sections.includes(row.id))).toEqual([]);
  });

  it('lists them as the issue does', () => {
    const names = (id: Parameters<typeof sectionOf>[0]) => {
      const rows: readonly Setting[] = sectionOf(id).rows;
      return rows.map((row) => row.name);
    };
    expect(SETTINGS_SECTIONS.map((section) => section.title)).toEqual([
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
    expect(names('account')).toEqual(['Name', 'Avatar', 'Email']);
    expect(names('sign-in')).toEqual([
      'Password',
      'Two-factor sign-in',
      'Passkeys',
      'Desktop apps',
    ]);
    expect(names('vault')).toEqual([
      'Lock when idle',
      'Remember unlock',
      'Replace my keys',
      'People who replaced their keys',
    ]);
    expect(names('appearance')).toEqual(['Palette', 'Plugin themes']);
    expect(names('pages')).toEqual(['Ask before moving', 'Show properties', 'Browser clipping']);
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

  it('is Installed for the old Plugins page, and on its Library tab the entry that led there', () => {
    expect(sectionAt('/settings/plugins')).toBe('installed');
    expect(sectionAt('/settings/plugins', undefined, 'this-server')).toBe('installed');
    expect(sectionAt('/settings/plugins', 'library')).toBe('catalog');
    expect(sectionAt('/settings/plugins', 'library', 'password')).toBe('catalog');
    expect(sectionAt('/settings/plugins', 'library', 'this-server')).toBe('this-server');
    expect(sectionAt('/settings/plugins', 'library', 'build-and-test')).toBe('build-and-test');
    for (const id of ['installed', 'catalog', 'this-server', 'build-and-test'] as const) {
      const { to, search, ...rest } = OLD_PLUGINS_PAGE[id];
      expect(
        sectionAt(
          to,
          'tab' in search ? search.tab : undefined,
          'hash' in rest ? rest.hash : undefined,
        ),
      ).toBe(id);
    }
  });

  it('tells the list itself from an address Settings doesn’t have', () => {
    expect(isSectionList('/settings')).toBe(true);
    expect(isSectionList('/settings/')).toBe(true);
    expect(isSectionList('/settings/nowhere')).toBe(false);
    expect(isSectionList('/settings/vault')).toBe(false);
  });
});
