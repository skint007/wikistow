import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useQueryClient } from '@tanstack/react-query';
import type { PageId, SpaceId } from '@wikistow/contracts';
import { useRef, useState } from 'react';
import { Alert } from 'react-native';
import { ORDER, type PageAction } from '../page-actions';
import { isolated, shown as shownName } from '../pages';
import { publishDraft, publishMessage, unpublishMessage } from '../publishing';
import { filled } from '../words';
import type { PageState, PagesParams, PagesTools } from './PagesTab';
import type { Ask } from './WaitingChanges';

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
};

/**
 * Every action the page offers now, for its bar and "…" menu (`PageBar`).
 * An issue that brings one adds its hook here: History, Comments and
 * Share on the bar (#1258, #1259, #1260), Rename, Move and Delete in the
 * menu (#1240–#1242). Each gives its action, or null where it isn't
 * offered, as the web leaves its button out.
 */
export function usePageActions(shown: PageShown): (PageAction | null)[] {
  return [useEdit(shown), usePublish(shown), useUnpublish(shown), useInBrowser(shown)];
}

/**
 * One run at a time of an action that goes to the server, shown working
 * meanwhile; what it changed loads again once it is done, failed or not,
 * and a failure is said, in `message`'s words.
 */
function useRunning({ tools, page }: PageShown, message: (error: unknown) => string) {
  const queries = useQueryClient();
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const run = (label: string, work: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    void work()
      .catch((error: unknown) => Alert.alert(label, message(error)))
      .finally(() => {
        running.current = false;
        setBusy(false);
        void queries.invalidateQueries({ queryKey: ['page', page.spaceId] });
        void queries.invalidateQueries({ queryKey: ['tree', page.spaceId] });
      });
  };
  return { busy, run, words: tools.words };
}

/**
 * Publish, on the bar beside Edit, where the web's toolbar has it: in the
 * draft, for someone who can publish the page (`pageView`'s `publish`).
 * Offline, or after a change of the page waiting on this phone, it waits
 * here and goes once that is sent (#331); online it publishes at once,
 * and the page turns to the publication, as the web's does.
 */
function usePublish(shown: PageShown): PageAction | null {
  const { tools, navigation, page, opened, live, title } = shown;
  const { busy, run, words } = useRunning(shown, (error) => publishMessage(tools.words, error));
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
    run: () =>
      run(label, async () => {
        const done = await publishDraft({
          live,
          waiting: async () =>
            ((await ctx.keptContent?.queue.waiting(page.pageId)) ?? []).length > 0,
          linked: async () =>
            (await library.publicLinks(ctx, page.spaceId)).some(
              (link) => link.pageId === page.pageId,
            ),
          publish: async () => {
            await library.publishPage(ctx, page);
          },
          queue: () => library.pageWriter(ctx, live).publish({ page, title, draftHead }),
        });
        if (done === 'published') navigation.setParams({ view: 'published' });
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
  const { tools, page, opened, live, ask, title } = shown;
  const { busy, run, words } = useRunning(shown, (error) => unpublishMessage(tools.words, error));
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
    waits: live() ? null : said.needsConnection,
    run: () =>
      run(said.unpublish, async () => {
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
        await library.unpublishPage(ctx, page, seen as Parameters<typeof library.unpublishPage>[2]);
      }),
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
