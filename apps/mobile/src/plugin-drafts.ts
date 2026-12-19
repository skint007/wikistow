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
   * Make `changes` the person's next edit, on top of `base`, the draft the
   * plugin read: the revision saved. Refused as a conflict once the draft
   * changed since `base`, and as `unloaded` if the plugin no longer runs
   * (`live`) once its turn comes.
   */
  revise(base: string, changes: PayloadChanges, live: () => boolean): Promise<string>;
  /**
   * A plugin moved the page to the trash: the editor takes it as taken
   * away, as when anyone else deletes it, keeping what wasn't saved to copy.
   */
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
