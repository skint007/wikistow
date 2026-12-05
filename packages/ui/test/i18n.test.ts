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
    // A key the language lacks shows its English.
    german.addResource('en', 'settings', 'test.onlyEnglish', 'Only in English');
    expect(german.t('test.onlyEnglish' as 'groups.app', { ns: 'settings' })).toBe(
      'Only in English',
    );
    expect(i18n.language).toBe('en');
  });
});

describe('System', () => {
  // Every language the app has is shipped (#927), so System offers each.
  const onDevice = (languages: string[], run: () => void) => {
    const original = Object.getOwnPropertyDescriptor(navigator, 'languages');
    Object.defineProperty(navigator, 'languages', { value: languages, configurable: true });
    try {
      run();
    } finally {
      if (original) Object.defineProperty(navigator, 'languages', original);
      else Reflect.deleteProperty(navigator, 'languages');
    }
  };

  it('picks the first of the browser’s languages the app ships', async () => {
    const { shownFor } = await import('../src/i18n/language');
    expect(LANGUAGE_INFO.every((each) => each.shipped)).toBe(true);
    onDevice(['nb-NO', 'en'], () => expect(shownFor('system')).toBe('nb'));
    onDevice(['xx', 'ja-JP', 'de'], () => expect(shownFor('system')).toBe('ja'));
    onDevice(['zh-TW', 'xx'], () => expect(shownFor('system')).toBe('en'));
    // A language picked shows whatever the browser's are.
    onDevice(['nb', 'en'], () => expect(shownFor('ko')).toBe('ko'));
  });
});
