import { describe, expect, it } from 'vite-plus/test';
import { i18n } from '../src/i18n';
import { searchSettings } from '../src/settings/search-model';
import type { SettingId } from '../src/settings/sections';
import { shownSections, type ShownSection } from '../src/settings/shown-sections';
import { settingsTextIn } from '../src/settings/text';

// Settings' search (#792): what a query finds among the settings a device
// shows, and in which order.

/** Every section, without the rows named: what a device that leaves those out shows. */
const shownWithout = (...left: SettingId[]): ShownSection[] =>
  shownSections(settingsTextIn(i18n), (id) => !left.includes(id));
const ALL = shownWithout();

/** What a query finds, as the sidebar lists it: each name with what is under it. */
const found = (query: string, sections = ALL) =>
  searchSettings(sections, query).map((result) => `${result.name} / ${result.under}`);

describe('searching Settings', () => {
  it('finds a setting by its name and by its explanation, each with its section', () => {
    expect(found('pass')).toEqual([
      'Password / Sign-in',
      'Passkeys / Sign-in',
      'Passphrase / Vault and keys',
      'Remember unlock / Vault and keys',
      'Replace my keys / Vault and keys',
    ]);
    // The others' explanations say "passphrase".
    expect(found('passphrase')).toEqual([
      'Passphrase / Vault and keys',
      'Password / Sign-in',
      'Remember unlock / Vault and keys',
      'Replace my keys / Vault and keys',
    ]);
  });

  it('says where a result leads: its section, and its row if it is a setting', () => {
    expect(searchSettings(ALL, 'remember')).toEqual([
      {
        key: 'remember-unlock',
        name: 'Remember unlock',
        under: 'Vault and keys',
        section: 'vault',
        to: '/settings/vault',
        row: 'remember-unlock',
      },
    ]);
    expect(searchSettings(ALL, 'catalog')).toEqual([
      {
        key: 'catalog',
        name: 'Catalog',
        under: 'Plugins',
        section: 'catalog',
        to: '/settings/catalog',
        row: null,
      },
    ]);
  });

  it('finds the four Plugins entries by name and by a few words each', () => {
    expect(found('installed')).toEqual(['Installed / Plugins']);
    expect(found('upload')).toEqual(['This server / Plugins']);
    expect(found('shared')).toEqual(['This server / Plugins']);
    expect(found('only me')).toEqual(['This server / Plugins']);
    expect(found('safe mode')).toEqual(['Build and test / Plugins']);
    expect(found('workshop')).toEqual(['Build and test / Plugins']);
    expect(found('development')).toEqual(['Build and test / Plugins']);
    expect(found('assistant')).toContain('Build and test / Plugins');
    expect(found('reload')).toEqual(['Build and test / Plugins']);
    expect(found('uninstall')).toEqual(['Installed / Plugins']);
    expect(found('community')).toEqual(['Catalog / Plugins']);
    // Every one of them is a plugin's.
    expect(found('plugins').slice(-4)).toEqual([
      'Installed / Plugins',
      'Catalog / Plugins',
      'This server / Plugins',
      'Build and test / Plugins',
    ]);
  });

  it('finds the other sections too, under the heading the sidebar lists them by', () => {
    expect(found('vault and keys')).toEqual([
      'Vault and keys / You',
      'Passphrase / Vault and keys',
    ]);
    expect(found('appearance')).toEqual(['Appearance / This app']);
    // Security is two sections now.
    expect(found('security')).toEqual([
      'Sign-in / You',
      'Passkeys / Sign-in',
      'Vault and keys / You',
    ]);
  });

  it('never finds a setting this device doesn’t show', () => {
    expect(found('clipping')).toEqual(['Browser clipping / Pages']);
    const browser = shownWithout('browser-clipping', 'replace-keys');
    expect(found('clipping', browser)).toEqual([]);
    expect(found('pass', browser)).toEqual([
      'Password / Sign-in',
      'Passkeys / Sign-in',
      'Passphrase / Vault and keys',
      'Remember unlock / Vault and keys',
    ]);
    const desktop = shownWithout('remember-unlock');
    expect(found('remember', desktop)).toEqual([]);
  });

  it('puts what the name says before what only the rest says', () => {
    // The section says "Locking your vault", and Remember unlock "until you lock it".
    expect(found('lock')).toEqual([
      'Lock when idle / Vault and keys',
      'Vault and keys / You',
      'Remember unlock / Vault and keys',
    ]);
    expect(found('email')).toEqual(['Email / Account', 'Account / You']);
    // Passkeys only says "security key".
    expect(found('key')).toEqual([
      'Vault and keys / You',
      'Replace my keys / Vault and keys',
      'People who replaced their keys / Vault and keys',
      'Passkeys / Sign-in',
      'Passphrase / Vault and keys',
    ]);
  });

  it('finds a word by its start, not by letters inside it', () => {
    // Not Email, for the "ai" in it, which would come first.
    expect(found('ai')).toEqual(['AI assistant / This app', 'AI provider / AI assistant']);
    // Not Catalog.
    expect(found('log')).toEqual(['Sign-in / You']);
    // Not "Typing" or "Dropping".
    expect(found('pin')).toEqual([]);
    expect(found('mail')).toEqual(['Email / Account']);
    expect(found('unlock')).toEqual([
      'Remember unlock / Vault and keys',
      'Passphrase / Vault and keys',
    ]);
  });

  it('finds every setting and every section first by its own name', () => {
    for (const section of ALL) {
      expect(searchSettings(ALL, section.title)[0]?.key, section.title).toBe(section.id);
      for (const row of section.rows)
        expect(searchSettings(ALL, row.name)[0]?.key, row.name).toBe(row.id);
    }
  });

  it('takes any case, every word in any order, and a hyphen or apostrophe typed, left out or curly', () => {
    expect(found('PASSKEYS')).toEqual(['Passkeys / Sign-in']);
    expect(found('keys replace my')).toEqual(['Replace my keys / Vault and keys']);
    expect(found('two factor')).toEqual(['Two-factor sign-in / Sign-in']);
    expect(found('two-factor')).toEqual(['Two-factor sign-in / Sign-in']);
    expect(found('  sign-in  ')).toContain('Sign-in / You');
    expect(found("wasn't them")).toEqual(['People who replaced their keys / Vault and keys']);
    expect(found('wasnt them')).toEqual(['People who replaced their keys / Vault and keys']);
    expect(found('picture’s link')).toEqual(['Avatar / Account']);
  });

  it('finds a setting by words its name and explanation don’t have', () => {
    expect(found('2fa')).toEqual(['Two-factor sign-in / Sign-in']);
    expect(found('dark mode')).toEqual(['Palette / Appearance']);
    expect(found('theme')).toEqual([
      'Plugin themes / Appearance',
      'Appearance / This app',
      'Palette / Appearance',
    ]);
  });

  it('finds nothing for nothing typed, and nothing for what no setting says', () => {
    expect(found('')).toEqual([]);
    expect(found('   ')).toEqual([]);
    expect(found('zzzz')).toEqual([]);
    // Every word must be there.
    expect(found('password zzzz')).toEqual([]);
  });

  it('keeps the other words to what the name and explanation don’t already say', () => {
    const plain = (text: string) => text.toLowerCase().replace(/-/g, ' ');
    for (const section of ALL) {
      const said = plain(`${section.title} ${section.note}`);
      for (const word of plain(section.words).split(' '))
        expect(said.split(/[^a-z0-9]+/), `${section.id}: ${word}`).not.toContain(word);
      for (const row of section.rows) {
        const told = plain(`${row.name} ${row.explanation}`).split(/[^a-z0-9]+/);
        for (const word of plain(row.words).split(' ').filter(Boolean))
          expect(told, `${row.id}: ${word}`).not.toContain(word);
      }
    }
  });
});

describe('searching Settings in another language', () => {
  it('finds a setting by its translated words, and still by the English ones', async () => {
    const norwegian = i18n.cloneInstance();
    await norwegian.changeLanguage('nb');
    const sections = shownSections(settingsTextIn(norwegian), () => true);
    const names = (query: string) => searchSettings(sections, query).map((result) => result.name);
    expect(names('språk')).toContain('Språk');
    expect(names('mørk')).toContain('Fargepalett');
    // English search words still find it, as "dark" does here.
    expect(names('dark')).toContain('Fargepalett');
    expect(searchSettings(sections, 'tema')[0]?.under).toBe('Utseende');
  });
});
