// What plugins' page operations need of the phone (#1270), as the web's
// host gives its own (`packages/ui/src/plugins/app-plugins.ts`): the Pages
// tab's trees and the session's index, the tree's names, and the trash as
// the page's own Delete takes a page: asked first, then a notice with Undo.
import { CommonActions, type NavigationProp, type ParamListBase } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { QueryClient } from '@tanstack/react-query';
import { ApiError, noAnswer } from '@wikistow/client/api';
import { pageRoutes, type SpaceId } from '@wikistow/contracts';
import { isolated, shown } from '../pages';
import type { PluginPagesTools } from '../plugins';
import type { TrashAsked } from '@wikistow/client/plugin-host';
import { filled } from '../words';
import { failureText } from './node-actions';
import { showNotice } from './Notice';
import { inTrash } from './TrashScreen';
import type { Ask } from './WaitingChanges';
import { givenUpOnNarrowing, titlesRead } from '../trust-checked';
import {
  live,
  reloaded,
  spacesOptions,
  treeChanged,
  treeOptions,
  type PagesParams,
  type PagesTools,
} from './PagesTab';

/** How far apart Undo restores each page, as a plugin's batch moved them (`BATCH_INTERVAL_MS`). */
const RESTORE_MS = 1000;

/** The phone's part of plugins' page operations, with the session's tools as they are now. */
export function pluginPagesTools(
  tools: () => PagesTools,
  queries: QueryClient,
  /** The signed-in screens' own question (`useConfirm`), which goes with them. */
  confirm: () => { ask: Ask; cancel: () => void },
): PluginPagesTools {
  /** The trash's questions, one at a time. */
  let prompts: Promise<unknown> = Promise.resolve();
  /** What `options` holds, loaded again only once a change marked it, as the web's `latest`. */
  const latest = <T>(options: { queryKey: readonly unknown[]; queryFn: () => Promise<T> }) =>
    queries.fetchQuery({ ...options, staleTime: Infinity });
  const untitled = () => tools().words.pages.untitled;

  /**
   * What changed: the spaces' trees (which mark the index changed too), the
   * pages shown, the trash and the queue, and what's kept of them online,
   * as the web's `contentChanged` shows a plugin's change at once.
   */
  const shows = async (spaceIds: readonly string[]) => {
    const now = tools();
    now.index.changed();
    await Promise.all([
      ...spaceIds.map((spaceId) => treeChanged(queries, spaceId)),
      reloaded(queries, ['page']),
      reloaded(queries, ['trash']),
      reloaded(queries, ['queue']),
    ]);
    if (live(now)) for (const spaceId of spaceIds) now.keepSpace(spaceId as SpaceId);
  };

  /**
   * Ask the person about a plugin's pages, named as the phone trusted at
   * `readAt`: in the signed-in screens, not a system alert, which on
   * Android outlives a lock and would show the pages' names over it; gone
   * with them, it is no. One at a time, as the web's prompts take turns.
   * Not asked once whom the phone trusts narrowed since the pages' trees
   * were read, and given up if it narrows while shown, as it would name
   * them by titles checked before (#1479): each is no.
   */
  const ask = (
    { plugin, pages }: TrashAsked,
    unloads: AbortSignal,
    readAt: number | null,
  ): Promise<boolean> => {
    const words = tools().words.pluginTrash;
    const one = pages.length === 1;
    const count = String(pages.length);
    // Each page by the folders it is in, then its title, as the web's
    // prompt lists them; a folder it can't read is named so.
    const list = pages
      .map(({ title, folders }) => {
        const path = folders.map((folder) => folder || words.unreadableFolder);
        const names = [...path, title?.trim() ? title : untitled()];
        return `• ${names.map((name) => isolated(shown(name))).join(' › ')}`;
      })
      .join('\n');
    // Its answer, settled once: by the person, or no as soon as its
    // plugin unloads, or whom the phone trusts narrows since its pages'
    // trees were read, whether it is asked yet or still waits its turn.
    const { signal, stop } = givenUpOnNarrowing(() => tools().ctx.trust, readAt, unloads);
    if (signal.aborted) return Promise.resolve(false);
    let settle!: (agreed: boolean) => void;
    const answered = new Promise<boolean>((resolve) => {
      settle = resolve;
    });
    let done = false;
    let showing = false;
    const finish = (agreed: boolean) => {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', abort);
      stop();
      settle(agreed);
    };
    // Its own question goes; one another plugin asks stays.
    const abort = () => {
      if (showing) confirm().cancel();
      finish(false);
    };
    signal.addEventListener('abort', abort, { once: true });
    const turn = prompts.then(async () => {
      if (done) return;
      showing = true;
      try {
        finish(
          await confirm().ask(
            filled(one ? words.titleOne : words.titleMany, { count }),
            `${filled(one ? words.asksOne : words.asksMany, { name: isolated(shown(plugin)), count })}\n\n${list}`,
            words.move,
            one ? words.keepOne : words.keepMany,
          ),
        );
      } finally {
        showing = false;
        finish(false);
      }
    });
    prompts = turn.catch(() => {});
    return answered;
  };

  return {
    tree: (spaceId) => latest(treeOptions(tools(), spaceId as SpaceId)),
    index: () => tools().index.latest(),
    labels: {
      folder: (folder) =>
        folder.metadata?.opened.kind === 'current'
          ? folder.metadata.opened.metadata.name
          : tools().words.pages.unreadableFolder,
      page: (page) => (page.title?.trim() ? page.title : untitled()),
    },
    changed: (spaceId) => void shows([spaceId]),
    trash: {
      spaces: () => latest(spacesOptions(tools(), queries)),
      // As the page's own Delete asks (`useOwnerActs`): only offline does the
      // check wait for the server; online, no answer refuses.
      adder: (spaceId) =>
        tools()
          .library.manage.adderToConfirm(tools().ctx, spaceId)
          .then(
            (unconfirmed) => (unconfirmed ? 'unconfirmed' : 'owner'),
            (error: unknown) => (noAnswer(error) && !live(tools()) ? 'checking' : 'unconfirmed'),
          ),
      // Its pages named by their trees as read for this move, asked only
      // while the phone trusts what it did as they were: trees read under two
      // counts aren't (#1479).
      asking: () => {
        const read = titlesRead(() => tools().ctx.trust);
        return {
          tree: (spaceId) => read.read(() => latest(treeOptions(tools(), spaceId))),
          ask: (asked, signal) => ask(asked, signal, read.at()),
        };
      },
      remove: (ctx, { spaceId, pageId, title }) =>
        tools()
          .library.pageWriter(ctx, () => live(tools()))
          .deleteNode({
            spaceId,
            nodeId: pageId,
            node: 'page',
            name: title?.trim() ? title : untitled(),
            // The prompt says it goes to the trash (#1600).
            mayDrop: false,
          }),
      after: (plugin, { spaceIds, trashed, waiting }) => {
        const now = tools();
        const words = now.words.pluginTrash;
        void shows(spaceIds);
        const name = isolated(shown(plugin));
        const later =
          waiting === 0
            ? ''
            : ` ${filled(waiting === 1 ? words.laterOne : words.laterMany, { count: String(waiting) })}`;
        if (trashed.length === 0 && waiting > 0) {
          showNotice({
            ctx: now.ctx,
            message: filled(waiting === 1 ? words.waitingOne : words.waitingMany, {
              name,
              count: String(waiting),
            }),
          });
        }
        if (trashed.length === 0) return;
        showNotice({
          ctx: now.ctx,
          message: `${filled(trashed.length === 1 ? words.movedOne : words.movedMany, {
            name,
            count: String(trashed.length),
          })}${later}`,
          // Back as the page's own Delete takes one back, a second apart,
          // one action in the session's trash at a time: those still in the
          // trash, listed once each time, so Undo again after a failure
          // takes back what is left.
          undo: async () => {
            const back = tools();
            // The trash is the server's: offline nothing is sent.
            if (!live(back)) throw new ApiError(0, 'network', 'Offline');
            const ran = await inTrash(back.ctx, async () => {
              try {
                const { items } = await back.ctx.api.call(pageRoutes.listTrash);
                const wanted = new Set<string>(trashed);
                let first = true;
                for (const { trashId, nodeId } of items) {
                  if (!wanted.has(nodeId)) continue;
                  if (!first) await new Promise((resolve) => setTimeout(resolve, RESTORE_MS));
                  first = false;
                  await back.library.trash.restore(back.ctx, trashId);
                }
              } finally {
                // What came back shows, even when the rest didn't.
                await shows(spaceIds);
              }
            });
            if (!ran) throw new Error('Busy');
          },
          undoFailed: (error) => failureText(tools(), error),
          signedOut: () => tools().signedOut(),
        });
      },
    },
  };
}

/** Whether a route's params name `pageId`: a page's own screens as `pageId`, its sheets (Move, Rename) as `id`. */
const namesPage = (params: object | undefined, pageId: string) =>
  !!params &&
  (('pageId' in params && params.pageId === pageId) || ('id' in params && params.id === pageId));

/**
 * Every screen of the stack reading `pageId` goes, as the web leaves a page
 * a plugin moved to the trash for its space: what is left in the stack
 * shows. An editor of it stays, and takes its page as taken away
 * (`PluginDraft.gone`), keeping what wasn't saved to copy before it goes.
 */
export function leavePage(
  navigation: NativeStackNavigationProp<PagesParams>,
  pageId: string,
): void {
  const state = navigation.getState();
  const routes = state.routes.filter(
    (each) => each.name === 'Edit' || !namesPage(each.params, pageId),
  );
  if (routes.length === state.routes.length || routes.length === 0) return;
  navigation.reset({ ...state, routes, index: routes.length - 1 });
}

/**
 * As `leavePage`, from another tab (Search): the Pages tab's stack, as it
 * is now, leaves `pageId`; nothing if that tab was never opened.
 */
export function leavePageFromTab(navigation: NavigationProp<ParamListBase>, pageId: string): void {
  const pages = navigation.getState()?.routes.find((each) => each.name === 'Pages')?.state;
  if (!pages?.key || !('routes' in pages)) return;
  const routes = pages.routes.filter(
    (each) => each.name === 'Edit' || !namesPage(each.params, pageId),
  );
  if (routes.length === pages.routes.length || routes.length === 0) return;
  const reset = CommonActions.reset({ ...pages, routes, index: routes.length - 1 } as never);
  navigation.dispatch({ type: reset.type, payload: reset.payload ?? {}, target: pages.key });
}
