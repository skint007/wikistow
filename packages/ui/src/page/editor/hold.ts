/**
 * The visual editor's hold: while text the page editor gave it is checked,
 * or it can't show the page's text, it takes no edit. What the person began
 * before then, a long paste being checked or a toolbar's form, waits until
 * it's over (`over`), and none of it is dropped without a word.
 */
export type Hold = {
  /** Whether it takes no edit for now. */
  on(): boolean;
  /**
   * Whether it takes edits: true if it does, false if it won't until the
   * page's text changes, as it can't show it or another editor took its
   * place; else, once that's known, which.
   */
  over(): boolean | Promise<boolean>;
  /** `markdown`, pasted or dropped, can't go in here any more: the page takes it. */
  lost(markdown: string): void;
  /** Text pasted or dropped went in once it was checked. */
  placed(): void;
};
