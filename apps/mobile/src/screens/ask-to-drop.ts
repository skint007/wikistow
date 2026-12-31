import { useCallback, useEffect, useRef } from 'react';
import { ask } from '../questions';
import type { Words } from '../words';

/** Ask whether to go on and lose edits that couldn't be saved: true to go on, by `go`. */
export const askToDrop = (
  words: Words,
  question: string,
  go: string = words.edit.discard,
  title: string = words.edit.error,
  gone?: AbortSignal,
): Promise<boolean> => ask({ title, text: question, go, keep: words.edit.cancel }, gone);

/** `askToDrop` for a screen: its questions go with it, answered no. */
export function useAskToDrop() {
  const gone = useRef<AbortController | null>(null);
  useEffect(() => {
    const mine = new AbortController();
    gone.current = mine;
    return () => mine.abort();
  }, []);
  return useCallback(
    (words: Words, question: string, go?: string, title?: string) =>
      askToDrop(words, question, go, title, gone.current?.signal),
    [],
  );
}
