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
  /** The page it edits, for saving it before an assistant's edit there (#1274). */
  pageId?: string;
};

/**
 * The editors open now, oldest first. One at a time is what the app opens
 * (Search leaves an open editor be, `editorOpen`); any other is asked too.
 */
let open: readonly OpenEditor[] = [];

/**
 * Work that saves before lock and sign-out take the session away, as a
 * reader's ticks waiting to be saved (#1251): `settle` resolves once done,
 * saved or not, and `unsaved` says whether some still isn't, as after a
 * save that failed, which lock and sign-out then ask about as an editor's.
 */
export type Settling = { settle: () => Promise<unknown>; unsaved: () => boolean };
let settling: readonly Settling[] = [];
/** Counts work begun, or added to, so lock and sign-out settle what came while they waited. */
let begun = 0;

/** `work` is settled, and waited for, before lock and sign-out. Returns its end. */
export function settleBeforeLeaving(work: Settling): () => void {
  settling = [...settling, work];
  begun += 1;
  return () => {
    settling = settling.filter((each) => each !== work);
  };
}

/** Some work waits that wasn't waiting before, as a tick made: settled too, if lock or sign-out waits now. */
export function workAdded(): void {
  begun += 1;
}

/**
 * Each work settled, again while more began meanwhile, as a page opened
 * and ticked while another's save ran; whether some is still unsaved.
 */
async function settleWork(): Promise<boolean> {
  for (;;) {
    const at = begun;
    await Promise.allSettled(settling.map((work) => work.settle()));
    if (begun === at) return settling.some((work) => work.unsaved());
  }
}

/** Whether an editor is open now, as Search asks before opening another page. */
export const editorOpen = (): boolean => open.length > 0;

/** The editor opened: lock and sign-out ask it first. Returns its closing. */
export function editorOpened(editor: OpenEditor): () => void {
  open = [...open, editor];
  return () => {
    open = open.filter((each) => each !== editor);
  };
}

/**
 * Before an assistant's approved edit to `pageId` (#1274), as the web's
 * `saveOpenDraft`: an editor open on it saves what it holds, so the edit
 * merges onto it. True if some of it still isn't saved.
 */
export async function saveEditorsOf(pageId: string): Promise<boolean> {
  const editors = open.filter((editor) => editor.pageId === pageId);
  await Promise.all(editors.map((editor) => editor.settle()));
  const unsaved = editors.some((editor) => editor.unsaved());
  // Saving held each editor; it takes edits again, unless a lock or sign-out
  // holds it now, which decides for itself whether it stays.
  if (leaving === 0) for (const editor of editors) if (open.includes(editor)) editor.resume();
  return unsaved;
}

/** Lock and sign-out settling the editors now (`settleEdits`, `keepEditsBeforeLock`). */
let leaving = 0;
async function whileLeaving<T>(work: () => Promise<T>): Promise<T> {
  leaving += 1;
  try {
    return await work();
  } finally {
    leaving -= 1;
  }
}

/**
 * Before lock or sign-out, which take the editor away with the vault: what
 * it holds is saved if it can be, and if some still isn't, `ask` says
 * whether to go on and lose it. True to go on. False, without asking, if
 * the server ended the session meanwhile: its sign-out goes on instead,
 * keeping what wasn't saved (`rescueEdits`).
 */
export function settleEdits(
  ask: () => Promise<boolean>,
  andThen?: () => Promise<boolean>,
): Promise<boolean> {
  return whileLeaving(() => settleEditsNow(ask, andThen));
}

async function settleEditsNow(
  ask: () => Promise<boolean>,
  /**
   * Asked last, before anything is dropped, as signing out asks of changes
   * waiting on this phone: false stays, and the editor takes edits again.
   */
  andThen: () => Promise<boolean> = async () => true,
): Promise<boolean> {
  const workUnsaved = await settleWork();
  const editors = open;
  if (editors.length === 0) return (workUnsaved ? await ask() : true) && andThen();
  await Promise.all(editors.map((editor) => editor.settle()));
  // Ended meanwhile, or its text already being kept: the server's sign-out decides.
  const taken = () => editors.some((editor) => editor.expired() || rescues.has(editor));
  if (taken()) return false;
  const unsaved = editors.filter((editor) => editor.unsaved());
  const drop = unsaved.length > 0 || workUnsaved ? await ask() : true;
  // Taken over while asking: the server's sign-out decides, as above.
  if (taken()) return false;
  const go = drop && (await andThen());
  if (taken()) return false;
  if (!go) for (const editor of editors) editor.resume();
  else for (const editor of unsaved) editor.close();
  return go;
}

/**
 * Before a lock the person didn't ask for, as when the passphrase changed
 * elsewhere (ADR 0009, decision 5): what the editor holds is saved, into
 * the queue offline, and what still can't be is kept to copy
 * (`rescueEdits`), nothing asked.
 */
export function keepEditsBeforeLock(): Promise<void> {
  return whileLeaving(keepEditsNow);
}

async function keepEditsNow(): Promise<void> {
  await settleWork();
  await Promise.all(
    open.map(async (editor) => {
      await editor.settle();
      if (editor.expired() || rescues.has(editor)) return;
      if (editor.unsaved()) await rescueEdits(editor);
      else editor.close();
    }),
  );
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
 * anything else that takes the editors away unsaved: what each holds that
 * isn't saved is read from it and kept (`rescue`), and it closes. With
 * `editor`, that one alone, as when its page alone was taken away.
 */
export function rescueEdits(editor?: OpenEditor): Promise<void> {
  if (!editor) return Promise.all(open.map((each) => rescueOne(each))).then(() => {});
  return rescueOne(editor);
}

function rescueOne(editor: OpenEditor): Promise<void> {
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
