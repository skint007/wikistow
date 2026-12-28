// Today's note on the phone (#1734): what its screens say and open, kept
// apart from them so it runs in Node's tests. The rule itself is the client
// library's (`todaysNote`), which the web runs too.
import type { TodaysNote } from '@wikistow/client';
import { folderChain, foldersById } from '@wikistow/client/sharing-model';
import type { FolderId, PageId, SpaceId } from '@wikistow/contracts';
import { openedName, shown, type Tree } from './pages';
import { filled, type Words } from './words';

/** What the phone asks before it can open today's note. */
export type Question = Exclude<TodaysNote, { kind: 'open' }>;

/** A question's title and what it says, in the language shown. */
export function questionText(
  words: Words,
  question: Question,
  offline: boolean,
): { title: string; text: string } {
  const w = words.daily;
  switch (question.kind) {
    case 'set-up':
      return {
        title: w.setUp,
        text: {
          first: w.setUpFirst,
          'folder-gone': w.folderGone,
          'read-only': w.readOnly,
          'template-gone': w.templateGone,
        }[question.why],
      };
    case 'fill':
      return { title: filled(w.fill, { day: question.day }), text: w.fillNote };
    case 'choose':
      return { title: filled(w.choose, { day: question.day }), text: w.chooseNote };
    case 'unsure':
      return {
        title: w.unsure,
        text: {
          unreadable: filled(w.unreadable, { count: String(question.count) }),
          'not-kept': filled(w.notKept, { count: String(question.count) }),
          waiting: w.waiting,
          seen: w.seen,
        }[question.why],
      };
    case 'no-template':
      return {
        title: w.noTemplate,
        text:
          question.why === 'unread'
            ? offline
              ? w.templateOffline
              : w.templateUnread
            : question.why === 'newer'
              ? words.newTab.templateNewer
              : words.newTab.templateEmpty,
      };
    case 'unread':
      return { title: w.unread, text: offline ? w.unreadOffline : w.unreadOnline };
  }
}

/**
 * The Pages tab's screens once a note that was there already opens: those it
 * shows now (`before`) with the page over them, or as they are where it is
 * in front already.
 */
export function noteRoutes(
  before: readonly unknown[] | undefined,
  note: { spaceId: SpaceId; pageId: PageId; day: string },
): unknown[] {
  const under = before && before.length > 0 ? [...before] : [{ name: 'Places' }];
  const top = under.at(-1) as { name: string; params?: { pageId?: string } };
  if (top.name === 'Page' && top.params?.pageId === note.pageId) return under;
  const { spaceId, pageId, day } = note;
  return [...under, { name: 'Page', params: { spaceId, pageId, title: day, emoji: null } }];
}

/** The folder chosen, by its names from the space's, or null where the tree has it no more. */
export function folderText(
  tree: Pick<Tree, 'space' | 'folders'>,
  folderId: FolderId | null,
  unreadable: string,
): string | null {
  const folders = foldersById(tree.folders);
  if (folderId !== null && !folders.has(folderId)) return null;
  const space = tree.space ? openedName(tree.space.metadata) : null;
  const names = folderChain(folders, folderId).map(
    (folder) => openedName(folder.metadata) ?? unreadable,
  );
  return [...(space === null ? [] : [space]), ...names].map(shown).join(' / ');
}
