import { accountRoutes } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import { i18n } from '../src/i18n';
import { LANGUAGE_INFO, matchLanguage, type LanguageCode } from '../src/i18n/languages';
import { pseudoText } from '../src/i18n/pseudo';

// The app's languages (#918): which one System picks, the pseudo-language,
// and loading another language's catalogs.

const ALL = LANGUAGE_INFO.map((each) => each.code);

describe('the languages the app has', () => {
  it('are the ones the account may keep, English first, each named in itself', () => {
    expect(['system', ...ALL]).toEqual([...accountRoutes.LANGUAGES]);
    expect(LANGUAGE_INFO[0]).toMatchObject({ code: 'en', machine: false, shipped: true });
    expect(new Set(LANGUAGE_INFO.map((each) => each.name)).size).toBe(LANGUAGE_INFO.length);
  });
});

describe('System’s choice', () => {
  const pick = (tags: string[], offered: readonly LanguageCode[] = ALL) =>
    matchLanguage(tags, offered);

  it('takes the first device language the app has, by tag, then by language alone', () => {
    expect(pick(['de-AT', 'en'])).toBe('de');
    expect(pick(['pt-BR'])).toBe('pt-BR');
    expect(pick(['xx', 'fr-CA'])).toBe('fr');
    expect(pick(['xx'])).toBe('en');
    expect(pick([])).toBe('en');
  });

  it('reads Norwegian and Nynorsk as Bokmål, and any Portuguese as Brazil’s', () => {
    expect(pick(['no'])).toBe('nb');
    expect(pick(['nn-NO'])).toBe('nb');
    expect(pick(['nb-NO'])).toBe('nb');
    expect(pick(['pt-PT'])).toBe('pt-BR');
  });

  it('gives simplified Chinese only to simplified Chinese', () => {
    expect(pick(['zh-CN'])).toBe('zh-Hans');
    expect(pick(['zh'])).toBe('zh-Hans');
    expect(pick(['zh-Hans-HK'])).toBe('zh-Hans');
    expect(pick(['zh-TW', 'ja'])).toBe('ja');
    expect(pick(['zh-Hant'])).toBe('en');
    expect(pick(['zh-HK'])).toBe('en');
  });

  it('never picks a language not offered yet', () => {
    expect(pick(['nb', 'de'], ['en', 'de'])).toBe('de');
    expect(pick(['nb'], ['en'])).toBe('en');
  });
});

describe('the pseudo-language', () => {
  it('accents and lengthens the text, keeping placeholders and tags', () => {
    const text = pseudoText('Use {{name}} <1>here</1>');
    expect(text).toMatch(/^⟦Úšé \{\{name\}\} <1>ĥéŕé<\/1>·+⟧$/);
  });
});

describe('another language’s text', () => {
  it('loads when the language is shown, with English where it has none', async () => {
    const german = i18n.cloneInstance();
    await german.changeLanguage('de');
    expect(german.t('appearance.language.label', { ns: 'settings' })).toBe('Sprache');
    expect(german.t('groups.app', { ns: 'settings' })).toBe('Diese App');
    // Not translated yet: English shows.
    expect(german.t('rows.name.name', { ns: 'settings' })).toBe('Name');
    expect(i18n.language).toBe('en');
  });
});

describe('System under a preview', () => {
  it('still picks only a shipped language', async () => {
    const { shownFor } = await import('../src/i18n/language');
    const original = Object.getOwnPropertyDescriptor(navigator, 'languages');
    Object.defineProperty(navigator, 'languages', { value: ['nb', 'en'], configurable: true });
    try {
      // Tests run as a development build, which previews every language.
      expect(shownFor('system')).toBe('en');
      expect(shownFor('nb')).toBe('nb');
    } finally {
      if (original) Object.defineProperty(navigator, 'languages', original);
      else Reflect.deleteProperty(navigator, 'languages');
    }
  });
});
