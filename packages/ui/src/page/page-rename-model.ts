import {
  renamedReason,
  type DraftOnly,
  type InEditor,
  type PageId,
  type Renamed,
} from '@wikistow/client';
import { i18n } from '../i18n';

// Renaming a page from its menu (#816). The rules and the rename itself
// are the client library's (`page-rename.ts`), shared with the phone
// (#1241); what a rename says, and the draft view renaming in its editor,
// are the web's.

export {
  draftOnly,
  NoDraftToRename,
  onlyTitleDiffers,
  RENAME_TRIES,
  RenameNeedsQueue,
  renameOnDevice,
  renameOperations,
  renamePage,
  RenameSendsFirst,
  titledSo,
  titleOf,
  type DraftOnly,
  type InEditor,
  type RenameHeads,
  type Renamed,
  type RenameOperations,
} from '@wikistow/client';

// What a rename says is the `page` catalog's `rename.*`, in the language shown.
const say = i18n.getFixedT(null, 'page', 'rename');

/** What the rename dialog says will happen, before Save. */
export function renameNote(why: DraftOnly | InEditor | null): string {
  return say(`before.${why ?? 'publishes'}`);
}

/** What a rename that didn't do what the dialog said says instead, or null. */
export function renamedNote(renamed: Renamed, said: DraftOnly | InEditor | null): string | null {
  const reason = renamedReason(renamed, said);
  return reason === null ? null : say(`after.${reason}`);
}

/**
 * Renaming a page whose draft is open in the draft view of this tab: the
 * view renames it in its editor, as its title field would, so the editor
 * never meets the rename as someone else's save, and a live session takes
 * it as this person's change (the session's `title` text). `plan` says
 * beforehand why it would go into the draft only, as far as the editor
 * knows, for the dialog to say.
 */
export type EditorRename = {
  rename: (title: string) => Promise<Renamed>;
  plan: () => InEditor | null;
};

const inEditors = new Map<PageId, EditorRename>();

/** The draft view of `pageId` renames it in its editor, until the returned function is called. */
export function renamingInEditor(pageId: PageId, rename: EditorRename): () => void {
  inEditors.set(pageId, rename);
  return () => {
    if (inEditors.get(pageId) === rename) inEditors.delete(pageId);
  };
}

/** How the draft view open on `pageId` in this tab renames it, if one is. */
export const editorRename = (pageId: PageId): EditorRename | null => inEditors.get(pageId) ?? null;
