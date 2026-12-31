// What the app asks before it goes on, where something waits for the answer
// (#1878): on a screen of its own (`QuestionScreen`), over the app's
// screens, until the person answers. Not a system alert, which can be lost
// if it is raised as the app is left, and then never answers. Android's
// React Native keeps such a one on an object it makes anew each time, and
// iOS's, from its source, gives it a window with no scene to show it in.

export type Question = {
  id: number;
  title: string;
  text: string;
  /** The button that says yes, and the one that says no, as Back does. */
  go: string;
  keep: string;
  answer: (go: boolean) => void;
};

/** Those not answered yet, oldest first. */
let open: readonly Question[] = [];
let asked = 0;
const listeners = new Set<() => void>();
const set = (now: readonly Question[]) => {
  open = now;
  for (const listener of listeners) listener();
};

export const onQuestions = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The question to show; null for none. */
export const questionNow = (): Question | null => open[0] ?? null;

/**
 * Ask, and wait for the answer, however often the app is left meanwhile:
 * true for `go`. False once `gone`, as when the screen that asked went:
 * there is nothing left to ask about.
 */
export const ask = (
  question: Omit<Question, 'id' | 'answer'>,
  gone?: AbortSignal,
): Promise<boolean> =>
  new Promise((resolve) => {
    if (gone?.aborted) return resolve(false);
    const leave = () => mine.answer(false);
    const mine: Question = {
      ...question,
      id: (asked += 1),
      answer: (go) => {
        gone?.removeEventListener('abort', leave);
        set(open.filter((each) => each !== mine));
        resolve(go);
      },
    };
    gone?.addEventListener('abort', leave);
    set([...open, mine]);
  });
