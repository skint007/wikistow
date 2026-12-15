// What the New tab (#1240) works out before it makes anything: the
// templates a space offers, as the web's New page from template lists them,
// and the title one suggests. Kept apart from the screen, so it runs in
// Node's tests.
import type { FolderId, PageId, RevisionId, SpaceId } from '@wikistow/contracts';
import { shown } from './pages';
import type { Tree } from './pages';

/** The template helpers of the client library this needs (`templates.ts`). */
export type TemplateLibrary = {
  templatesIn: typeof import('@wikistow/client').templatesIn;
  fillTemplate: typeof import('@wikistow/client').fillTemplate;
};

/** A template as listed: the page, the folders it is in, and the version to copy. */
export type Template = {
  pageId: PageId;
  /** Its folders, then its title, as one line, each name shown safely. */
  label: string;
  /** Its draft, or for a reader its publication, as the tree last listed it. */
  head: RevisionId;
  /** Listed by its draft's title, which a move to reader takes away. */
  draft: boolean;
};

/**
 * The space's templates, the pages in a folder named Templates, as the web
 * lists them (`templatesIn`): each by its folders and title, and only those
 * with a version to copy, which a copy unpublished here hasn't.
 */
export function templatesOf(tree: Tree, library: TemplateLibrary, untitled: string): Template[] {
  const folders = tree.folders.map(({ id, parentId, metadata }) => ({
    id,
    parentId,
    name: metadata?.opened.kind === 'current' ? metadata.opened.metadata.name : null,
  }));
  return library.templatesIn(folders, tree.pages).flatMap(({ page, path }) => {
    const head = (page.draftHead ?? page.publishedHead) as RevisionId | null;
    if (!head) return [];
    const title = page.title?.trim() || untitled;
    return [
      {
        pageId: page.id as PageId,
        label: [...path, title].map(shown).join(' › '),
        head,
        draft: page.draftHead !== null && page.draftHead !== undefined,
      },
    ];
  });
}

/**
 * The title a template suggests, as the web's does: its own filled in, but
 * only where filling it changed it, since two pages of one title make their
 * wikilinks ambiguous. Empty for none.
 */
export function suggestedTitle(
  library: TemplateLibrary,
  title: string,
  values: { me: string; asked: Record<string, string>; now: Date },
): string {
  const filled = library.fillTemplate(title, { ...values, title: '' }).trim();
  return filled === title.trim() ? '' : filled;
}

/** A name as typed, trimmed, or null where none was: nothing is made without one. */
export function nameOf(typed: string): string | null {
  const name = typed.trim();
  return name === '' ? null : name;
}

/** Where something made goes: a folder of a space, or its top. */
export type Place = { spaceId: string; folderId: FolderId | null };

/** What was made, for the tabs to open: a page in its editor, or a folder's tree. */
export type Made =
  | { kind: 'page'; spaceId: SpaceId; pageId: PageId; name: string }
  | { kind: 'folder'; spaceId: SpaceId; folderId: FolderId; name: string };

/**
 * The Pages tab's screens once `made` opens (`openMade`): those it shows
 * now (`before`, the spaces' list when it has none yet) as they are, then
 * a page's draft with its editor over it, as Edit opens one, or a folder's
 * tree. `title` is the name as shown.
 */
export function madeRoutes(
  before: readonly unknown[] | undefined,
  made: Made,
  title: string,
): unknown[] {
  const under = before && before.length > 0 ? [...before] : [{ name: 'Places' }];
  if (made.kind === 'folder') {
    return [
      ...under,
      { name: 'Tree', params: { spaceId: made.spaceId, folderId: made.folderId, title } },
    ];
  }
  const page = { spaceId: made.spaceId, pageId: made.pageId };
  return [
    ...under,
    { name: 'Page', params: { ...page, title, emoji: null, view: 'draft' } },
    { name: 'Edit', params: page },
  ];
}

/**
 * Whether what the server took away of a page (`taken`, `takenAway`) hides
 * what was read of it at `asked`, as the reader judges it (`goneSince`): a
 * refusal hides it; a move to reader its draft, and anything an editor was
 * shown. A reader's answers are each noted as taken away, so one that only
 * says again that they read the publication hides nothing they read.
 */
export function takenSince(
  taken: { at: number; refused: boolean } | undefined,
  read: { asked: number } & (
    | { kind: 'version'; audience: string; role: string }
    | { kind: 'none' }
  ),
): boolean {
  if (taken === undefined || taken.at <= read.asked) return false;
  if (taken.refused) return true;
  return read.kind === 'version' && (read.audience === 'draft' || read.role !== 'reader');
}
