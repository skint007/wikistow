import { ask } from '../questions';
import type { Words } from '../words';

/** Ask whether to go on and lose edits that couldn't be saved: true to go on, by `go`. */
export const askToDrop = (
  words: Words,
  question: string,
  go: string = words.edit.discard,
  title: string = words.edit.error,
): Promise<boolean> => ask({ title, text: question, go, keep: words.edit.cancel });
