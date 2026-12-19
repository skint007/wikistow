// One published version of a page, as History's **View** opens it (#1336),
// the web's `?rev=`: on a screen of its own, never the page's own state, so
// the page's address can't name one version while showing another. It
// opens online only, once the server's History lists it for this person,
// and shows exactly that version, read-only, or why it can't: never
// another version in its place. Pure, so Node's tests run it;
// `VersionScreen` draws it.
import { ApiError } from '@wikistow/client/api';
import { isUnpublishedCopy, type PageHeads, type Viewer } from '@wikistow/client/page-view';
import type { RevisionId, SpaceId } from '@wikistow/contracts';
import type { Version } from './history';

/** Where a version stands in History as the server lists it for this person. */
export type Listed = {
  /** Its number, as History says it ("Version 3"). */
  seq: number;
  /** The newest version listed. */
  newest: boolean;
};

/** `revisionId` in `history`, as the server listed it for this person, or null where it isn't. */
export function listedVersion(
  history: readonly Pick<Version, 'revisionId' | 'publishedSeq'>[],
  revisionId: string,
): Listed | null {
  const index = history.findIndex((version) => version.revisionId === revisionId);
  const found = history[index];
  return found ? { seq: found.publishedSeq, newest: index === 0 } : null;
}

/** What the page is to this person, as its info says. */
export type VersionInfo = Viewer & { heads: PageHeads };

/** What the screen offers beside the version. */
export type VersionActions = {
  /**
   * **Restore as draft**, as History offers it (`canRestore`, not the
   * newest): an editor of a page with a draft.
   */
  restore: boolean;
  /**
   * **Latest version**, back to the page on what readers see: a page with
   * a publication, or a copy unpublished here, which shows its last.
   */
  latest: boolean;
};

export function versionActions(info: VersionInfo, listed: Listed): VersionActions {
  const editor = info.role !== 'reader';
  return {
    restore: editor && info.heads.draftHead !== null && !listed.newest,
    latest: info.heads.publishedHead !== null || isUnpublishedCopy(info, info.heads),
  };
}

/** The version opened, with what the page was to this person as it opened. */
export type VersionOpened<Body> = {
  /** When the page's info was asked for (`tick`): hidden by what was taken away after (`versionGone`). */
  asked: number;
  /**
   * It opened for a reader. The server's every answer to a reader is noted
   * as access held (`withdraw`), its own among them, so only a refusal
   * hides a reader's version; an editor's goes with a move to reader too.
   */
  reader: boolean;
  seq: number;
  actions: VersionActions;
  /** The version as drawn; null for one a newer app saved, which this one can't show. */
  body: Body | null;
};

/** What the page's info came to (`pageInfo`): only the server's counts here. */
export type InfoFound =
  | {
      kind: 'info';
      info: VersionInfo & { spaceId: SpaceId };
      /** The server gave it, rather than what's kept standing in. */
      served: boolean;
      asked: number;
    }
  | { kind: 'moved' };

export type VersionSteps<Body> = {
  /** Online, and the session confirmed. */
  live: () => boolean;
  /** The page's info, which follows what the server says of access at once (`pageInfo`). */
  info: () => Promise<InfoFound>;
  /** The page's History, as the server lists it for this person (`loadHistory`). */
  history: () => Promise<readonly Pick<Version, 'revisionId' | 'publishedSeq'>[]>;
  /** The version read for the screen, or null where a newer app saved it. */
  body: () => Promise<Body | null>;
  /** What the reader shows as "can't be reached" (`NotKept`). */
  offline: () => Error;
};

/**
 * Open `revisionId` of the page in `spaceId`: online only, once the
 * server's History lists it for this person, else it fails; never another
 * version. `before`, the same version as this screen shows it now, with
 * nothing taken away since (`versionGone`), keeps its body (a version
 * never changes) while access is asked again, and stays as it is offline,
 * where nothing can be asked.
 */
export async function openVersion<Body>(
  { spaceId, revisionId }: { spaceId: SpaceId; revisionId: RevisionId },
  steps: VersionSteps<Body>,
  before?: VersionOpened<Body>,
): Promise<VersionOpened<Body>> {
  if (!steps.live()) {
    if (before) return before;
    throw steps.offline();
  }
  const found = await steps.info();
  // What's kept stood in for the server, as the connection went meanwhile.
  if (found.kind === 'info' && !found.served) throw steps.offline();
  // Moved to another space, where this screen's address no longer names it.
  if (found.kind !== 'info' || found.info.spaceId !== spaceId) {
    throw new ApiError(404, 'not-found', 'The page is no longer where this version was');
  }
  const listed = listedVersion(await steps.history(), revisionId);
  if (!listed) throw new ApiError(404, 'not-found', 'History doesn’t list that version');
  const body = before ? before.body : await steps.body();
  return {
    asked: found.asked,
    reader: found.info.role === 'reader',
    seq: listed.seq,
    actions: versionActions(found.info, listed),
    body,
  };
}

/**
 * Whether what the server took away (`taken`) since the version `opened`
 * was asked for hides it: a refusal; or, for one opened by an editor, a
 * move to reader, which can shorten the History a reader is given. It is
 * asked again before it shows.
 */
export const versionGone = (
  taken: { at: number; refused: boolean } | undefined,
  opened: Pick<VersionOpened<unknown>, 'asked' | 'reader'> | undefined,
): boolean =>
  taken !== undefined &&
  opened !== undefined &&
  taken.at > opened.asked &&
  (taken.refused || !opened.reader);
