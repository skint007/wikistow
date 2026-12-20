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

/** A refusal a Page screen's own version query met: of which query (`key`), and when. */
export type HeldRefusal = { key: string; at: number } | null;

/**
 * The refusal a Page screen holds to, from what its own version query
 * says now (#1298, #1417): one met (`refused`) is held, from when it came
 * (`errorAt`), through a retry that clears the error or replaces it with
 * one that merely failed (a 429), until that query loads the page again
 * (`dataAt` after it) or the screen turns to another query (`key`). Kept
 * by each screen, never in the page's shared basis, so a refusal another
 * screen of the page met stops nothing here.
 */
export function heldRefusal(
  held: HeldRefusal,
  now: { key: string; refused: boolean; errorAt: number; dataAt: number },
): HeldRefusal {
  if (now.refused) return { key: now.key, at: now.errorAt };
  if (held === null || held.key !== now.key || now.dataAt > held.at) return null;
  return held;
}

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
