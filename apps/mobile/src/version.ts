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
};

/** `revisionId` in `history`, as the server listed it for this person, or null where it isn't. */
export function listedVersion(
  history: readonly Pick<Version, 'revisionId' | 'publishedSeq'>[],
  revisionId: string,
): Listed | null {
  const found = history.find((version) => version.revisionId === revisionId);
  return found ? { seq: found.publishedSeq } : null;
}

/** What the page is to this person, as its info says. */
export type VersionInfo = Viewer & { heads: PageHeads };

/** What the screen offers beside the version. */
export type VersionActions = {
  /**
   * **Latest version**, back to the page on what readers see: a page with
   * a publication, or a copy unpublished here, which shows its last.
   */
  latest: boolean;
};

export function versionActions(info: VersionInfo): VersionActions {
  return { latest: info.heads.publishedHead !== null || isUnpublishedCopy(info, info.heads) };
}

/** The version opened, with what the page was to this person as it opened. */
export type VersionOpened<Body> = {
  /**
   * When History last listed it for this person (`tick`), after the
   * answers that said so: anything the server took away after hides it
   * until it is listed again (`versionGone`).
   */
  checked: number;
  seq: number;
  actions: VersionActions;
  /** The version as drawn; null for one a newer app saved, which this one can't show. */
  body: Body | null;
};

/**
 * What the screen shows: the version, or the server's last word that it
 * isn't this person's to read. A refusal is a result, not a failure, so
 * it stands, as the version would, until a later answer says otherwise:
 * a load that merely fails (offline, a 429, a 5xx) changes neither.
 */
export type VersionShown<Body> =
  | ({ kind: 'version' } & VersionOpened<Body>)
  | { kind: 'refused'; error: unknown };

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
  /** Whether `error` is the server's refusal: gone, or closed to this person (403, 404, 410). */
  refused: (error: unknown) => boolean;
  /** The clock what the server takes away is noted on (`tick`). */
  now: () => number;
};

/**
 * Open `revisionId` of the page in `spaceId`: online only, once the
 * server's History lists it for this person; refused where the server
 * refuses the page or the version, or History doesn't list it; never
 * another version. `before`, what this screen shows now (with nothing
 * taken away since, `versionGone`), stays as it is offline, where nothing
 * can be asked; a version's body is kept (a version never changes) while
 * access is asked again.
 */
export async function openVersion<Body>(
  { spaceId, revisionId }: { spaceId: SpaceId; revisionId: RevisionId },
  steps: VersionSteps<Body>,
  before?: VersionShown<Body>,
): Promise<VersionShown<Body>> {
  if (!steps.live()) {
    if (before) return before;
    throw steps.offline();
  }
  try {
    const found = await steps.info();
    // What's kept stood in for the server, as the connection went meanwhile.
    if (found.kind === 'info' && !found.served) {
      if (before) return before;
      throw steps.offline();
    }
    // Moved to another space, where this screen's address no longer names it.
    if (found.kind !== 'info' || found.info.spaceId !== spaceId) {
      throw new ApiError(404, 'not-found', 'The page is no longer where this version was');
    }
    const listed = listedVersion(await steps.history(), revisionId);
    if (!listed) throw new ApiError(404, 'not-found', 'History doesn’t list that version');
    const body = before?.kind === 'version' ? before.body : await steps.body();
    return {
      kind: 'version',
      // After every answer it went by, the page's own noting of access among them.
      checked: steps.now(),
      seq: listed.seq,
      actions: versionActions(found.info),
      body,
    };
  } catch (error) {
    if (steps.refused(error)) return { kind: 'refused', error };
    throw error;
  }
}

/**
 * Whether what the server took away (`taken`) since History last listed
 * the version `opened` hides it: anything at all, a refusal or a move to
 * reader (which can shorten a reader's History), until it is listed again.
 */
export const versionGone = (
  taken: { at: number } | undefined,
  opened: Pick<VersionOpened<unknown>, 'checked'> | undefined,
): boolean => taken !== undefined && opened !== undefined && taken.at > opened.checked;
