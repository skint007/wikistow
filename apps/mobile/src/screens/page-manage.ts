// The page's "…" menu entries that manage it (#1241): Rename…, Move to…,
// Copy to… and Delete page, where the web's page menu has them (`ORDER`), each
// offered by the same rules as the page's sheet in the tree (`offeredFor`).
import { useQueryClient } from '@tanstack/react-query';
import type { FolderId } from '@wikistow/contracts';
import { Alert } from 'react-native';
import { deleteKind, nodeName, waitingFor, type Held, type Offered } from '../manage';
import { ORDER, type PageAction } from '../page-actions';
import { isolated, shown } from '../pages';
import { filled, type Words } from '../words';
import { useManage } from './ManageSheet';
import * as act from './node-actions';
import type { PageShown } from './PageActions';
import { SETTLE_MS } from './WaitingChanges';
import { titleTrust } from '../trust-checked';

const heldText = (words: Words, held: Held | null) =>
  held === null
    ? null
    : held === 'needsConnection'
      ? words.manage.needsConnection
      : words.manage.sendsFirst;

/** The page's Rename…, Move to…, Copy to… and Delete page, as the tree's sheet offers them for the page. */
export function usePageManage(shown_: PageShown): (PageAction | null)[] {
  const { tools, navigation, page, opened, ask, onScreen, title, titleAt, live } = shown_;
  const { words } = tools;
  const queries = useQueryClient();
  const manage = useManage(tools, page.spaceId);
  const { tree } = manage;
  const listed = tree?.pages.find((each) => each.id === page.pageId);
  const acting: act.Acting | null = listed
    ? {
        spaceId: page.spaceId,
        id: page.pageId,
        kind: 'page',
        name:
          nodeName(
            tree,
            { id: page.pageId, kind: 'page' },
            {
              folder: words.pages.unreadableFolder,
              page: words.pages.untitled,
            },
          ) ?? title,
        parentId: listed.parentId as FolderId | null,
        // What the phone trusted as the tree gave that name (#1479).
        ...titleTrust(tree),
      }
    : null;
  const offers: Offered[] =
    acting && opened && opened.viewer.role !== 'reader'
      ? manage.offersFor({ kind: 'node', acting })
      : [];
  const offer = (action: Offered['action']) => offers.find((each) => each.action === action);

  // Rename…: for an editor who can publish, as a rename publishes, of a
  // page with a draft of its own, as the web's page menu (`mayRename`).
  const renameItem: PageAction | null =
    opened &&
    opened.info.role !== 'reader' &&
    opened.viewer.role !== 'reader' &&
    opened.info.canPublish &&
    opened.info.heads.draftHead !== null
      ? {
          id: 'rename',
          label: words.manage.rename,
          icon: 'pencil',
          place: 'menu',
          order: ORDER.rename,
          // A change of the page waiting here, a move too, goes first, as on the web.
          waits:
            opened.waiting || waitingFor(manage.entries, page.pageId) !== 'none'
              ? words.manage.sendsFirst
              : null,
          run: () =>
            navigation.push('Rename', {
              spaceId: page.spaceId,
              pageId: page.pageId,
              // For the screen's header only: the rename starts from the
              // draft's title as it is when the screen reads it.
              title,
              trustAt: titleAt,
            }),
        }
      : null;

  const move = offer('move');
  const moveItem: PageAction | null =
    move && acting
      ? {
          id: 'move',
          label: words.manage.move,
          icon: 'folder-input',
          place: 'menu',
          order: ORDER.move,
          waits: heldText(words, move.held),
          run: () => navigation.push('Move', acting),
        }
      : null;

  // Copy to…: for an editor, as the web's page menu; it needs the server.
  const copyOffer = offer('copy');
  const copyItem: PageAction | null =
    copyOffer && acting
      ? {
          id: 'copy',
          label: words.moves.copyTo,
          icon: 'copy',
          place: 'menu',
          order: ORDER.copy,
          waits: heldText(words, copyOffer.held),
          run: () => navigation.push('Move', { ...acting, copy: true }),
        }
      : null;

  const del = offer('delete');
  const deleteItem: PageAction | null =
    del && acting && tree
      ? {
          id: 'delete',
          label: words.manage.deletePage,
          icon: 'trash',
          place: 'menu',
          order: ORDER.delete,
          destructive: true,
          waits: heldText(words, del.held),
          run: () =>
            void (async () => {
              // What deleting does, read afresh from what waits here, as the tree's sheet reads it.
              // Unread, or its folder not listed: said as what it would be for the
              // server's, with the trash, and asked again if it isn't so (#1618).
              const entries = await tools.ctx.keptContent?.queue.entries().catch(() => null);
              const kind = entries
                ? deleteKind(tree, acting, entries, tools.library.manage.droppedOnDelete)
                : 'trash';
              // Named as the screen shows it, as the web's page dialog names it.
              // With what the phone trusted as that was checked (#1479).
              const named = title ? { ...acting, name: title, trustAt: titleAt } : acting;
              // Asked only about the page still in front, as it was offered.
              if (onScreen() !== page.pageId || !navigation.isFocused()) return;
              // The page's own screen, which goes once it is deleted.
              const before = navigation.getState();
              const key = before.routes[before.index]?.key;
              // Changes of the page saved here and not sent: dropped, or sent
              // first, as the person chooses (#1341), as what waits here
              // stood when asked, as the web's dialog stood when pressed.
              const drop =
                entries && tools.library.manage.dropOffered(entries, page.pageId)
                  ? { label: words.manage.dropChanges, on: false }
                  : undefined;
              const question = filled(words.manage.deleteTitle, {
                name: isolated(shown(named.name)),
              });
              const go = await ask(
                question,
                kind === 'made'
                  ? words.manage.deleteMade
                  : !live()
                    ? words.manage.deleteOffline
                    : words.manage.deleteNote,
                kind === 'made' ? words.trash.deleteForGood : words.manage.deleteButton,
                undefined,
                drop,
              );
              if (!go) return;
              const remove = (mayDrop: boolean) =>
                act.deleteNode({ tools, queries, tree, entries: manage.entries }, named, {
                  dropChanges: drop?.on ?? false,
                  mayDrop,
                });
              try {
                try {
                  await remove(kind === 'made');
                } catch (error) {
                  if (!(error instanceof tools.library.manage.DropsForGood)) throw error;
                  // Told the trash, but it goes for good: nothing went, and
                  // the person says so knowing that, of the page still in front.
                  if (onScreen() !== page.pageId || !navigation.isFocused()) return;
                  const agreed = await ask(
                    question,
                    words.manage.deleteMade,
                    words.trash.deleteForGood,
                    undefined,
                    undefined,
                    SETTLE_MS,
                  );
                  if (!agreed) return;
                  await remove(true);
                }
              } catch (error) {
                const text = act.failureText(tools, error);
                if (text === null) tools.signedOut();
                // A system alert outlives a lock: it names nothing.
                else Alert.alert(words.manage.deletePage, text);
                return;
              }
              // Gone from where it was: its screen goes, wherever the stack is
              // now, unless Search reused it for another page meanwhile.
              if (onScreen() !== page.pageId || key === undefined) return;
              const now = navigation.getState();
              const routes = now.routes.filter((each) => each.key !== key);
              if (routes.length < now.routes.length) {
                navigation.reset({ ...now, routes, index: routes.length - 1 });
              }
            })(),
        }
      : null;

  return [renameItem, moveItem, copyItem, deleteItem];
}
