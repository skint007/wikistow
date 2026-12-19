// The draft open in the phone's editor, which plugins change through it
// (#1270), as the web's plugins change a draft open in its draft view
// (`packages/ui/src/plugins/drafts.ts`): what is typed is saved first, and
// the change is the person's next edit, so the editor never falls behind
// and nothing typed is written over.
import type { PayloadChanges } from '@wikistow/client';

/** The editor's draft, as a plugin's page operations reach it. */
export type PluginDraft = {
  page: { spaceId: string; pageId: string };
  /** Save what is typed, as a plugin's read then gets it; refused if it can't be saved. */
  flush(): Promise<void>;
  /**
   * Save what is typed, as `flush`, and keep the editor held, so nothing is
   * typed until the returned function lets it go: as the page goes to the
   * trash, what was typed goes with it, and nothing after.
   */
  hold(): Promise<() => void>;
  /**
   * Make `changes` the person's next edit, on top of `base`, the draft the
   * plugin read: the revision saved. Refused as a conflict once the draft
   * changed since `base`.
   */
  revise(base: string, changes: PayloadChanges): Promise<string>;
  /** The page went to the trash: the editor leaves it, so nothing is typed into it. */
  gone(): void;
};

/** The drafts open now, oldest first: one at a time is what the app opens. */
let open: readonly PluginDraft[] = [];

/** `draft` is open in the editor until the returned function runs. */
export function draftOpened(draft: PluginDraft): () => void {
  open = [...open, draft];
  return () => {
    open = open.filter((each) => each !== draft);
  };
}

/** The draft of `pageId` open in the editor, if one is. */
export const draftOf = (pageId: string): PluginDraft | null =>
  [...open].reverse().find((draft) => draft.page.pageId === pageId) ?? null;
