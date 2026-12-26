// What the sign-in screen says of changes made offline that a sign-in may
// delete, in every language (#1622).
import { describe, expect, it } from 'vite-plus/test';
import languages from '../../../packages/ui/src/locales/languages.json';
import { keptWarnings } from '../src/kept-warnings.ts';
import { wordsFor } from '../src/words.ts';

const words = wordsFor('en');
const codes = languages.map((each) => each.code);

describe('keptWarnings', () => {
  it('says nothing where nothing is kept', () => {
    expect(keptWarnings(words, { name: null, notSent: 0 })).toEqual({
      keptFor: null,
      notSent: null,
    });
  });

  it('names whose pages are kept, and warns of changes only where some may wait', () => {
    const none = keptWarnings(words, { name: 'Pat', notSent: 0 });
    expect(none.keptFor).toContain('Pat');
    expect(none.notSent).toBeNull();
    expect(keptWarnings(words, { name: 'Pat', notSent: 2 }).notSent).toContain('Pat');
    expect(keptWarnings(words, { name: 'Pat', notSent: null }).notSent).toBe(
      words.signIn.notSentUnknown,
    );
  });

  it.each(codes)('warns without a name in %s, counted or not', (code) => {
    const { signIn } = wordsFor(code);
    const counted = keptWarnings({ signIn }, { name: null, notSent: 1 });
    const unknown = keptWarnings({ signIn }, { name: null, notSent: null });
    expect(counted).toEqual({ keptFor: null, notSent: signIn.notSentAny });
    expect(unknown).toEqual({ keptFor: null, notSent: signIn.notSentUnknownAny });
    for (const text of [counted.notSent, unknown.notSent]) expect(text).not.toContain('{{');
    // Its own text, never English standing in for one it lacks.
    if (code !== 'en') {
      expect(counted.notSent).not.toBe(words.signIn.notSentAny);
      expect(unknown.notSent).not.toBe(words.signIn.notSentUnknownAny);
    }
  });
});
