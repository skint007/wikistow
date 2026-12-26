// Public links (ADR 0005) as the web's page does them (`public-link.tsx`):
// turning a page's link on and off, uploading its public page, and Publish
// on a page with a link, which updates the public page too. A readable copy
// goes up only from a button in one of the phone's sheets, never in the
// background. A copy's Mermaid diagrams go up as PNG images, as the web's
// do (ADR 0010), drawn by the phone's diagram frame (`Diagrams.png`, #1344).
// No screen here, so Node's tests run it; the sheets are `PublicLinkSheet`
// and `PublishLinkedSheet`.
import { ApiError } from '@wikistow/client/api';
import type { ClientContext, publicLinkOperations, RevisionId } from '@wikistow/client';
import type { PageId, SpaceId } from '@wikistow/contracts';
import { heldText } from './publishing';
import { filled, type Words } from './words';

type Ops = typeof publicLinkOperations;
type PageRef = { spaceId: SpaceId; pageId: PageId };

/** A version opened to upload: the one published, and its decrypted payload. */
export type Published = Awaited<ReturnType<Ops['openPublished']>>;

/** The client library's public-link calls (`publicLinkOperations`), given by `device.ts`. */
export type LinkLibrary = {
  list: Ops['list'];
  turnOn: Ops['turnOn'];
  turnOff: Ops['turnOff'];
  shareCopy: Ops['shareCopy'];
  openPublished: Ops['openPublished'];
  fromOtherPages: Ops['fromOtherPages'];
  /** Where the server says it is reached, for the link's address (`systemRoutes.installation`). */
  origin: (ctx: ClientContext) => Promise<string | null>;
  /** The client's `CryptoError`, to say a newer app's version as the web does. */
  CryptoError: new (...args: never[]) => Error & { code: string };
};

/** What a public copy shows of other pages, as the web's note says it, or null for nothing. */
export type FromOthers = 'valuesAndLists' | 'values' | 'lists';

/** What a copy of `markdown` shows of other pages (`fromOtherPages`): null while unknown, or for nothing. */
export function fromOthers(
  library: Pick<LinkLibrary, 'fromOtherPages'>,
  markdown: string | null | undefined,
): FromOthers | null {
  if (markdown == null) return null;
  const shows = library.fromOtherPages(markdown);
  if (shows.values && shows.lists) return 'valuesAndLists';
  return shows.values ? 'values' : shows.lists ? 'lists' : null;
}

/** Whether a copy of `markdown` shows something of other pages a note for `noted` doesn't say. */
export function unnoted(
  library: Pick<LinkLibrary, 'fromOtherPages'>,
  markdown: string,
  noted: string | null | undefined,
): boolean {
  const shows = library.fromOtherPages(markdown);
  const said = noted == null ? null : library.fromOtherPages(noted);
  return (shows.values && !said?.values) || (shows.lists && !said?.lists);
}

const FROM_OTHERS = {
  valuesAndLists: 'fromOthersValuesAndLists',
  values: 'fromOthersValues',
  lists: 'fromOthersLists',
} as const;

/** The note's words for what a copy shows of others, or null for nothing. */
export const fromOthersText = (words: Words, shows: FromOthers | null): string | null =>
  shows && words.pageLinks[FROM_OTHERS[shows]];

/** The public page's address: `<origin>/p/<id>`, by the server's own origin. */
export const linkAddress = (origin: string, id: string): string =>
  `${origin.replace(/\/+$/, '')}/p/${encodeURIComponent(id)}`;

/**
 * Said, rather than uploading, when a version shows values from other pages
 * the sheet hadn't noted: the sheet shows the note for it, then the person
 * tries again.
 */
export class Unnoted extends Error {
  readonly seen: { revisionId: RevisionId; markdown: string };
  constructor(seen: { revisionId: RevisionId; markdown: string }) {
    super('The version shows other pages the note didn’t say');
    this.seen = seen;
  }
}

/** Which step runs, said as it goes. */
export type Step = 'turningOn' | 'uploading' | 'turningOff' | 'publishing' | 'updating';

/**
 * A copy's Mermaid diagram `source` as a PNG and the width it shows at, or
 * null where it doesn't draw, which leaves its source in the copy
 * (`shareCopy`'s `drawDiagram`).
 */
export type DrawDiagram = (source: string) => Promise<{ png: Uint8Array; width: number } | null>;

/**
 * Turn the link on (`turnOn`) or only update it, and upload the published
 * version, as the web's dialog does: opened first, so a version this app
 * can't read turns no link on; refused (`Unnoted`) when it shows other
 * pages the note was not worked out from (`noted`).
 */
export async function uploadPublic(
  library: LinkLibrary,
  ctx: ClientContext,
  page: PageRef,
  {
    turnOn,
    noted,
    step,
    drawDiagram,
  }: {
    turnOn: boolean;
    /** Whether the note on screen was worked out from this version. */
    noted: (revisionId: RevisionId) => boolean;
    step: (step: Step | null) => void;
    drawDiagram?: DrawDiagram;
  },
): Promise<void> {
  try {
    const published = await library.openPublished(ctx, page);
    const { markdown } = published.payload;
    if (fromOthers(library, markdown) !== null && !noted(published.revisionId)) {
      throw new Unnoted({ revisionId: published.revisionId, markdown });
    }
    if (turnOn) {
      step('turningOn');
      await library.turnOn(ctx, page.pageId);
    }
    step('uploading');
    await library.shareCopy(ctx, page, { published, ...(drawDiagram && { drawDiagram }) });
  } finally {
    step(null);
  }
}

/**
 * The public page wasn't updated after a publish (`publishLinked`): `why`,
 * in the person's words, and whether the version kept can no longer be sent
 * (`stale`), as after the page was published again, its link turned off,
 * or the person can no longer publish it.
 */
export class NotUpdated extends Error {
  readonly why: string;
  readonly stale: boolean;
  constructor(why: string, stale: boolean, options?: ErrorOptions) {
    super('The public page wasn’t updated', options);
    this.why = why;
    this.stale = stale;
  }
}

/** Published, but the version shows other pages the note didn't say: its copy waits for the note. */
export class PublishedUnnoted extends Error {
  constructor() {
    super('Published; the note didn’t say what it shows of other pages');
  }
}

/**
 * Publish on a page with a public link, as the web's confirmation does
 * (`PublishSteps`): publishes, unless `published` holds the version it
 * published before, whose upload is tried again; refused with
 * `PublishedUnnoted` when the version just published shows other pages
 * the note (from `noted`, the draft as the sheet opened) didn't say; then
 * uploads it. If the upload fails, the page stays published, and
 * `NotUpdated` says why, and whether trying again can help.
 */
export async function publishLinked(
  library: LinkLibrary,
  ctx: ClientContext,
  page: PageRef,
  words: Words,
  {
    published,
    publish,
    noted,
    step,
    drawDiagram,
  }: {
    published: Published | null;
    /** Publish the draft, answering the version published. */
    publish: () => Promise<Published>;
    noted: string | null | undefined;
    step: (step: Step | null) => void;
    drawDiagram?: DrawDiagram;
  },
): Promise<void> {
  let version = published;
  if (!version) {
    step('publishing');
    try {
      version = await publish();
    } finally {
      step(null);
    }
    if (unnoted(library, version.payload.markdown, noted)) throw new PublishedUnnoted();
  }
  step('updating');
  try {
    await library.shareCopy(ctx, page, {
      published: version,
      ...(drawDiagram && { drawDiagram }),
    });
  } catch (caught) {
    // A newer publication can't be sent from here, which has only this one.
    const code = caught instanceof ApiError ? caught.code : null;
    const stale = code === 'stale-head' || code === 'not-found' || code === 'forbidden';
    const why =
      code === 'stale-head' || code === 'not-found'
        ? words.pageLinks.changedMeanwhile
        : publicLinkMessage(words, library, caught);
    throw new NotUpdated(why, stale, { cause: caught });
  } finally {
    step(null);
  }
}

// The server's refusals the web has words for, by the phone's key for them.
const REFUSED: Record<string, keyof Words['pageLinks']> = {
  'not-found': 'refusedNotFound',
  forbidden: 'refusedForbidden',
  'stale-head': 'refusedStaleHead',
  'payload-too-large': 'refusedTooLarge',
  'storage-full': 'refusedStorageFull',
  'request-timeout': 'refusedTimeout',
  'missing-blob': 'refusedMissingBlob',
};

/** Why a link didn't turn on, off, or update, as the web says it (`publicLinkMessage`). */
export function publicLinkMessage(
  words: Words,
  library: Pick<LinkLibrary, 'CryptoError'>,
  error: unknown,
): string {
  const said = words.pageLinks;
  if (error instanceof Unnoted) return said.unnoted;
  if (error instanceof PublishedUnnoted) return said.publishedUnnoted;
  if (error instanceof NotUpdated) return filled(said.notUpdated, { why: error.why });
  const key = error instanceof ApiError ? REFUSED[error.code] : undefined;
  if (key) return said[key];
  if (error instanceof library.CryptoError && error.code === 'unsupported-format') {
    return said.newer;
  }
  return heldText(words, error) ?? words.pagePublish.generic;
}
