import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { PageId, SpaceId } from '@wikistow/contracts';
import { showsDraftChanges } from '@wikistow/client/page-view';
import { useSyncExternalStore } from 'react';
import { Alert } from 'react-native';
import { ORDER, type PageAction } from '../page-actions';
import { doneOn, onRunning, runningChanges, runningOn, startOn } from '../page-running';
import { isolated, shown as shownName } from '../pages';
import { copiesRefused, versionShown } from '../publish-elsewhere';
import {
  detachMessage,
  LinkedPage,
  NeedsConnection,
  publishDraft,
  publishMessage,
} from '../publishing';
import { filled } from '../words';
import { copiesQuery } from './CopiesSheet';
import type { PageComments } from './PageComments';
import type { PageState, PagesParams, PagesTools } from './PagesTab';
import type { SheetName } from './PageSheets';
import { linksKey } from './PublicLinkSheet';
import type { Ask } from './WaitingChanges';
import { usePageManage } from './page-manage';
import { useManage } from './ManageSheet';
import { waitingFor } from '../manage';
import type { PluginCommand, PluginPanel } from '../plugins';
import { useShareRoot } from './ShareScreen';
import { useAssistantAction } from './AssistantScreen';
import { otherViews } from '../state-pills';
import { useFavourites } from './favourites';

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
  /**
   * What the phone trusted as `title` was checked (`TrustStore.narrowed`):
   * a screen it is carried to shows it only while the phone still does (#1479).
   */
  titleAt: number;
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
  /** The commands its plugins registered, as the reader runs them (#1270), and how to run one. */
  pluginCommands?: {
    list: readonly PluginCommand[];
    run: (pluginId: string, commandId: string) => Promise<void>;
    /**
     * The page shown is ahead of the server: a draft waiting on this phone
     * shown, ticks shown over the publication, or ticks not saved yet.
     * Commands wait, as they would read the page without them.
     */
    ahead: boolean;
  };
  /** The panels its plugins registered, as the reader shows them (#1270), and how to open one. */
  pluginPanels?: {
    list: readonly PluginPanel[];
    open: (pluginId: string, id: string) => void;
  };
};

/**
 * Every action the page offers now, for its bar and "…" menu (`PageBar`).
 * An issue that brings one adds its hook here: History, Comments and
 * Share on the bar (#1258, #1259, #1260), Rename, Move and Delete in the
 * menu (#1240–#1242); Publish and the Published / Draft switch in the
 * menu too, where the page screen's look puts them (#1502). Each gives its
 * action, or null where it isn't offered, as the web leaves its button out.
 */
export function usePageActions(shown: PageShown): (PageAction | null)[] {
  return [
    useHistory(shown),
    useComment(shown),
    useShare(shown),
    useEdit(shown),
    useDetach(shown),
    usePublish(shown),
    ...useSwitch(shown),
    useDiscard(shown),
    usePublishElsewhere(shown),
    useCopies(shown),
    useShareLink(shown),
    useUnpublish(shown),
    ...usePageManage(shown),
    useExport(shown),
    useStar(shown),
    useAssistantAction(shown),
    ...pluginPanels(shown),
    ...pluginCommands(shown),
    useInBrowser(shown),
  ];
}

/**
 * The page's plugins' panels, in the menu before their commands, as the
 * web's page menu lists them (#1270): each opens over the page as read.
 * Library plugins need the server, and wait for what shows to be saved,
 * as their commands do.
 */
function pluginPanels({
  tools,
  pluginPanels: panels,
  pluginCommands: commands,
  live,
  opened,
}: PageShown): PageAction[] {
  if (!panels || !tools.plugins || !opened) return [];
  const { words } = tools;
  return panels.list.map(({ pluginId, id, title }) => ({
    // Apart from its commands': a panel and a command may share an ID.
    id: `plugin-panel:${pluginId}:${id}`,
    label: shownName(title),
    icon: 'panel-right',
    place: 'menu',
    order: ORDER.pluginPanels,
    // What shows is ahead of the server: its view would read the page without it.
    waits: !live()
      ? words.pagePublish.needsConnection
      : commands?.ahead
        ? words.pluginMenu.savesFirst
        : null,
    run: () => panels.open(pluginId, id),
  }));
}

/**
 * The page's plugins' commands, in the menu, as the web's page menu lists
 * them (#1270): each runs on the page as read, and a failure is said, with
 * the plugin's name and the command's. Library plugins need the server.
 */
function pluginCommands({
  tools,
  pluginCommands: commands,
  live,
  opened,
}: PageShown): PageAction[] {
  if (!commands || !tools.plugins || !opened) return [];
  const { words } = tools;
  return commands.list.map(({ pluginId, id, title, name }) => ({
    // `:` is in no plugin's ID, as the web keys them: two plugins' commands never share one.
    id: `plugin:${pluginId}:${id}`,
    label: shownName(title),
    icon: 'puzzle',
    place: 'menu',
    order: ORDER.plugins,
    // What shows is ahead of the server: a command would read the page without it.
    waits: !live()
      ? words.pagePublish.needsConnection
      : commands.ahead
        ? words.pluginMenu.savesFirst
        : null,
    run: () =>
      void commands.run(pluginId, id).catch((error: unknown) => {
        Alert.alert(
          filled(words.pluginMenu.commandFailed, {
            name: isolated(shownName(name)),
            title: isolated(shownName(title)),
            // The page drawn again before it said: said as the web's "It failed".
            message: (error instanceof Error && error.message) || words.pluginMenu.itFailed,
          }),
        );
      }),
  }));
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
    icon: 'rotate-ccw-clock',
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
    icon: 'undo-2',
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
    icon: 'share',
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
        void queries.invalidateQueries({ queryKey: linksKey(page.spaceId) });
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
 * Whether someone who can publish the page sees it as having a public link,
 * as the server lists the space's links now: null while that isn't known.
 * Loaded only online, for someone who can publish it.
 */
function useLinked({ tools, page, opened, live }: PageShown): boolean | null {
  const publisher = !!opened && opened.viewer.role !== 'reader' && opened.viewer.canPublish;
  const { data } = useQuery({
    queryKey: linksKey(page.spaceId),
    queryFn: () => tools.library.links.list(tools.ctx, page.spaceId),
    enabled: publisher && live(),
    retry: false,
  });
  return data ? data.some((link) => link.pageId === page.pageId) : null;
}

/**
 * Publish, at the top of the "…" menu (#1502; the web's toolbar has it
 * beside Edit): in the draft, for someone who can publish the page
 * (`pageView`'s `publish`).
 * Offline, or after a change of the page waiting on this phone, it waits
 * here and goes once that is sent (#331); online it publishes at once,
 * and the page turns to the publication, as the web's does. Online, a
 * page with a public link asks first, in its own sheet, as publishing
 * updates its public page too (`PublishLinkedSheet`, ADR 0005); one whose
 * link is found only as Publish goes publishes nothing, and says so.
 */
function usePublish(shown: PageShown): PageAction | null {
  const { tools, navigation, page, opened, live, title, onScreen, openSheet } = shown;
  const queries = useQueryClient();
  const { busy, disabled, run, words } = useRunning(shown, 'publish', (error) =>
    publishMessage(tools.words, error),
  );
  const linked = useLinked(shown);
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
    icon: 'check',
    place: 'menu',
    order: ORDER.publish,
    busy,
    disabled,
    // A page with a public link publishes online only, after what waits
    // here is sent, as the web's (`publish-linked`): it waits rather than
    // going into the queue, which would stop it for the link.
    // A page whose links aren't known yet, online, counts as linked here, as
    // the web's does: it may have one, and the queue would stop it for that.
    waits: !(linked === true || (linked === null && live()))
      ? null
      : !live()
        ? words.pagePublish.needsConnection
        : opened.waiting
          ? words.pagePublish.sendsFirst
          : null,
    run: () => {
      // Asked at once, before anything is awaited, so the sheet is about this page.
      if (linked === true) {
        openSheet('publishLinked');
        return;
      }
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
        } catch (error) {
          // Its link known now, Publish asks next time.
          if (error instanceof LinkedPage) {
            await queries.invalidateQueries({ queryKey: linksKey(page.spaceId) });
          }
          throw error;
        } finally {
          stopListening();
        }
        // Turned to the publication only if the screen still shows this page.
        if (done === 'published' && !left && onScreen() === page.pageId && navigation.isFocused())
          navigation.setParams({ view: 'published' });
      });
    },
  };
}

/**
 * Publish to another space…, in the menu, for someone who can edit and
 * publish the page, as the web's menu has it (section 13): the version on
 * screen, in a sheet that chooses where and shows what goes
 * (`PublishElsewhereSheet`). It needs the server, and waits for a change of
 * the page on this phone to be sent, as the web's does.
 */
function usePublishElsewhere({ tools, opened, live, openSheet }: PageShown): PageAction | null {
  if (!opened || opened.viewer.role === 'reader' || !opened.viewer.canPublish) return null;
  if (!versionShown(opened)) return null;
  const { words } = tools;
  return {
    id: 'publish-elsewhere',
    label: words.pageCopies.publishElsewhere,
    icon: 'forward',
    place: 'menu',
    order: ORDER.publishElsewhere,
    waits: !live()
      ? words.pagePublish.needsConnection
      : opened.waiting
        ? words.pagePublish.sendsFirst
        : null,
    run: () => openSheet('publishElsewhere'),
  };
}

/**
 * Published in other spaces, in the menu, for someone who can edit and
 * publish the page, once it has copies there or their list didn't load, as
 * the web's pill beside the title: the copies, each with End
 * (`CopiesSheet`). The server tells nobody else where the page went.
 */
function useCopies({ tools, page, opened, live, openSheet }: PageShown): PageAction | null {
  const publisher = !!opened && opened.viewer.role !== 'reader' && opened.viewer.canPublish;
  const listed = useQuery({
    ...copiesQuery(tools.ctx, tools.library, page),
    enabled: publisher && live(),
  });
  if (!publisher) return null;
  const { words } = tools;
  const failed = listed.isError && !copiesRefused(listed.error);
  const count = listed.data?.length ?? 0;
  if (!failed && count === 0) return null;
  return {
    id: 'copies',
    label: failed
      ? words.pageCopies.copiesFailed
      : filled(words.pageCopies.copiesMenu, { n: String(count) }),
    icon: 'files',
    place: 'menu',
    order: ORDER.copies,
    waits: live() ? null : words.pagePublish.needsConnection,
    run: () => openSheet('copies'),
  };
}

/**
 * Share public link…, in the menu, for someone who can publish the page,
 * once it is published, as the web's menu has it (ADR 0005): the link
 * turned on or off, and handed to the system's share sheet
 * (`PublicLinkSheet`). It needs the server.
 */
function useShareLink({ tools, opened, live, openSheet }: PageShown): PageAction | null {
  if (
    !opened ||
    opened.viewer.role === 'reader' ||
    !opened.viewer.canPublish ||
    !opened.heads.publishedHead
  )
    return null;
  const { words } = tools;
  return {
    id: 'share-link',
    label: words.pageLinks.shareLink,
    icon: 'globe',
    place: 'menu',
    order: ORDER.shareLink,
    waits: live() ? null : words.pagePublish.needsConnection,
    run: () => openSheet('publicLink'),
  };
}

/**
 * Unpublish…, in the menu, for someone who can publish the page, once it
 * is published: a sheet that asks first, with what the web's dialog says
 * and where else the page is published (`UnpublishSheet`), then
 * unpublishes the publication seen as it opened. It needs the server.
 */
function useUnpublish({ tools, page, opened, live, openSheet }: PageShown): PageAction | null {
  useSyncExternalStore(onRunning, runningChanges);
  const publishedHead = opened?.heads.publishedHead ?? null;
  if (!opened || opened.viewer.role === 'reader' || !opened.viewer.canPublish || !publishedHead)
    return null;
  const said = tools.words.pagePublish;
  const now = runningOn(tools.ctx, page.pageId);
  return {
    id: 'unpublish',
    label: said.unpublish,
    icon: 'eye-off',
    place: 'menu',
    order: ORDER.unpublish,
    busy: now === 'unpublish',
    disabled: now !== null && now !== 'unpublish',
    // A Publish of this phone's still to go would publish the page again
    // after it: once confirmed, the queue, read strictly, says so.
    waits: live() ? null : said.needsConnection,
    run: () => openSheet('unpublish'),
  };
}

/**
 * Detach to edit…, on the bar where Edit is, drawn as Edit is, for a copy of another page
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
    icon: 'unlink',
    place: 'bar',
    order: ORDER.detach,
    primary: true,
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
    icon: 'message-square',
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

/**
 * Edit: the draft in the web's editors (`EditScreen`), for someone who can
 * edit it. The bar's main action, drawn filled with its label (#1502).
 */
function useEdit({ tools, navigation, page, opened }: PageShown): PageAction | null {
  if (!opened?.editable) return null;
  return {
    id: 'edit',
    label: tools.words.edit.edit,
    icon: 'pencil',
    place: 'bar',
    order: ORDER.edit,
    primary: true,
    // The draft, as the web's Edit opens its draft view: back from the
    // editor, the page shows what was typed, with Publish beside Edit.
    run: () => {
      navigation.setParams({ view: 'draft' });
      navigation.push('Edit', page);
    },
  };
}

/**
 * The Published / Draft switch, in the menu after Publish (#1502), where
 * the web's other pill switches: Show draft from a publication whose draft
 * has changes, Show published version from the draft. The page turns to it
 * as the pill turned it, whether its version shows or not.
 */
function useSwitch({ tools, navigation, opened }: PageShown): PageAction[] {
  if (!opened) return [];
  const said = tools.words.pageScreen;
  return otherViews(tools.words, opened).map((view) => ({
    id: view === 'draft' ? 'view-draft' : 'view-published',
    label: view === 'draft' ? said.showDraft : said.showPublished,
    icon: view === 'draft' ? 'file-text' : 'circle-check',
    place: 'menu',
    order: ORDER.view,
    run: () => navigation.setParams({ view }),
  }));
}

/**
 * Export…, in the menu, for anyone the page opened for (#1273): the page
 * alone as a zip of Markdown with its attachments, as the web's tree
 * exports a folder, on its own screen (`ExportScreen`). It needs the
 * server.
 */
function useExport({
  tools,
  navigation,
  page,
  opened,
  title,
  titleAt,
  live,
}: PageShown): PageAction | null {
  // What waits on this phone, as the page's other menu actions read it.
  const { entries } = useManage(tools, page.spaceId);
  if (!opened) return null;
  // Made on this phone and not sent: the server has nothing to export yet.
  const made = waitingFor(entries, page.pageId) === 'made';
  return {
    id: 'export',
    label: tools.words.transfer.exportAction,
    icon: 'download',
    place: 'menu',
    order: ORDER.export,
    // A change waiting on this phone isn't in it: the Export screen says so.
    waits: !live()
      ? tools.words.pagePublish.needsConnection
      : made
        ? tools.words.pagePublish.sendsFirst
        : null,
    run: () =>
      navigation.push('Export', {
        spaceId: page.spaceId,
        pageId: page.pageId,
        name: title || tools.words.pages.untitled,
        trustAt: titleAt,
      }),
  };
}

/** Add to favourites, or Remove from favourites (#1733), in the menu, for anyone, offline too. */
function useStar({ tools, page, opened }: PageShown): PageAction | null {
  const { starOf } = useFavourites(tools);
  if (!opened) return null;
  const { key, label, onPress } = starOf({ kind: 'page', id: page.pageId, spaceId: page.spaceId });
  return {
    id: key,
    label,
    icon: key === 'star' ? 'star' : 'star-off',
    place: 'menu',
    order: ORDER.star,
    run: onPress,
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
    icon: 'external-link',
    place: 'menu',
    order: ORDER.inBrowser,
    run: inBrowser,
  };
}
