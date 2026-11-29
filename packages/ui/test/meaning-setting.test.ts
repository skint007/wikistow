import { describe, expect, it } from 'vite-plus/test';
import { dropsKeptVectors, meaningOffer, meaningSettingState } from '../src/meaning/setting';

describe('where search by meaning is offered (ADR 0016, decision 5)', () => {
  it('offers it in the desktop app with a keyring, and a computer’s browser, keeping every page', () => {
    expect(meaningOffer({ device: 'desktop', onDisk: true, everyPage: true })).toBe('offered');
    expect(meaningOffer({ device: 'browser', onDisk: true, everyPage: true })).toBe('offered');
  });

  it('needs Every page kept, and a keyring in the desktop app', () => {
    expect(meaningOffer({ device: 'browser', onDisk: true, everyPage: false })).toBe('every-page');
    expect(meaningOffer({ device: 'desktop', onDisk: true, everyPage: false })).toBe('every-page');
    expect(meaningOffer({ device: 'desktop', onDisk: false, everyPage: true })).toBe('keyring');
  });

  it('isn’t offered on a phone yet', () => {
    expect(meaningOffer({ device: 'phone', onDisk: true, everyPage: true })).toBe('phone');
  });

  it('deletes the vectors kept where it is off or needs something, but not for a phone’s layout', () => {
    const place = { offer: 'offered' as const, on: true, onDisk: true, everyPage: true };
    expect(dropsKeptVectors(place)).toBe(false);
    expect(dropsKeptVectors({ ...place, on: false })).toBe(true);
    expect(dropsKeptVectors({ ...place, offer: 'every-page', everyPage: false })).toBe(true);
    expect(dropsKeptVectors({ ...place, offer: 'keyring', onDisk: false })).toBe(true);
    // A phone's layout alone keeps them; Pages I open there doesn't.
    expect(dropsKeptVectors({ ...place, offer: 'phone' })).toBe(false);
    expect(dropsKeptVectors({ ...place, offer: 'phone', everyPage: false })).toBe(true);
    expect(dropsKeptVectors({ ...place, offer: 'phone', on: false })).toBe(true);
    // Not before the device's store is known.
    expect(dropsKeptVectors(null)).toBe(false);
  });

  it('says what it does, and what it needs where it isn’t offered', () => {
    // One line each (#791): the row's info button says the rest.
    expect(meaningSettingState('offered', { on: false, desktop: false, status: null })).toBe(
      'Finds pages by what they mean, not only by their words. Downloads 26 MB once.',
    );
    expect(meaningSettingState('offered', { on: false, desktop: true, status: null })).toBe(
      'Finds pages by what they mean, not only by their words',
    );
    expect(meaningSettingState('offered', { on: true, desktop: true, status: null })).toBe(
      'Finds pages by what they mean, not only by their words',
    );
    expect(
      meaningSettingState('offered', { on: true, desktop: true, status: { pages: 3, total: 10 } }),
    ).toBe('By meaning: 3 of 10 pages so far');
    expect(
      meaningSettingState('offered', { on: true, desktop: false, status: { pages: 2, total: 2 } }),
    ).toBe('All 2 pages indexed');
    expect(
      meaningSettingState('offered', { on: true, desktop: false, status: { pages: 1, total: 1 } }),
    ).toBe('1 page indexed');
    expect(meaningSettingState('every-page', { on: true, desktop: false, status: null })).toBe(
      'Needs Keep for offline on Every page: indexing again each session would take minutes.',
    );
    expect(meaningSettingState('keyring', { on: true, desktop: true, status: null })).toBe(
      'Needs Keep for offline on Every page, which needs a keyring here.',
    );
    expect(meaningSettingState('phone', { on: false, desktop: false, status: null })).toBe(
      'Not on phones yet',
    );
  });
});
