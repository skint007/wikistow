// Files chosen in the app's own picker, for the editor's **Attach files** and
// **Upload a file** (#1891): on Android the picker is another app's screen,
// so with "Lock when you leave the app" on, the vault locks behind it, and
// this page goes with whatever its own file input was given. The app opens
// the picker then, and keeps what was chosen. The page never has the file:
// it stands here as an empty one that names it, and the app reads it as it
// is uploaded.
import type { FromEditor, ToEditor } from './bridge';

type Take = (files: File[]) => void;
type Chosen = Extract<ToEditor, { type: 'chosen' }>;

export class AppPicker {
  readonly #send: (message: FromEditor) => void;
  readonly #keys = new WeakMap<File, number>();
  /** The controls that asked, each until the app answers it. */
  readonly #asked = new Map<number, Take>();
  #next = 0;
  /** Takes files no control here waits for, once the editor is there (`onEnd`). */
  #end: Take | null = null;
  #early: Chosen[] = [];

  constructor(send: (message: FromEditor) => void) {
    this.#send = send;
  }

  /** Ask the app for files, given to `take` once chosen. */
  readonly pick = (take: Take): void => {
    const id = (this.#next += 1);
    this.#asked.set(id, take);
    this.#send({ type: 'choose', id });
  };

  /**
   * What the app says was chosen: for the control that asked, or, chosen
   * before a lock, for the end of the page (`onEnd`), waiting for the
   * editor, as while its words load. The app counts files as being added
   * from when it says them, which ends here: the editor said so by then.
   */
  chosen(message: Chosen): void {
    const asked = message.id === null ? undefined : this.#asked.get(message.id);
    if (message.id !== null) this.#asked.delete(message.id);
    if (message.keys.length === 0) return;
    const take = asked ?? this.#end;
    if (!take) {
      this.#early.push(message);
      return;
    }
    const files = message.keys.map((key) => {
      const file = new File([], '');
      this.#keys.set(file, key);
      return file;
    });
    try {
      take(files);
    } finally {
      this.#send({ type: 'adding', on: false });
    }
  }

  /** `take` puts files in at the end of the page. Returns its end. */
  onEnd(take: Take): () => void {
    this.#end = take;
    for (const message of this.#early.splice(0)) this.chosen(message);
    return () => {
      if (this.#end === take) this.#end = null;
    };
  }

  /** The app's key for `file`, if it was chosen in the app's picker. */
  keyOf = (file: File): number | undefined => this.#keys.get(file);
}
