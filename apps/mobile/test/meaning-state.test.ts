import { describe, expect, it } from 'vite-plus/test';
import { meaningProgressText, meaningState } from '../src/meaning-state';
import { wordsFor } from '../src/words';

const words = wordsFor('en');

describe('what the Search by meaning setting says (#1269)', () => {
  it('needs every page kept, as the web’s does', () => {
    expect(meaningState(words, { every: false, on: true, status: null })).toBe(
      'Needs Keep for offline on Every page: indexing again each session would take minutes.',
    );
  });

  it('says what it does, and what turning it on downloads', () => {
    expect(meaningState(words, { every: true, on: false, status: null })).toBe(
      'Finds pages by what they mean, not only by their words. Downloads 35 MB once.',
    );
    expect(meaningState(words, { every: true, on: true, status: null })).toBe(
      'Finds pages by what they mean, not only by their words',
    );
  });

  it('says how far indexing has got, then how many pages it indexed', () => {
    const progress = { pages: 340, total: 1200 };
    expect(meaningState(words, { every: true, on: true, status: progress })).toBe(
      `By meaning: ${(340).toLocaleString()} of ${(1200).toLocaleString()} pages so far`,
    );
    expect(meaningState(words, { every: true, on: true, status: { pages: 3, total: 3 } })).toBe(
      'Pages indexed: 3',
    );
    expect(meaningProgressText(words, { pages: 3, total: 3 })).toBeNull();
  });
});
