import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useQueryClient } from '@tanstack/react-query';
import type { PageId, SpaceId } from '@wikistow/contracts';
import { showsDraftChanges } from '@wikistow/client/page-view';
import { useSyncExternalStore } from 'react';
import { Alert } from 'react-native';
import { ORDER, type PageAction } from '../page-actions';
import { doneOn, onRunning, runningChanges, runningOn, startOn } from '../page-running';
import { isolated, shown as shownName } from '../pages';
import {
  detachMessage,
  NeedsConnection,
  PublishFirst,
  publishDraft,
  publishMessage,
  unpublishMessage,
} from '../publishing';
import { filled } from '../words';
import type { PageComments } from './PageComments';
import type { PageState, PagesParams, PagesTools } from './PagesTab';
import type { SheetName } from './PageSheets';
import type { Ask } from './WaitingChanges';
import { usePageManage } from './page-manage';
import { useShareRoot } from './ShareScreen';

/**
 * The page as its actions see it: the screen's tools, where it is, and
 * what the screen shows of it.
 */
export type PageShown = {
  tools: PagesTools;
  navigation: NativeStackNavigationProp<PagesParams, 'Page'>;
  page: { spaceId: SpaceId; pageId: PageId };
  /** The page as it opened, its version shown or not; null while it opens, or when nothing of it shows. */
  opened: PageState | null;
  /** The page's title as the screen shows it: the version's, or the tree's while it opens. */
  title: string;
  /** Open the page in the web app. */
  inBrowser: () => void;
  /** Online, and the session confirmed (`live`): what reads and writes the server go by. */
  live: () => boolean;
  /** Ask in the screen itself (`useConfirm`), which goes with it. */
  ask: Ask;
  /** The page the screen shows now: the Page route is reused for another from Search. */
  onScreen: () => PageId;
  /** Open one of the page's sheets (`PageSheets`), bound to the page as it is now. */
  openSheet: (sheet: SheetName) => void;
  /** The page's comments, while a version of it shows (`useReaderComments`); null otherwise. */
  comments?: PageComments | null;
};

/**
 * Every action the page offers now, for its bar and "…" menu (`PageBar`).
 * An issue that brings one adds its hook here: History, Comments and
 * Share on the bar (#1258, #1259, #1260), Rename, Move and Delete in the
 * menu (#1240–#1242). Each gives its action, or null where it isn't
 * offered, as the web leaves its button out.
 */
export function usePageActions(shown: PageShown): (PageAction | null)[] {
  return [
    useHistory(shown),
    useComment(shown),
    useShare(shown),
    useEdit(shown),
    useDetach(shown),
    usePublish(shown),
    useDiscard(shown),
    useUnpublish(shown),
    ...usePageManage(shown),
    useInBrowser(shown),
  ];
}

/**
 * History, on the bar, for anyone the page opened for, as the web's
 * toolbar has it: its published versions in a sheet (`HistorySheet`),
 * each for an editor to restore as the draft. Viewing one on the page is
 * still the browser's (#1336). It reads the
 * server.
 */
function useHistory({ tools, opened, live, openSheet }: PageShown): PageAction | null {
  if (!opened) return null;
  return {
    id: 'history',
    label: tools.words.pageHistory.title,
    icon: 'time-outline',
    place: 'bar',
    order: ORDER.history,
    waits: live() ? null : tools.words.pagePublish.needsConnection,
    run: () => openSheet('history'),
  };
}

/**
 * Discard changes, in the menu of a published page's draft that has
 * changes, for an editor, as the web's draft view has it (#945): a sheet
 * that describes at once which version comes back and whose changes go,
 * then makes the publication the draft again (`DiscardSheet`). It needs
 * the server, and waits for a change of the page on this phone to be sent.
 */
function useDiscard({ tools, page, opened, live, openSheet }: PageShown): PageAction | null {
  useSyncExternalStore(onRunning, runningChanges);
  if (
    !opened ||
    opened.audience !== 'draft' ||
    opened.viewer.role === 'reader' ||
    !opened.heads.publishedHead ||
    !showsDraftChanges(opened.heads)
  )
    return null;
  const { words } = tools;
  const now = runningOn(tools.ctx, page.pageId);
  return {
    id: 'discard',
    label: words.pageDiscard.discardChanges,
    icon: 'arrow-undo-outline',
    place: 'menu',
    order: ORDER.discard,
    destructive: true,
    busy: now === 'discard',
    disabled: now !== null && now !== 'discard',
    waits: !live()
      ? words.pagePublish.needsConnection
      : opened.waiting
        ? words.pagePublish.sendsFirst
        : null,
    run: () => openSheet('discard'),
  };
}

/**
 * Share, on the bar, where the web's toolbar has it (#1260): the share the
 * page is in, or its folder, for an owner of the space whose standing the
 * check confirmed (`useShareRoot`). It needs the server.
 */
function useShare({ tools, navigation, page, opened, live }: PageShown): PageAction | null {
  const root = useShareRoot(tools, page.spaceId, opened?.info.parentId ?? null, { covering: true });
  if (!opened || !root) return null;
  return {
    id: 'share',
    label: tools.words.sharing.shareButton,
    icon: 'share-outline',
    place: 'bar',
    order: ORDER.share,
    waits: live() ? null : tools.words.pagePublish.needsConnection,
    run: () => navigation.push('Share', { spaceId: page.spaceId, ...root }),
  };
}

/**
 * One action at a time on the page's version, across its screens
 * (`page-running.ts`): this one shown working while it runs, the others
 * dimmed. What it changed loads again once it is done, failed or not, and a
 * failure is said, in `message`'s words.
 */
function useRunning(
  { tools, page }: PageShown,
  action: string,
  message: (error: unknown) => string,
) {
  const queries = useQueryClient();
  const { ctx } = tools;
  useSyncExternalStore(onRunning, runningChanges);
  const now = runningOn(ctx, page.pageId);
  const run = (label: string, work: () => Promise<void>) => {
    if (!startOn(ctx, page.pageId, action)) return;
    void work()
      .catch((error: unknown) => Alert.alert(label, message(error)))
      .finally(() => {
        doneOn(ctx, page.pageId);
        void queries.invalidateQueries({ queryKey: ['page', page.spaceId] });
        void queries.invalidateQueries({ queryKey: ['tree', page.spaceId] });
      });
  };
  return {
    busy: now === action,
    disabled: now !== null && now !== action,
    run,
    words: tools.words,
  };
}

/**
 * Publish, on the bar beside Edit, where the web's toolbar has it: in the
 * draft, for someone who can publish the page (`pageView`'s `publish`).
 * Offline, or after a change of the page waiting on this phone, it waits
 * here and goes once that is sent (#331); online it publishes at once,
 * and the page turns to the publication, as the web's does.
 */
function usePublish(shown: PageShown): PageAction | null {
  const { tools, navigation, page, opened, live, title, onScreen } = shown;
  const { busy, disabled, run, words } = useRunning(shown, 'publish', (error) =>
    publishMessage(tools.words, error),
  );
  const draftHead = opened?.info.heads.draftHead ?? null;
  if (
    !opened ||
    opened.audience !== 'draft' ||
    opened.viewer.role === 'reader' ||
    !opened.viewer.canPublish ||
    draftHead === null
  )
    return null;
  const { ctx, library } = tools;
  const label = words.pagePublish.publish;
  return {
    id: 'publish',
    label,
    icon: 'checkmark',
    place: 'bar',
    order: ORDER.publish,
    primary: true,
    busy,
    disabled,
    run: () =>
      run(label, async () => {
        // Left meanwhile, as to Edit and back: the page stays as the person turned it.
        let left = false;
        const stopListening = navigation.addListener('blur', () => {
          left = true;
        });
        let done;
        try {
          done = await publishDraft({
            live,
            // Read strictly: one that can't be read for now stops it, never
            // letting the server's older draft go out over a change waiting.
            waiting: async () =>
              ((await ctx.keptContent?.queue.waitingNow(page.pageId)) ?? []).length > 0,
            linked: async () =>
              (await library.publicLinks(ctx, page.spaceId)).some(
                (link) => link.pageId === page.pageId,
              ),
            publish: async () => {
              await library.publishPage(ctx, page);
            },
            queue: () => library.pageWriter(ctx, live).publish({ page, title, draftHead }),
          });
        } finally {
          stopListening();
        }
        // Turned to the publication only if the screen still shows this page.
        if (done === 'published' && !left && onScreen() === page.pageId && navigation.isFocused())
          navigation.setParams({ view: 'published' });
      }),
  };
}

/**
 * Unpublish…, in the menu, for someone who can publish the page, once it
 * is published: asked first, with what the web's dialog says, then the
 * publication shown is unpublished, refused if someone published or
 * unpublished since, or who can read it changed (section 11). It needs
 * the server.
 */
function useUnpublish(shown: PageShown): PageAction | null {
  const { tools, page, opened, live, title, ask } = shown;
  const { busy, disabled, run, words } = useRunning(shown, 'unpublish', (error) =>
    unpublishMessage(tools.words, error),
  );
  const publishedHead = opened?.heads.publishedHead ?? null;
  if (!opened || opened.viewer.role === 'reader' || !opened.viewer.canPublish || !publishedHead)
    return null;
  const said = words.pagePublish;
  const { ctx, library } = tools;
  // A copy of another page has no draft here (section 13).
  const copy = opened.info.heads.draftHead === null;
  // What was seen as the page opened: anything newer is refused.
  const seen = { publishedHead, permissionVersion: opened.info.permissionVersion };
  return {
    id: 'unpublish',
    label: said.unpublish,
    icon: 'eye-off-outline',
    place: 'menu',
    order: ORDER.unpublish,
    busy,
    disabled,
    // A Publish of this phone's still to go would publish the page again
    // after it: once confirmed, the queue, read strictly, says so (below).
    waits: live() ? null : said.needsConnection,
    run: () =>
      run(said.unpublish, async () => {
        // Asked first, before anything is awaited: the question covers the
        // screen, so it is about the page in front of the person.
        const go = await ask(
          filled(said.unpublishTitle, { name: isolated(shownName(title || words.pages.untitled)) }),
          [
            said.unpublishDescription,
            said.unpublishNoRecall,
            copy ? said.unpublishKeepCopy : said.unpublishKeepPage,
          ].join('\n\n'),
          said.unpublishButton,
        );
        if (!go) return;
        // The connection may have gone while the person decided, or a
        // Publish gone into the queue meanwhile.
        if (!live()) throw new NeedsConnection();
        const queued = (await ctx.keptContent?.queue.waitingNow(page.pageId)) ?? [];
        if (queued.some((entry) => entry.kind === 'publish' && entry.failure === null))
          throw new PublishFirst();
        await library.unpublishPage(ctx, page, seen as Parameters<typeof library.unpublishPage>[2]);
      }),
  };
}

/**
 * Detach to edit…, on the bar where Edit is, for a copy of another page
 * that this person can publish (`pageView`'s `detach`), as the web's
 * toolbar has it: asked first, with what the web's dialog says, then the
 * copy becomes a page of its own, its draft from its latest publication
 * (section 13), and the page turns to that draft, where Edit is. It needs
 * the server.
 */
function useDetach(shown: PageShown): PageAction | null {
  const { tools, navigation, page, opened, live, title, ask, onScreen } = shown;
  const { busy, disabled, run, words } = useRunning(shown, 'detach', (error) =>
    detachMessage(tools.words, error),
  );
  if (!opened?.detach) return null;
  const said = words.pageDetach;
  const { ctx, library } = tools;
  return {
    id: 'detach',
    label: said.detach,
    icon: 'unlink-outline',
    place: 'bar',
    order: ORDER.detach,
    busy,
    disabled,
    waits: live() ? null : words.pagePublish.needsConnection,
    run: () =>
      run(said.detach, async () => {
        // Asked first, before anything is awaited, about the page in front of the person.
        const go = await ask(
          filled(said.title, { name: isolated(shownName(title || words.pages.untitled)) }),
          [said.description, said.note].join('\n\n'),
          said.button,
        );
        if (!go) return;
        // The connection may have gone while the person decided.
        if (!live()) throw new NeedsConnection();
        let left = false;
        const stopListening = navigation.addListener('blur', () => {
          left = true;
        });
        try {
          await library.detachPublication(ctx, page);
        } finally {
          stopListening();
        }
        // Turned to its draft, as the web's, only if the screen still shows this page.
        if (!left && onScreen() === page.pageId && navigation.isFocused())
          navigation.setParams({ view: 'draft' });
      }),
  };
}

/**
 * Comment, on the bar: the page's comments, as the web's Comments button
 * opens them, with how many threads are open and a dot when one has a
 * comment from someone else since they were last opened (decision 8).
 * Comments need the server: offline it waits, and a press says so.
 */
function useComment({ tools, comments, live }: PageShown): PageAction | null {
  if (!comments) return null;
  const said = tools.words.comments;
  const { count, fresh } = comments.badge;
  return {
    id: 'comment',
    label: said.button,
    icon: 'chatbubble-outline',
    place: 'bar',
    order: ORDER.comment,
    run: comments.open,
    // Not before the version shown has a region to write in, as a page made
    // offline that hasn't been made on the server yet.
    waits: !live()
      ? said.needsConnection
      : comments.page.region === null
        ? said.stillOpening
        : null,
    ...(count > 0 && { count }),
    ...(fresh && { fresh: true }),
    spoken: fresh
      ? filled(said.buttonNew, { label: count > 0 ? `${said.button} ${count}` : said.button })
      : count > 0
        ? `${said.button} ${count}`
        : said.button,
  };
}

/** Edit: the draft in the web's editors (`EditScreen`), for someone who can edit it. */
function useEdit({ tools, navigation, page, opened }: PageShown): PageAction | null {
  if (!opened?.editable) return null;
  return {
    id: 'edit',
    label: tools.words.edit.edit,
    icon: 'create-outline',
    place: 'bar',
    order: ORDER.edit,
    // The draft, as the web's Edit opens its draft view: back from the
    // editor, the page shows what was typed, with Publish beside Edit.
    run: () => {
      navigation.setParams({ view: 'draft' });
      navigation.push('Edit', page);
    },
  };
}

/**
 * Open in browser: the page in the web app, for what the phone doesn't do,
 * whatever the page shows, a failure to open it too.
 */
function useInBrowser({ tools, inBrowser }: PageShown): PageAction {
  return {
    id: 'in-browser',
    label: tools.words.unlock.openBrowser,
    icon: 'open-outline',
    place: 'menu',
    order: ORDER.inBrowser,
    run: inBrowser,
  };
}
