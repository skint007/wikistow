// The page as it opened for this person, apart from the version it shows
// (#1298), as the web keeps `pageQuery` apart from `revisionQuery`: the
// switch, notes and actions come from it, so a version that fails to open
// after Published / Draft leaves the way back. Pure, so Node's tests run
// it; `PagesTab` keeps one per page, from each load of it.
import { pageView, type PageHeads, type View, type Viewer } from '@wikistow/client/page-view';
import type { SpaceId } from '@wikistow/contracts';
import type { PagesLibrary } from './pages';

/** A page's info, as the server gives it (`loadPage`), or offline as what's kept says. */
export type PageInfo = ReturnType<PagesLibrary['keptPageInfo']>;

/**
 * The page as it opened for this person, whatever its version then does:
 * which version, who is looking, its heads and what waits here, for its
 * switch, notes and actions (`pageNotes`, `PageActions`).
 */
export type PageState = {
  spaceId: SpaceId;
  /** Which version it is: the draft, or the publication. */
  audience: 'draft' | 'published';
  /** Whether this person may edit it, as the server said just now, or offline as what's kept says. */
  editable: boolean;
  /** A change of this person's waits on this phone, shown or not, as the publication says. */
  waiting: boolean;
  /** The page's info as it opened (`loadPage`, or offline what's kept). */
  info: PageInfo;
  /** Whether the server gave the info, rather than what's kept standing in. */
  served: boolean;
  /**
   * Who is looking, and the heads, as the page opened for them: a page
   * held to what the server last gave this person to read, as a reader's.
   */
  viewer: Viewer;
  heads: PageHeads;
  /** For an unpublished copy (`isUnpublishedCopy`), the newest version in its history. */
  lastPublished: string | null;
  /**
   * A copy of another page, with no draft, that this person can detach to
   * edit it (`pageView`'s `detach`, section 13).
   */
  detach: boolean;
};

/**
 * What a load of the page found before its version: everything of
 * `PageState` but which version, which the view asked for decides.
 */
export type PageBasis = Omit<PageState, 'audience' | 'detach'> & {
  /** When its info was asked for (`tick`): hidden by what the server took away after. */
  asked: number;
  /**
   * The server refused the version this load opened (gone, or closed to
   * this person): the page's state stands no longer, until a newer load
   * finds it again.
   */
  refused?: true;
  /** The Page screen (its route key) whose load met that refusal. */
  refusedBy?: string;
};

/** The page's state on `view`, and the version that shows, as the web opens it (`pageView`); null for none. */
export function stateOn(
  basis: PageBasis,
  view: View | undefined,
): { state: PageState; revision: string } | null {
  const model = pageView({
    viewer: basis.viewer,
    heads: basis.heads,
    requested: { view },
    lastPublished: basis.lastPublished,
    say: () => '',
  });
  if (!model.found) return null;
  const { asked: _asked, refused: _refused, ...rest } = basis;
  return {
    state: { ...rest, audience: model.view, detach: model.actions.detach },
    revision: model.revision,
  };
}

/**
 * Whether a refusal the page's loads found (`basis.refused`) stops what is
 * asked and opened on the Page screen `screen` (its route key), which
 * opened the page at `since`: only one that screen's own load met. The
 * basis is shared by every screen of the page, so another visit's refusal
 * (a draft refused on a second screen of the page, say) leaves this
 * screen's questions and sheets as they were (#1417). Its own stays
 * through a retry that merely fails, until a newer load finds the page.
 */
export const basisRefused = (
  basis: Pick<PageBasis, 'asked' | 'refused' | 'refusedBy'> | undefined,
  since: number,
  screen: string,
): boolean => basis?.refused === true && basis.refusedBy === screen && basis.asked > since;

/** The newer of two loads' findings, by when each was asked: a load overtaken never undoes a newer one's. */
export const newerBasis = (before: PageBasis | undefined, next: PageBasis): PageBasis =>
  before && before.asked > next.asked ? before : next;

/**
 * Whether what the server took away (`taken`) hides a page `state` asked
 * for at `asked`: a refusal hides the page; a move to reader its draft,
 * and an editor's view of the publication too, with the switch, notes and
 * actions only an editor has, until what the server allows a reader opens.
 * A page shown with no state (nothing published) goes only with a refusal.
 */
export function stateGone(
  taken: { at: number; refused: boolean } | undefined,
  state: Pick<PageState, 'audience' | 'viewer'> | null,
  asked: number | undefined,
): boolean {
  return (
    asked !== undefined &&
    taken !== undefined &&
    taken.at > asked &&
    (taken.refused ||
      (state?.audience ?? 'published') === 'draft' ||
      (state?.viewer.role ?? 'reader') !== 'reader')
  );
}
