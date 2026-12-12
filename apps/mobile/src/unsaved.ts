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
 * whether to go on and lose it. True to go on.
 */
export async function settleEdits(ask: () => Promise<boolean>): Promise<boolean> {
  const editor = open;
  if (!editor) return true;
  await editor.settle();
  if (!editor.unsaved()) return true;
  const drop = await ask();
  if (drop) editor.close();
  else editor.resume();
  return drop;
}

/**
 * Before the server's own sign-out takes the editor away, as when it ended
 * the session: nothing can be saved, so what the editor holds that isn't
 * is given to `offer` (to copy) before it closes.
 */
export async function rescueEdits(offer: (text: string) => Promise<void>): Promise<void> {
  const editor = open;
  if (!editor) return;
  const text = await editor.capture();
  editor.close();
  if (text !== null) await offer(text);
}
