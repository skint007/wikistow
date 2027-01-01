/** The editor's page and its saves, as saving what it holds needs them. */
export type SettledEditor = {
  /** Wait for files being added; true if some still are, as with `hurry`, which waits for none. */
  filesIn(hurry: boolean): Promise<boolean>;
  /** Take no more edits, so nothing typed meanwhile is left out. */
  hold(): void;
  /**
   * The text the page holds, once work still under way in it has gone in:
   * `pastes`, a long paste still being checked, or `all`, files being
   * added too. Null if it doesn't say in time.
   */
  read(work: 'pastes' | 'all'): Promise<string | null>;
  /** Whether the page is there to say its text. */
  open(): boolean;
  edit(text: string): void;
  flush(): Promise<void>;
};

/**
 * Save what the editor holds now, and hold it. False if it didn't say all
 * of it, once open: what it holds may not be saved, whatever its session
 * says.
 *
 * The visual editor checks a long paste before it goes in, and the text it
 * gives until then leaves it out. Read so, that text would count as all
 * saved, and the paste would go with the editor (#1859): every read here
 * waits for it.
 */
export async function settleEditor(
  editor: SettledEditor,
  { hurry = false, work = 'pastes' }: { hurry?: boolean; work?: 'pastes' | 'all' } = {},
): Promise<boolean> {
  // Files being added first: their links then go in before the text is read.
  // Lock and Sign out (`hurry`) don't wait for them, which may take minutes:
  // files still being added count as unsaved, and the person is asked.
  const stalled = await editor.filesIn(hurry);
  editor.hold();
  const text = await editor.read(work);
  if (text !== null) editor.edit(text);
  await editor.flush();
  return !stalled && (text !== null || !editor.open());
}
