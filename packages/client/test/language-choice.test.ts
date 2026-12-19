import { describe, expect, it } from 'vite-plus/test';
import {
  afterAccountRead,
  answerIsNewer,
  nextChosenAt,
  unclaimed,
  type KeptLanguage,
} from '../src/language-choice.ts';

const ME = 'a7d8b7b0-0000-4000-8000-000000000001';
const OTHER = 'a7d8b7b0-0000-4000-8000-000000000002';
const EARLY = '2026-12-01T10:00:00.000Z';
const LATE = '2026-12-02T10:00:00.000Z';

const mine = (choice: string, chosenAt: string): KeptLanguage<string> => ({
  choice,
  chosenAt,
  accountId: ME,
});

describe('afterAccountRead', () => {
  it('shows the account’s choice when the device’s was made for another account, or none', () => {
    const account = { id: ME, language: 'de', languageChosenAt: EARLY };
    const kept = { choice: 'de', chosenAt: EARLY, accountId: ME };
    expect(afterAccountRead(unclaimed('fr'), account)).toEqual({ kind: 'adopt', kept });
    expect(afterAccountRead({ ...mine('fr', LATE), accountId: OTHER }, account)).toEqual({
      kind: 'adopt',
      kept,
    });
    // An account that never chose: System, unclaimed, whatever the device had.
    expect(
      afterAccountRead(unclaimed('fr'), { id: ME, language: 'system', languageChosenAt: null }),
    ).toEqual({ kind: 'adopt', kept: unclaimed('system') });
  });

  it('shows the account’s choice when it was made after the device’s', () => {
    expect(
      afterAccountRead(mine('fr', EARLY), { id: ME, language: 'de', languageChosenAt: LATE }),
    ).toEqual({ kind: 'adopt', kept: mine('de', LATE) });
  });

  it('sends the device’s choice again when it is the later one', () => {
    const step = { kind: 'send', language: 'fr', chosenAt: LATE, accountId: ME };
    expect(
      afterAccountRead(mine('fr', LATE), { id: ME, language: 'de', languageChosenAt: EARLY }),
    ).toEqual(step);
    expect(
      afterAccountRead(mine('fr', LATE), { id: ME, language: 'system', languageChosenAt: null }),
    ).toEqual(step);
  });

  it('knows the account took the device’s choice, though its answer never came', () => {
    expect(
      afterAccountRead(mine('fr', LATE), { id: ME, language: 'fr', languageChosenAt: LATE }),
    ).toEqual({ kind: 'took' });
  });

  it('leaves a choice that stays on the device', () => {
    expect(
      afterAccountRead(
        mine('xx', LATE),
        { id: ME, language: 'de', languageChosenAt: EARLY },
        (choice) => choice === 'xx',
      ),
    ).toEqual({ kind: 'stay' });
  });
});

describe('nextChosenAt', () => {
  it('is now, or a millisecond after the last choice when that is later', () => {
    const now = Date.parse(LATE);
    expect(nextChosenAt(null, now)).toBe(LATE);
    expect(nextChosenAt(EARLY, now)).toBe(LATE);
    expect(nextChosenAt(LATE, now)).toBe('2026-12-02T10:00:00.001Z');
    expect(nextChosenAt('not a time', now)).toBe(LATE);
  });
});

describe('answerIsNewer', () => {
  it('takes an answer only when it is no older than what was read', () => {
    expect(answerIsNewer(EARLY, LATE)).toBe(true);
    expect(answerIsNewer(LATE, LATE)).toBe(true);
    expect(answerIsNewer(null, LATE)).toBe(true);
    expect(answerIsNewer(LATE, EARLY)).toBe(false);
  });
});
