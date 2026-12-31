import { describe, expect, it } from 'vite-plus/test';
import {
  accountLook,
  Look,
  readKept,
  type AccountLook,
  type LanguageChoice,
  type LookSaver,
} from '../src/look.ts';
import type { ThemeChoice } from '../src/palettes.ts';
import type { ChoiceStore } from '../src/show-properties.ts';

const ME = 'a7d8b7b0-0000-4000-8000-000000000001';
const OTHER = 'a7d8b7b0-0000-4000-8000-000000000002';
const NOW = Date.parse('2026-12-15T10:00:00.000Z');

/** A phone store holding `text`, noting each write. */
function store(text: string | null = null) {
  const writes: string[] = [];
  const kept: ChoiceStore = {
    read: async () => text,
    write: async (next) => {
      writes.push(next);
    },
  };
  return { kept, writes };
}

/**
 * A saver for `accountId`. Each save is answered as the server would, with
 * what it was sent, unless `fail` says it fails; `hold` keeps answers until
 * `release` is called.
 */
function saver(accountId = ME, fail = false, hold = false) {
  const languages: { language: LanguageChoice; chosenAt: string; accountId: string }[] = [];
  const themes: ThemeChoice[] = [];
  const held: (() => void)[] = [];
  const answer = <T>(value: T): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const go = () => (fail ? reject(new Error('offline')) : resolve(value));
      if (hold) held.push(go);
      else go();
    });
  const saving: LookSaver = {
    accountId,
    language: (body) => {
      languages.push(body);
      return answer({ language: body.language, chosenAt: body.chosenAt });
    },
    theme: (theme) => {
      themes.push(theme);
      return answer({ theme });
    },
  };
  const release = async () => {
    for (const go of held.splice(0)) go();
    await settle();
  };
  return { saving, languages, themes, release };
}

const account = (over: Partial<AccountLook> = {}): AccountLook => ({
  id: ME,
  language: 'system',
  languageChosenAt: null,
  theme: 'system',
  ...over,
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('readKept', () => {
  it('reads what the phone kept, and the defaults for anything it can’t', () => {
    expect(readKept(null)).toEqual({
      language: { choice: 'system', chosenAt: null, accountId: null },
      theme: 'system',
    });
    expect(readKept('not json')).toEqual(readKept(null));
    expect(readKept(JSON.stringify({ language: { choice: 'xx' }, theme: 'pink' }))).toEqual(
      readKept(null),
    );
    const kept = {
      language: { choice: 'de', chosenAt: '2026-12-01T00:00:00.000Z', accountId: ME },
      theme: 'oled',
    };
    expect(readKept(JSON.stringify(kept))).toEqual(kept);
    // A choice without the account it was made for counts as nobody's.
    expect(readKept(JSON.stringify({ language: { choice: 'de' }, theme: 'warm' }))).toEqual({
      language: { choice: 'de', chosenAt: null, accountId: null },
      theme: 'warm',
    });
  });
});

describe('Look', () => {
  it('shows what the phone kept, once read', async () => {
    const { kept } = store(JSON.stringify({ language: { choice: 'fr' }, theme: 'slate' }));
    const look = new Look(kept);
    await look.read;
    expect(look.get()).toEqual({ language: 'fr', theme: 'slate', unsaved: null });
  });

  it('keeps a choice made before the read lands', async () => {
    const { kept } = store(JSON.stringify({ language: { choice: 'fr' }, theme: 'slate' }));
    const look = new Look(kept);
    look.chooseTheme('oled');
    await look.read;
    expect(look.get().theme).toBe('oled');
  });

  it('shows the account’s choices once the server answers, and keeps them', async () => {
    const { kept, writes } = store();
    const look = new Look(kept, () => NOW);
    await look.read;
    look.connect(saver().saving);
    look.heard(
      account({ language: 'de', languageChosenAt: '2026-12-01T00:00:00.000Z', theme: 'warm' }),
      look.mark(),
    );
    expect(look.get()).toEqual({ language: 'de', theme: 'warm', unsaved: null });
    await settle();
    expect(JSON.parse(writes.at(-1) ?? '')).toEqual({
      language: { choice: 'de', chosenAt: '2026-12-01T00:00:00.000Z', accountId: ME },
      theme: 'warm',
    });
  });

  it('hears nothing for an account it isn’t saving for', async () => {
    const look = new Look(store().kept);
    await look.read;
    look.heard(account({ theme: 'oled' }), look.mark());
    look.connect(saver(OTHER).saving);
    look.heard(account({ theme: 'oled' }), look.mark());
    expect(look.get().theme).toBe('system');
  });

  it('saves a choice to the account, and says when it couldn’t', async () => {
    const failing = saver(ME, true);
    const look = new Look(store().kept, () => NOW);
    await look.read;
    look.connect(failing.saving);
    look.chooseLanguage('ja');
    expect(look.get()).toEqual({ language: 'ja', theme: 'system', unsaved: null });
    expect(failing.languages).toEqual([
      { language: 'ja', chosenAt: '2026-12-15T10:00:00.000Z', accountId: ME },
    ]);
    await settle();
    expect(look.get().unsaved).toBe('ja');
    // The account, read later, still holds the older choice: this one goes again.
    look.heard(
      account({ language: 'de', languageChosenAt: '2026-12-01T00:00:00.000Z' }),
      look.mark(),
    );
    expect(failing.languages).toHaveLength(2);
    expect(look.get().language).toBe('ja');
  });

  it('clears the notice once the account is found holding the choice', async () => {
    const failing = saver(ME, true);
    const look = new Look(store().kept, () => NOW);
    await look.read;
    look.connect(failing.saving);
    look.chooseLanguage('ko');
    await settle();
    expect(look.get().unsaved).toBe('ko');
    look.heard(
      account({ language: 'ko', languageChosenAt: '2026-12-15T10:00:00.000Z' }),
      look.mark(),
    );
    expect(look.get().unsaved).toBeNull();
  });

  it('shows a later choice made on another device', async () => {
    const look = new Look(store().kept, () => NOW);
    await look.read;
    look.connect(saver().saving);
    look.chooseLanguage('ja');
    look.heard(
      account({ language: 'ru', languageChosenAt: '2026-12-16T00:00:00.000Z' }),
      look.mark(),
    );
    expect(look.get().language).toBe('ru');
  });

  it('shows another account’s own language, not the last one’s', async () => {
    const look = new Look(store().kept, () => NOW);
    await look.read;
    look.connect(saver().saving);
    look.chooseLanguage('ja');
    look.connect(saver(OTHER).saving);
    look.heard(account({ id: OTHER, language: 'system', languageChosenAt: null }), look.mark());
    expect(look.get().language).toBe('system');
  });

  it('shows the account’s palette as it changes, not an answer older than a save', async () => {
    const saving = saver(ME, false, true);
    const look = new Look(store().kept);
    await look.read;
    look.connect(saving.saving);
    look.heard(account({ theme: 'light' }), look.mark());
    const before = look.mark();
    look.chooseTheme('slate');
    expect(saving.themes).toEqual(['slate']);
    // Answered while the save is under way: it may be from before it.
    look.heard(account({ theme: 'light' }), look.mark());
    expect(look.get().theme).toBe('slate');
    await saving.release();
    // Begun before the save was answered, answered after.
    look.heard(account({ theme: 'light' }), before);
    expect(look.get().theme).toBe('slate');
    // Changed back elsewhere, to the palette last heard before the save.
    look.heard(account({ theme: 'light' }), look.mark());
    expect(look.get().theme).toBe('light');
    look.heard(account({ theme: 'oled' }), look.mark());
    expect(look.get().theme).toBe('oled');
  });

  it('saves palettes one at a time, the last chosen last', async () => {
    const saving = saver(ME, false, true);
    const look = new Look(store().kept);
    await look.read;
    look.connect(saving.saving);
    look.heard(account({ theme: 'light' }), look.mark());
    look.chooseTheme('slate');
    look.chooseTheme('warm');
    look.chooseTheme('oled');
    // One at a time: the rest wait for its answer.
    expect(saving.themes).toEqual(['slate']);
    await saving.release();
    expect(saving.themes).toEqual(['slate', 'oled']);
    await saving.release();
    expect(saving.themes).toEqual(['slate', 'oled']);
    // The account holds what shows, and a read of it agrees.
    look.heard(account({ theme: 'oled' }), look.mark());
    expect(look.get().theme).toBe('oled');
  });

  it('hears another account’s palette while the last one’s save is under way', async () => {
    const first = saver(ME, false, true);
    const look = new Look(store().kept);
    await look.read;
    look.connect(first.saving);
    look.heard(account({ theme: 'light' }), look.mark());
    look.chooseTheme('slate');
    look.connect(saver(OTHER).saving);
    look.heard(account({ id: OTHER, theme: 'warm' }), look.mark());
    expect(look.get().theme).toBe('warm');
    await first.release();
    expect(look.get().theme).toBe('warm');
  });

  it('shows the account as the phone kept it, opening offline, as the web does', async () => {
    // As after an update to this version: nothing kept for the look yet.
    const look = new Look(store().kept, () => NOW);
    await look.read;
    look.connect(saver(ME, true).saving);
    look.heard(
      account({ language: 'de', languageChosenAt: '2026-12-01T00:00:00.000Z', theme: 'oled' }),
      look.mark(),
    );
    expect(look.get()).toEqual({ language: 'de', theme: 'oled', unsaved: null });
    // Online, the server says the same: nothing changes; then it changes elsewhere.
    look.connect(saver().saving);
    look.heard(
      account({ language: 'de', languageChosenAt: '2026-12-01T00:00:00.000Z', theme: 'oled' }),
      look.mark(),
    );
    expect(look.get().theme).toBe('oled');
    look.heard(
      account({ language: 'de', languageChosenAt: '2026-12-01T00:00:00.000Z', theme: 'warm' }),
      look.mark(),
    );
    expect(look.get().theme).toBe('warm');
  });

  it('says nothing of a save that failed after the account was found holding it', async () => {
    const late = saver(ME, true, true);
    const look = new Look(store().kept, () => NOW);
    await look.read;
    look.connect(late.saving);
    look.chooseLanguage('ko');
    look.heard(
      account({ language: 'ko', languageChosenAt: '2026-12-15T10:00:00.000Z' }),
      look.mark(),
    );
    await late.release();
    expect(look.get().unsaved).toBeNull();
  });

  it('keeps a palette the account couldn’t take, as the web does', async () => {
    const look = new Look(store().kept);
    await look.read;
    look.connect(saver(ME, true).saving);
    look.heard(account({ theme: 'light' }), look.mark());
    look.chooseTheme('warm');
    await settle();
    expect(look.get().theme).toBe('warm');
  });

  it('shows the account’s palette again after signing in anew', async () => {
    const look = new Look(store().kept);
    await look.read;
    look.connect(saver().saving);
    look.heard(account({ theme: 'light' }), look.mark());
    look.chooseTheme('warm');
    await settle();
    look.connect(null);
    look.connect(saver().saving);
    look.heard(account({ theme: 'light' }), look.mark());
    expect(look.get().theme).toBe('light');
  });

  it('keeps a palette chosen offline when the account answers with the one it knew', async () => {
    const look = new Look(store().kept);
    await look.read;
    // Opened offline: the account kept for the session held Light.
    look.connect(saver(ME, true).saving);
    look.heard(account({ theme: 'light' }), look.mark());
    look.chooseTheme('oled');
    await settle();
    look.heard(account({ theme: 'light' }), look.mark());
    expect(look.get().theme).toBe('oled');
  });

  it('makes a language chosen offline the account’s, and sends it once the server answers', async () => {
    const offline = saver(ME, true);
    const look = new Look(store().kept, () => NOW);
    await look.read;
    look.connect(offline.saving);
    look.heard(
      account({ language: 'fr', languageChosenAt: '2026-12-01T00:00:00.000Z' }),
      look.mark(),
    );
    look.chooseLanguage('de');
    await settle();
    expect(look.get()).toEqual({ language: 'de', theme: 'system', unsaved: 'de' });
    const online = saver();
    look.connect(online.saving);
    look.heard(
      account({ language: 'fr', languageChosenAt: '2026-12-01T00:00:00.000Z' }),
      look.mark(),
    );
    expect(online.languages).toEqual([
      { language: 'de', chosenAt: '2026-12-15T10:00:00.000Z', accountId: ME },
    ]);
    await settle();
    // The save's answer says the account holds it: the notice goes.
    expect(look.get()).toEqual({ language: 'de', theme: 'system', unsaved: null });
  });

  it('shows a later choice the save’s answer says the account holds', async () => {
    const look = new Look(store().kept, () => NOW);
    await look.read;
    look.connect({
      accountId: ME,
      language: async () => ({ language: 'ru', chosenAt: '2026-12-16T00:00:00.000Z' }),
      theme: async (theme) => ({ theme }),
    });
    look.chooseLanguage('ja');
    await settle();
    expect(look.get().language).toBe('ru');
  });

  it('keeps a choice made while signed out as nobody’s, and sends nothing', async () => {
    const { kept, writes } = store();
    const look = new Look(kept, () => NOW);
    await look.read;
    look.chooseLanguage('it');
    await settle();
    expect(JSON.parse(writes.at(-1) ?? '').language).toEqual({
      choice: 'it',
      chosenAt: null,
      accountId: null,
    });
  });
});

describe('the look of each account (#1866)', () => {
  /** A store a write can be read back from. */
  const memory = (text: string | null = null) => {
    const kept = { text };
    return {
      kept,
      read: async () => kept.text,
      write: async (next: string) => void (kept.text = next),
    };
  };

  it('starts from what is shown, and keeps its own beside it', async () => {
    const shown = memory('{"language":{"choice":"nb"},"theme":"slate"}');
    const mine = memory();
    const look = new Look(accountLook(mine, shown));
    await look.read;
    expect(look.get()).toMatchObject({ language: 'nb', theme: 'slate' });
    look.connect(saver().saving);
    look.chooseTheme('warm');
    await settle();
    expect(readKept(mine.kept.text).theme).toBe('warm');
    expect(readKept(shown.kept.text).theme).toBe('warm');
  });

  it('takes no choice of the same account ID on another server for its own', async () => {
    const claimed = { choice: 'nb', chosenAt: '2026-12-20T10:00:00.000Z', accountId: ME };
    const shown = memory(JSON.stringify({ language: claimed, theme: 'slate' }));
    const look = new Look(accountLook(memory(), shown), () => NOW);
    await look.read;
    expect(look.get().language).toBe('nb');
    const saves = saver();
    look.connect(saves.saving);
    const chosenAt = '2026-12-10T10:00:00.000Z';
    look.heard(account({ language: 'de', languageChosenAt: chosenAt }), look.mark());
    await settle();
    expect(look.get().language).toBe('de');
    expect(saves.languages).toEqual([]);
  });

  it('keeps a language chosen offline while another account is open, and sends it as its own', async () => {
    const shown = memory();
    const [mine, theirs] = [memory(), memory()];
    const look = new Look(accountLook(mine, shown), () => NOW);
    await look.read;
    // Offline: the account's saves fail.
    look.connect(saver(ME, true).saving);
    look.chooseLanguage('nb');
    await settle();
    look.connect(null);

    const other = new Look(accountLook(theirs, shown), () => NOW);
    await other.read;
    const others = saver(OTHER);
    other.connect(others.saving);
    other.heard(account({ id: OTHER, language: 'de', languageChosenAt: null }), other.mark());
    await settle();
    expect(other.get().language).toBe('de');
    expect(others.languages).toEqual([]);

    const again = new Look(accountLook(mine, shown), () => NOW);
    await again.read;
    const later = saver();
    again.connect(later.saving);
    again.heard(account(), again.mark());
    await settle();
    expect(later.languages).toMatchObject([{ language: 'nb', accountId: ME }]);
    expect(again.get().language).toBe('nb');
  });
});
