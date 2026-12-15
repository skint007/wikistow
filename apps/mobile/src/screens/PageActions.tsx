import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { PageId, SpaceId } from '@wikistow/contracts';
import { ORDER, type PageAction } from '../page-actions';
import type { PageState, PagesParams, PagesTools } from './PagesTab';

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
  /** Open the page in the web app. */
  inBrowser: () => void;
};

/**
 * Every action the page offers now, for its bar and "…" menu (`PageBar`).
 * An issue that brings one adds its hook here: History, Comments and
 * Share on the bar (#1258, #1259, #1260), Rename, Move and Delete in the
 * menu (#1240–#1242). Each gives its action, or null where it isn't
 * offered, as the web leaves its button out.
 */
export function usePageActions(shown: PageShown): (PageAction | null)[] {
  return [useEdit(shown), useInBrowser(shown)];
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
