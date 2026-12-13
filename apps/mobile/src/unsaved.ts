/** The editor open now (`EditScreen`), as lock and sign-out see it. */
export type OpenEditor = {
  /** Save what's waiting, as far as it can be; resolves either way. */
  settle(): Promise<void>;
  /** Whether it still holds text that isn't saved. */
  unsaved(): boolean;
  /** Whether the server ended the session while it saved: its sign-out takes over. */
  expired(): boolean;
  /** Drop what isn't saved and stop saving, as it is about to go. */
  close(): void;
  /** Take edits again, as when the person stays after all. */
  resume(): void;
  /** The text it holds that isn't saved, read from the editor itself (held meanwhile); null if none. */
  capture(): Promise<string | null>;
};

let open: OpenEditor | null = null;

/** The editor opened: lock and sign-out ask it first. Returns its closing. */
export function editorOpened(editor: OpenEditor): () => void {
  open = editor;
  return () => {
    if (open === editor) open = null;
  };
}

/**
 * Before lock or sign-out, which take the editor away with the vault: what
 * it holds is saved if it can be, and if some still isn't, `ask` says
 * whether to go on and lose it. True to go on. False, without asking, if
 * the server ended the session meanwhile: its sign-out goes on instead,
 * keeping what wasn't saved (`rescueEdits`).
 */
export async function settleEdits(
  ask: () => Promise<boolean>,
  /**
   * Asked last, before anything is dropped, as signing out asks of changes
   * waiting on this phone: false stays, and the editor takes edits again.
   */
  andThen: () => Promise<boolean> = async () => true,
): Promise<boolean> {
  const editor = open;
  if (!editor) return andThen();
  await editor.settle();
  // Ended meanwhile, or its text already being kept: the server's sign-out decides.
  if (editor.expired() || rescues.has(editor)) return false;
  const unsaved = editor.unsaved();
  const drop = unsaved ? await ask() : true;
  // Taken over while asking: the server's sign-out decides, as above.
  if (editor.expired() || rescues.has(editor)) return false;
  const go = drop && (await andThen());
  if (editor.expired() || rescues.has(editor)) return false;
  if (!go) editor.resume();
  else if (unsaved) editor.close();
  return go;
}

/**
 * Before a lock the person didn't ask for, as when the passphrase changed
 * elsewhere (ADR 0009, decision 5): what the editor holds is saved, into
 * the queue offline, and what still can't be is kept to copy
 * (`rescueEdits`), nothing asked.
 */
export async function keepEditsBeforeLock(): Promise<void> {
  const editor = open;
  if (!editor) return;
  await editor.settle();
  if (editor.expired() || rescues.has(editor)) return;
  if (editor.unsaved()) await rescueEdits();
  else editor.close();
}

/**
 * Text the phone couldn't save, kept until the person copies or discards
 * it (`RecoveryScreen`), whatever happens to the session meanwhile. In
 * memory only: it is a page's text, which the phone keeps nowhere else
 * unsealed.
 */
let rescued: readonly string[] = [];
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};

export const onRescued = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The texts waiting to be copied or discarded, oldest first. */
export const rescuedTexts = () => rescued;

/** Keep `text`, which couldn't be saved, for the person to copy. */
export function rescue(text: string) {
  rescued = [...rescued, text];
  changed();
}

/** The oldest text kept is copied or discarded. */
export function dismissRescued() {
  rescued = rescued.slice(1);
  changed();
}

/**
 * Before a sign-out the server made, as when it ended the session, or
 * anything else that takes the editor away unsaved: what it holds that
 * isn't saved is read from it and kept (`rescue`), and it closes.
 */
export function rescueEdits(): Promise<void> {
  const editor = open;
  if (!editor) return Promise.resolve();
  // Once for each editor, however many ask: its text is kept once.
  let rescuing = rescues.get(editor);
  if (!rescuing) {
    rescuing = (async () => {
      const text = await editor.capture();
      editor.close();
      if (text !== null) rescue(text);
    })();
    rescues.set(editor, rescuing);
  }
  return rescuing;
}

/** The editors whose text is being kept, or was (`rescueEdits`). */
const rescues = new WeakMap<OpenEditor, Promise<void>>();
