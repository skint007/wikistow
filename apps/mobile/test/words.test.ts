import { describe, expect, it } from 'vite-plus/test';
import languages from '../../../packages/ui/src/locales/languages.json';
import { catalogFor, filled, problemText, wordsFor } from '../src/words.ts';

describe('catalogFor', () => {
  it('finds the catalog for a language as a phone names it', () => {
    const cases: [string, string][] = [
      ['en', 'en'],
      ['en-GB', 'en'],
      ['de-AT', 'de'],
      ['pt-BR', 'pt-BR'],
      ['pt-PT', 'pt-BR'],
      ['pt', 'pt-BR'],
      ['zh-Hans', 'zh-Hans'],
      ['zh-Hans-CN', 'zh-Hans'],
      ['zh-CN', 'zh-Hans'],
      ['zh-Hans-HK', 'zh-Hans'],
      ['zh-Hans-TW', 'zh-Hans'],
      ['zh', 'zh-Hans'],
      ['nb-NO', 'nb'],
      ['no-NO', 'nb'],
      ['nn-NO', 'nb'],
    ];
    for (const [language, catalog] of cases)
      expect([language, catalogFor(language)]).toEqual([language, catalog]);
  });

  // iOS is told the app has these (`app.config.js`), and gives it one of
  // them as the phone's language. One without a catalog here would then show
  // English to a person the app claims to speak to.
  it('has a catalog for every language WikiStow ships in', () => {
    const shipped = languages.filter((language) => language.shipped).map(({ code }) => code);
    expect(shipped.length).toBeGreaterThan(5);
    for (const code of shipped) expect([code, catalogFor(code)]).toEqual([code, code]);
  });

  it('gives English for a language the app doesn’t have', () => {
    for (const language of ['xx', 'sv-SE', '', 'zh-Hant', 'zh-TW', 'zh-Hant-HK']) {
      expect([language, catalogFor(language)]).toEqual([language, 'en']);
    }
  });
});

describe('the words', () => {
  it('are the language’s own, with English behind them', () => {
    expect(wordsFor('de-DE').signIn.cancel).toBe('Abbrechen');
    expect(wordsFor('xx').signIn.cancel).toBe('Cancel');
  });

  it('fill in what a problem names', () => {
    const words = wordsFor('en');
    expect(filled('{{a}} and {{b}}, {{a}}', { a: '1', b: '2' })).toBe('1 and 2, 1');
    // As the translation check reads a placeholder a translator spaced out.
    expect(filled('{{ a }} and {{b }}', { a: '1', b: '2' })).toBe('1 and 2');
    expect(problemText(words, { why: 'address' })).toBe(
      'Enter the server’s address, such as https://wiki.example.com.',
    );
    expect(problemText(words, { why: 'unreachable', server: 'https://w.example' })).toBe(
      'Couldn’t reach https://w.example. Check the address and your connection.',
    );
    expect(problemText(words, { why: 'otherAddress', address: 'https://o.example' })).toBe(
      'That server calls itself https://o.example. Use that address.',
    );
    expect(problemText(words, { why: 'signedOut' })).toBe('You were signed out. Sign in again.');
  });

  it('leave no placeholder unfilled, for every problem in every language', () => {
    for (const language of [
      'en',
      'es',
      'fr',
      'de',
      'pt-BR',
      'it',
      'zh-Hans',
      'ja',
      'ko',
      'ru',
      'nb',
    ]) {
      const words = wordsFor(language);
      const said = [
        problemText(words, { why: 'address' }),
        problemText(words, { why: 'unreachable', server: 's' }),
        problemText(words, { why: 'notWikistow', server: 's' }),
        problemText(words, { why: 'outdated' }),
        problemText(words, { why: 'otherAddress', address: 'a' }),
        problemText(words, { why: 'browser' }),
        problemText(words, { why: 'cancelled' }),
        problemText(words, { why: 'expired' }),
        problemText(words, { why: 'failed' }),
        problemText(words, { why: 'notKept' }),
        problemText(words, { why: 'signedOut' }),
        filled(words.account.offline, { server: 's' }),
      ];
      for (const text of said)
        expect([language, text]).toEqual([language, expect.not.stringContaining('{{')]);
    }
  });
});
