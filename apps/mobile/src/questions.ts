// What the app asks before it goes on, where something waits for the answer
// (#1878): on a screen of its own (`QuestionScreen`), over everything,
// until the person answers. Not a system alert: both systems can lose one
// raised as the app is left, and it then never answers. Android's
// React Native keeps it on an object it makes anew each time, and iOS's
// gives it a window with no scene to show it in.

export type Question = {
  title: string;
  text: string;
  /** The button that says yes, and the one that says no, as Back does. */
  go: string;
  keep: string;
  answer: (go: boolean) => void;
};

/** Those not answered yet, oldest first. */
let open: readonly Question[] = [];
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

/** Ask, and wait for the answer, however often the app is left meanwhile: true for `go`. */
export const ask = (question: Omit<Question, 'answer'>): Promise<boolean> =>
  new Promise((resolve) => {
    const mine: Question = {
      ...question,
      answer: (go) => {
        set(open.filter((each) => each !== mine));
        resolve(go);
      },
    };
    set([...open, mine]);
  });
