/** The editor open now (`EditScreen`), as lock and sign-out see it. */
export type OpenEditor = {
  /** Save what's waiting, as far as it can be; resolves either way. */
  settle(): Promise<void>;
  /** Whether it still holds text that isn't saved. */
  unsaved(): boolean;
  /** Drop what isn't saved and stop saving, as it is about to go. */
  close(): void;
  /** Take edits again, as when the person stays after all. */
  resume(): void;
  /** What it holds that isn't saved, read from the editor itself (held meanwhile); null if none. */
  capture(): Promise<Kept | null>;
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
async function settleWork(wanted: Wanted): Promise<boolean> {
  for (;;) {
    // Not the next session's.
    if (!wanted()) return false;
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
  // holds it now, which decides for itself whether it stays, or its text is
  // being kept for the person to copy, and it closes.
  if (![...leaving].some((wanted) => wanted()))
    for (const editor of editors) if (open.includes(editor) && !beingKept(editor)) editor.resume();
  return unsaved;
}

/**
 * Whether a lock or sign-out is still wanted: false once the session it is
 * for is locked or over. The editors open by then may be the next
 * session's, so it touches none and asks nothing (#1685).
 */
export type Wanted = () => boolean;

/** Lock and sign-out settling the editors now (`settleEdits`, `keepEditsBeforeLock`), each by its `Wanted`. */
const leaving = new Set<Wanted>();
async function whileLeaving<T>(wanted: Wanted, work: () => Promise<T>): Promise<T> {
  // Its own, as two may give the same.
  const mine = () => wanted();
  leaving.add(mine);
  try {
    return await work();
  } finally {
    leaving.delete(mine);
  }
}

/**
 * Before lock or sign-out, which take the editor away with the vault: what
 * it holds is saved if it can be, and if some still isn't, `ask` says
 * whether to go on and lose it. True to go on. False, without asking, if
 * the server ended the session meanwhile: its sign-out goes on instead,
 * keeping what wasn't saved (`rescueEdits`). False too, without asking, once
 * it isn't `wanted`.
 */
export function settleEdits(
  wanted: Wanted,
  ask: () => Promise<boolean>,
  andThen?: () => Promise<boolean>,
): Promise<boolean> {
  return whileLeaving(wanted, () => settleEditsNow(wanted, ask, andThen));
}

async function settleEditsNow(
  wanted: Wanted,
  ask: () => Promise<boolean>,
  /**
   * Asked last, before anything is dropped, as signing out asks of changes
   * waiting on this phone: false stays, and the editor takes edits again.
   */
  andThen: () => Promise<boolean> = async () => true,
): Promise<boolean> {
  const workUnsaved = await settleWork(wanted);
  if (!wanted()) return false;
  const editors = open;
  if (editors.length === 0) {
    const go = workUnsaved ? await ask() : true;
    // Asked again after each answer, which may come once the session is over.
    return go && wanted() && (await andThen()) && wanted();
  }
  await Promise.all(editors.map((editor) => editor.settle()));
  // Its text already being kept, as by the server's sign-out: that decides.
  // Not a save refused for want of a session alone: the session may turn out
  // to be good, as after its cookie was replaced, and no sign-out follow (#1707).
  const taken = () => !wanted() || editors.some(beingKept);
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
 * `lock`, given what it asks the person with (`ask`): whether to go on with
 * what the lock was for. A question answered no stays, though the vault
 * locked by itself while it was up, as once a file being added had landed
 * (#1904). So does one that closed unanswered as its screen went.
 */
export async function lockUnlessStayed(
  lock: (ask: () => Promise<boolean>) => Promise<boolean>,
  ask: () => Promise<boolean>,
): Promise<boolean> {
  let stayed = false;
  const locked = await lock(async () => {
    const go = await ask();
    if (!go) stayed = true;
    return go;
  });
  return locked && !stayed;
}

/**
 * Before a lock the person didn't ask for, as when the passphrase changed
 * elsewhere (ADR 0009, decision 5): what the editor holds is saved, into
 * the queue offline, and what still can't be is kept to copy
 * (`rescueEdits`), nothing asked. Nothing is touched once it isn't `wanted`.
 */
export function keepEditsBeforeLock(wanted: Wanted): Promise<void> {
  return whileLeaving(wanted, () => keepEditsNow(wanted));
}

async function keepEditsNow(wanted: Wanted): Promise<void> {
  await settleWork(wanted);
  if (!wanted()) return;
  await Promise.all(
    open.map(async (editor) => {
      await editor.settle();
      if (!wanted()) return;
      // Kept already, as by the server's sign-out: the lock waits for that
      // read, which the editor's page has to be there to answer.
      if (beingKept(editor)) return rescueEdits(editor);
      if (editor.unsaved()) await rescueEdits(editor);
      else editor.close();
    }),
  );
}

/**
 * What of a page the phone couldn't save: its text, its title as typed,
 * and what was typed at the places of a merge left open (#1290), each
 * only if it isn't saved.
 */
export type Kept = {
  text: string | null;
  title: string | null;
  places: readonly { place: string; text: string }[];
};

/**
 * What of `now`, as the editor holds it, isn't saved: its text and its
 * title, against the draft as saved, and anything typed in an open
 * merge's Edit…, which is never saved until the merge is. Null for none.
 */
export function keptOf(
  now: { text: string; title: string; places: readonly { place: string; text: string }[] },
  saved: { text: string; title: string },
): Kept | null {
  const text = now.text !== saved.text ? now.text : null;
  const title = now.title !== saved.title ? now.title : null;
  if (text === null && title === null && now.places.length === 0) return null;
  return { text, title, places: now.places };
}

/** What's kept as one text to copy: the title first, then the text, then each place typed at. */
export const keptText = (kept: Kept): string =>
  [
    // A title emptied, or left as spaces, has nothing to copy: the recovery screen says so.
    kept.title?.trim() ? kept.title : null,
    kept.text,
    ...kept.places.map(({ place, text }) => (place ? `${place}\n\n${text}` : text)),
  ]
    .filter((part): part is string => part !== null)
    .join('\n\n');

/**
 * What the phone couldn't save, kept until the person copies or discards
 * it (`RecoveryScreen`), whatever happens to the session meanwhile. In
 * memory only: it is a page's text, which the phone keeps nowhere else
 * unsealed.
 */
let rescued: readonly Kept[] = [];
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

/** What waits to be copied or discarded, oldest first. */
export const rescuedTexts = () => rescued;

/** Keep `kept`, which couldn't be saved, for the person to copy. */
export function rescue(kept: Kept) {
  rescued = [...rescued, kept];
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
      const kept = await editor.capture();
      editor.close();
      if (kept !== null) rescue(kept);
    })();
    rescues.set(editor, rescuing);
  }
  return rescuing;
}

/** The editors whose text is being kept, or was (`rescueEdits`). */
const rescues = new WeakMap<OpenEditor, Promise<void>>();

/** Whether `editor`'s text is being kept to copy, or was: what took it away decides, not who asks now. */
export const beingKept = (editor: OpenEditor): boolean => rescues.has(editor);
