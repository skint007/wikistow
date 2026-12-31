import { describe, expect, it, vi } from 'vite-plus/test';
import { ask, onQuestions, questionNow } from '../src/questions.ts';
import { askToDrop } from '../src/screens/ask-to-drop.ts';
import { wordsFor } from '../src/words.ts';

// A system alert raised as the app is left is lost, and never answers (#1878).
vi.mock('react-native', () => ({ Alert: { alert: () => {} } }));

const words = wordsFor('en');
const about = (title: string) => ({ title, text: 'Text', go: 'Go on', keep: 'Stay' });

describe('a question something waits for', () => {
  it('is there to answer however it was asked, and answers whoever waits', async () => {
    const answers: boolean[] = [];
    const waiting = askToDrop(words, 'Lose it?').then((go) => answers.push(go));
    expect(questionNow()).toMatchObject({
      title: words.edit.error,
      text: 'Lose it?',
      go: words.edit.discard,
      keep: words.edit.cancel,
    });
    expect(answers).toEqual([]);
    questionNow()?.answer(true);
    await waiting;
    expect(answers).toEqual([true]);
    expect(questionNow()).toBeNull();
  });

  it('goes, answered no, with the screen that asked', async () => {
    const screen = new AbortController();
    const left = ask(about('Left'), screen.signal);
    const other = ask(about('Other'));
    screen.abort();
    expect(await left).toBe(false);
    expect(questionNow()?.title).toBe('Other');
    questionNow()?.answer(true);
    expect(await other).toBe(true);
    // Asked once it had gone: nobody could say what of.
    expect(await ask(about('Late'), screen.signal)).toBe(false);
    expect(questionNow()).toBeNull();
  });

  it('waits its turn behind another, which keeps its own answer', async () => {
    const shown: (string | undefined)[] = [];
    const stop = onQuestions(() => shown.push(questionNow()?.title));
    const first = ask(about('First'));
    const second = ask(about('Second'));
    questionNow()?.answer(false);
    questionNow()?.answer(true);
    stop();
    expect(await first).toBe(false);
    expect(await second).toBe(true);
    expect(shown).toEqual(['First', 'First', 'Second', undefined]);
  });
});
