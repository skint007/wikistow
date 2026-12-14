// Saving a clip from the browser as a draft (ADR 0017, decision 5), with
// the page writer's steps, so a clip made offline waits in the queue with
// its images as any new page does: the page with its text first, its
// images' links pointing at their sites (`newPageDraft`), then each image
// main fetched attached to it (`attach`), then the text pointing at them
// (`draft`). A clip that stops partway still leaves its text. Main hears
// the page's ID before it's made, and again once it is (`made`), so a
// clip a reload cut short makes no second page, and a screenshot's page
// it cut short gets its screenshot. What the clip may do to its page once
// it is made, and others may write to it too, is `saveOwn`'s rule (#1059).
import {
  ApiError,
  CryptoError,
  newId,
  newPayload,
  PageId,
  PageTooLarge,
  QueueClosed,
  RevisionId,
  linkSpans,
  LINKS_NAMESPACE,
  noAnswer,
  outcomeUnknown,
  splitFrontmatter,
  queueOperations,
  sameRegion,
  type AttachmentRef,
  type LinkSpans,
  type PagePayload,
  type PageWriter,
  type Region,
  type SpaceId,
} from '@wikistow/client';
import type { ClipImage, ClipMade, ClipOutcome, DesktopClip } from '@wikistow/contracts';
import { i18n } from '../i18n';
import {
  clipFrontmatter,
  clipParts,
  clipTitle,
  fitsPage,
  imageName,
  mayFit,
  planImages,
  screenshotMarkdown,
} from './clip-page';
import { samePlace, type ClipPlace } from './clip-places';

/** HTML and its text as the Markdown pasting them writes (`htmlMarkdown`). */
export type Convert = (
  html: string,
  text: string,
) => Promise<{ markdown: string; faithful: boolean }>;

/** Where the person can make pages now, and the spaces whose trees couldn't be read, as offline. */
export type Places = { places: ClipPlace[]; unread: ReadonlySet<string> };

export type SaveClipDeps = {
  writer: PageWriter;
  places: () => Promise<Places>;
  convert: Convert;
  /** Where the Markdown's links are (`linkSpans`), as the app reads it, in a worker. */
  spans?: (markdown: string) => Promise<LinkSpans>;
  /**
   * Tell main the ID the clip's page is about to be made under, then that
   * it is made, so a reload finishes it rather than making another.
   */
  made?: (page: ClipMade) => Promise<void>;
  /**
   * A page's draft on the server now, its head, what it holds, and the
   * region it opens in now, as a move or a share wraps every version again:
   * so a screenshot added to its page made partly writes over nothing the
   * person changed since, and goes nowhere the page moved to
   * (`finishPartly`), and a page the clip made on this device, sent since,
   * is still its first draft as the clip wrote it (`saveOwn`).
   * Throws as the server answers: `404` for one in the trash. Without it, a
   * resumed page's first draft is taken as it stands, and a sent one isn't
   * saved on.
   */
  current?: (page: { spaceId: SpaceId; pageId: PageId }) => Promise<{
    head: RevisionId;
    payload: PagePayload;
    region: Region;
  }>;
  /**
   * Whether a page is out of its space's tree for a trash waiting on this
   * device, its own or a folder's above it (`hiddenByTrash`).
   */
  trashedHere?: (page: { spaceId: SpaceId; pageId: PageId }) => Promise<boolean>;
  /** Main's fetch of one of the clip's images (`DesktopBridge.clipImage`). */
  image: (url: string) => Promise<ClipImage>;
  /** Today, as `clipped` says it. */
  today: string;
  /**
   * Where the person puts a clip instead, or null if they let it go: one
   * that waited, whose folder can't take it any more, or, `why` says, a
   * screenshot's whose page made partly is gone (#1137), or one whose
   * place the person chose refused it (#1166).
   */
  choose: (clip: DesktopClip, title: string, why?: ChooseWhy) => Promise<ClipPlace | null>;
};

/** Why the person is asked where a clip goes, beyond its folder being unable to take it. */
export type ChooseWhy = 'pageGone' | 'refused';

/** How saving went, and where it went. */
export type Saved = {
  outcome: ClipOutcome;
  place: ClipPlace | null;
  /** A failure that may not be one: the server didn't say whether it saved. */
  unsure?: true;
};

const failed = (code: Exclude<ClipOutcome, { ok: true }>['code'], message: string): Saved => ({
  outcome: { ok: false, code, message },
  place: null,
});

// What the person reads of a clip that failed, in the language shown, here
// and in the extension, which shows the message it is sent.
const TOO_LONG = () => i18n.t('clip.saved.tooLong');

const savedTo = (path: readonly string[]) => path.join(' / ');

const SHOT_FAILED = () => i18n.t('clip.saved.shotFailed');

/** Save `clip` as a new draft. Never throws: a failure is an outcome, said in the app's words. */
export function saveClip(clip: DesktopClip, deps: SaveClipDeps): Promise<Saved> {
  return save(clip, deps, false);
}

/** As `saveClip`; `pageGone`: its screenshot's page made partly is gone, so it goes where the person says. */
async function save(clip: DesktopClip, deps: SaveClipDeps, pageGone: boolean): Promise<Saved> {
  const title = clipTitle(clip);
  const shot = clip.mode === 'screenshot' ? clip.screenshot : null;
  if (clip.mode === 'screenshot' && !shot && (!clip.made || clip.made.making)) {
    return failed('failed', i18n.t('clip.saved.shotUnreadable'));
  }
  // A screenshot's page made before a reload or a lock cut it short, with
  // its note and link but not the screenshot: the screenshot
  // goes in it, if it's still as the clip made it. It isn't put in the
  // trash and made again, which leaves two pages where the person can add
  // pages but not trash them, and none if the new one fails (#681). One
  // in the trash already is made again where the person says: its folder
  // may have been shared since, as by the device that put it in the trash
  // during a lock, and nothing can check that until the page is made, as
  // the places are read from a tree up to 30 seconds old, and a page made
  // offline is sealed where its folder is once sent (#1137).
  if (clip.made?.partial) {
    const finished = await finishPartly(clip, clip.made, shot, deps);
    // A save of it before may have landed, unanswered: whatever stops this
    // one can't say it didn't, so nothing short of the page shown done
    // does, and nothing is made again, even for a page gone, which may
    // hold it, as one waiting here for the trash.
    if (clip.made.unsure && (finished === 'gone' || !finished.outcome.ok)) return UNSURE();
    return finished === 'gone' ? save({ ...clip, made: null }, deps, true) : finished;
  }
  // Made before a reload cut it short: its text is saved, so it's done.
  if (clip.made && !clip.made.making) {
    const { spaceId, pageId, path } = clip.made;
    return {
      outcome: {
        ok: true,
        spaceId,
        pageId,
        title,
        path,
        images: { saved: clip.mode === 'screenshot' ? 1 : 0, skipped: 0 },
        faithful: true,
      },
      place: null,
    };
  }
  // Its text first, so nothing is awaited between the person's choice of a
  // place and main hearing it, which a reload would otherwise miss (#1137).
  const text = await pageText(clip, shot, deps);
  if ('outcome' in text) return text;
  const { plan, first, faithful } = text;

  // About to be made before a reload cut it short, under the IDs kept: in
  // the place the person chose, if they did, never the folder the clip was
  // sent to, which may have been shared since (#1137).
  let making = clip.made?.making ? clip.made : null;
  // Refused where it was to go, and a reload cut short asking where else:
  // asked again, never made under those IDs (#1166).
  const reasking = making?.refused === true;
  const refusedChosen = reasking && making?.folderId !== undefined;
  if (reasking) making = null;
  const kept =
    making &&
    (making.folderId === undefined
      ? clip.folder
      : { spaceId: making.spaceId, folderId: making.folderId });
  const remembered = making?.folderId !== undefined;
  const asks = clip.waited === true || remembered || pageGone || reasking;
  let place: ClipPlace | null;
  /** Chosen by the person, just now or before a reload. */
  let chosen = remembered;
  try {
    if (pageGone) {
      place = await deps.choose(clip, title, 'pageGone');
      chosen = true;
    } else if (reasking) {
      place = await deps.choose(clip, title, refusedChosen ? 'refused' : undefined);
      chosen = true;
    } else {
      const { places, unread } = await deps.places();
      const folder = kept ?? clip.folder;
      place = places.find((one) => samePlace(one, folder)) ?? null;
      // A space not kept for offline: its folder can't be checked here, so
      // the page waits on this device, and the server checks it once sent.
      if (!place && unread.has(folder.spaceId)) place = { ...folder, path: [] };
      if (!place && asks) {
        place = await deps.choose(clip, title);
        chosen = true;
      }
    }
  } catch {
    return failed('failed', i18n.t('clip.saved.noFolders'));
  }
  if (!place) {
    return asks
      ? failed('no-folder', i18n.t('clip.saved.noChoice'))
      : failed('no-folder', i18n.t('clip.saved.folderGone'));
  }

  // Made where it goes. A place the person was asked for that refuses the
  // page for good (403 or 404), as one gone since the places were read,
  // which may be 30 seconds old, asks again (#1166).
  let made: Awaited<ReturnType<PageWriter['newPageDraft']>>;
  // Made under the IDs kept before a reload.
  let again = false;
  for (;;) {
    const { spaceId, folderId } = place;
    // Its IDs, kept with main before the page is made, so a reload makes it
    // under the same ones: the writer then finds it, if it was made (#486).
    // Somewhere else than they were kept for, as the person chose another
    // place once that one couldn't take it, they're new: under the kept ones
    // a page may be made already, where it was to go (#1137). So are they
    // once a place refused the page: never used, they count as unsent, and
    // nothing is found under them where the person chooses now (#1166).
    const resumed = making && kept && samePlace(place, kept) ? making : null;
    const ids = {
      pageId: resumed?.pageId ?? newId(PageId),
      revisionId: resumed?.revisionId ?? newId(RevisionId),
      sent: resumed !== null,
    };
    // With the place, if the person chose it, which a reload makes it in
    // (#1137): each choice, before the page is made there, nothing awaited
    // between the choice and this.
    if (!resumed) {
      const { pageId, revisionId } = ids;
      const where = chosen ? { folderId } : {};
      const path = savedTo(place.path);
      await deps
        .made?.({ spaceId, pageId, revisionId, path, making: true, ...where })
        .catch(() => {});
    }
    try {
      made = await deps.writer.newPageDraft({
        spaceId,
        parentId: folderId,
        title,
        markdown: first,
        ids,
      });
      again = resumed !== null;
      break;
    } catch (error) {
      // Made before the reload, its text in: done, or, without its
      // screenshot, made only partly.
      const madeBefore = () => {
        const { spaceId: was, pageId, revisionId, path } = resumed!;
        const found = { spaceId: was, pageId, path };
        const partly = { ...found, revisionId, partial: true };
        return saveClip({ ...clip, made: shot ? partly : found }, deps);
      };
      if (resumed && error instanceof ApiError && error.code === 'duplicate') return madeBefore();
      if (error instanceof PageTooLarge) return failed('too-large', TOO_LONG());
      if (!(error instanceof ApiError && (error.status === 403 || error.status === 404))) {
        return failed('failed', i18n.t('clip.saved.failed'));
      }
      // Only the place refusing it, gone or out of reach, as the server
      // says, asks again: not a proxy's page, which says nothing of where
      // it is, and may stand for a page made, nor a refusal of the person.
      // A clip that can't ask, as one sent just now to its folder, says so.
      const placeRefused = error.code === 'not-found' || error.code === 'forbidden';
      if (!placeRefused || !asks) return failed('not-allowed', i18n.t('clip.saved.notAllowed'));
      // Under IDs a request before a reload may have used: the server
      // checks the place before it finds that one made, so the page may be
      // there, moved since out of the place that refuses it. Found, it is
      // the clip's, as a `duplicate` says; in the trash or never made, the
      // person is asked; anything else can't say, so nothing is made again.
      if (resumed) {
        const { spaceId: was, pageId } = resumed;
        const found = await (async () => {
          if (!deps.current) return null;
          try {
            await deps.current({ spaceId: was, pageId });
            return true;
          } catch (check) {
            return check instanceof ApiError && check.status === 404 && check.code === 'not-found'
              ? false
              : null;
          }
        })();
        if (found) return madeBefore();
        if (found === null) return failed('not-allowed', i18n.t('clip.saved.notAllowed'));
      }
    }
    // Asked again: the IDs kept are let go of, whatever is chosen. Main
    // hears it is asking first, so a reload asks again too, never making
    // it under IDs that may be sent or in the place that refused it.
    making = null;
    const asking = {
      pageId: newId(PageId),
      revisionId: newId(RevisionId),
      path: savedTo(place.path),
    };
    await deps
      .made?.({
        spaceId,
        ...asking,
        making: true,
        refused: true,
        ...(chosen && { folderId }),
      })
      .catch(() => {});
    try {
      place = await deps.choose(clip, title, chosen ? 'refused' : undefined);
    } catch {
      return failed('failed', i18n.t('clip.saved.noFolders'));
    }
    chosen = true;
    if (!place) return failed('no-folder', i18n.t('clip.saved.noChoice'));
  }
  const { spaceId } = place;
  const page = { spaceId, pageId: made.pageId };
  const own: Own = {
    page,
    revisionId: made.revisionId,
    version: made.version,
    first: newPayload({ title, markdown: first }),
    again,
  };
  const madeAs = { spaceId, pageId: made.pageId, path: savedTo(place.path) };

  if (shot) {
    // A screenshot's names its first draft, which a reload adds the screenshot on top of.
    // With the region the server made it in, which a screenshot added
    // after a lock goes only into (#1095); none for one made here.
    const { revisionId, region } = made;
    const partly = { ...madeAs, revisionId, partial: true, ...(region && { region }) };
    await deps.made?.(partly).catch(() => {});
    return { ...(await addShot(own, madeAs.path, shot, title, text, deps)), place };
  }
  await deps.made?.(madeAs).catch(() => {});

  // Images, one at a time, each kept only once attached.
  const attached = new Map<string, string>();
  const refs: AttachmentRef[] = [];
  for (const url of plan.fitsAttached ? plan.fetch : []) {
    const image = await deps.image(url).catch((): ClipImage => ({ ok: false, reason: 'failed' }));
    if (!image.ok) continue;
    try {
      const ref = await deps.writer.attach(page, {
        name: imageName(url, image.mediaType),
        mediaType: image.mediaType,
        bytes: image.bytes,
      });
      attached.set(url, ref.id);
      refs.push(ref);
    } catch {
      // Over the server's upload limit, say: it stays a link.
    }
  }
  if (refs.length > 0) {
    // Not saved, its page someone else's now, or the save failed: the page
    // keeps its text, its images as links, as when a lock closed the queue
    // first (#670): main's fetches of them wouldn't last until the unlock,
    // so the clip isn't saved again for them. What this device kept of
    // them goes (#1048).
    const payload = {
      ...newPayload({ title, markdown: plan.written(attached) }),
      attachments: refs,
    };
    const saved = await saveOwn(deps, own, payload).catch(() => 'failed' as const);
    if (saved !== 'saved') {
      await deps.writer.letGo(refs).catch(() => {});
      attached.clear();
      refs.length = 0;
    }
  }
  return {
    outcome: {
      ok: true,
      spaceId,
      pageId: made.pageId,
      title,
      path: savedTo(place.path),
      images: { saved: refs.length, skipped: plan.count - refs.length },
      faithful,
    },
    place,
  };
}

/**
 * The clip's page as it left it, which only the clip has written to: its
 * first draft (`revisionId`), and the version of the change it made it
 * as on this device (`version`), or null if it made it on the server.
 */
type Own = {
  page: { spaceId: SpaceId; pageId: PageId };
  revisionId: RevisionId;
  version: number | null;
  /** Its first draft as the clip wrote it. */
  first: PagePayload;
  /** Made again after a reload, under the IDs kept, which the server may have had already. */
  again: boolean;
};

/**
 * Save `payload` on the clip's page, its one draft on top of the first,
 * if the page is still the clip's own: `'theirs'` if anyone else wrote to
 * it since, here or on the server (#1059).
 *
 * The rule: the clip's page is its own until anything else writes to it.
 * While it is, the clip may save this draft on it. Once it isn't, the
 * clip writes nothing more to it and never puts it in the trash. The save
 * itself names the page as the clip left it, and is refused
 * (`stale-head`) in turn with any other write if it has moved: on this
 * device, the change waiting for the page is the one the clip made, at
 * the version it made it (`seen`), or there's none; on the server, the
 * page's draft is still the clip's first (`basedOn`), and the save, if it
 * waits here, is never moved onto a change that landed meanwhile
 * (`asBased`).
 *
 * A read may stop the save, never let it go. A change waiting here that
 * the server refused stops it (`'refused'`), for the person to sort out
 * first, and one at another version than the clip's is theirs, as it may
 * be sent before the save goes. A page made here again after a reload may
 * be on the server already, under its first draft with what another
 * window typed, which nothing here can tell (`'unseen'`). And a page the
 * clip made on this device, sent since, may have
 * gone with what another window typed into it before it went, under the
 * clip's first draft: then the server's draft must be that first draft,
 * holding the clip's text, which no one can change once saved
 * (`'theirs'` otherwise), or, unanswered, as offline, nothing is saved
 * (`'unseen'`). The trash can't be told any of this, as the server's
 * trash checks no draft: so the clip never puts its page there. Throws
 * as the save does otherwise, `QueueClosed` for a lock.
 */
async function saveOwn(
  deps: Pick<SaveClipDeps, 'writer' | 'current'>,
  own: Own,
  payload: PagePayload,
): Promise<'saved' | 'theirs' | 'refused' | 'unseen'> {
  const drafts = deps.writer.draft(own.page, { seen: own.version });
  const waiting = await drafts.entryNow();
  if (waiting?.failure) return 'refused';
  // Saved into or made since, as by another window: theirs, whether or
  // not it is sent before this save would go.
  if (waiting && waiting.version !== own.version) return 'theirs';
  // Made here again after a reload, the page may be on the server already,
  // under its first draft with what another window typed: unseen.
  if (own.version !== null && own.again) return 'unseen';
  let saving: { payload: PagePayload; tableRegion?: Region } = { payload };
  if (own.version !== null && !waiting) {
    if (!deps.current) return 'unseen';
    // Unanswered, as offline: unseen. Another failure throws, as a save's would.
    const now = await deps.current(own.page).catch((error: unknown) => {
      if (error instanceof ApiError && error.code === 'not-found') return 'gone' as const;
      if (noAnswer(error)) return null;
      throw error;
    });
    if (now === null) return 'unseen';
    if (now === 'gone' || now.head !== own.revisionId || !isFirst(now.payload, own.first)) {
      return 'theirs';
    }
    // Its link table as it was sent, which may name the page another
    // window picked for a link before it went, where the text alone names
    // none: carried, so the save keeps that pick (`writeLinks`, #1102).
    // With the region it opens in, which its entries were checked for.
    saving = { payload: withLinkTable(payload, now.payload), tableRegion: now.region };
  }
  try {
    await drafts.save({ basedOn: own.revisionId, ...saving, asBased: true });
    return 'saved';
  } catch (error) {
    if (error instanceof ApiError && error.code === 'stale-head') return 'theirs';
    throw error;
  }
}

/**
 * Whether `payload` is the clip's first draft, `first`, as written: its
 * title, text, no files, and no extensions but the link table the server's
 * save works out from the text (`writeLinks`), never a cover.
 */
const isFirst = (payload: PagePayload, first: PagePayload) =>
  payload.title === first.title &&
  payload.markdown === first.markdown &&
  payload.attachments.length === 0 &&
  Object.keys(payload.extensions).every((namespace) => namespace === LINKS_NAMESPACE);

/** `payload` with the link table of `from`, if it has one. */
function withLinkTable(payload: PagePayload, from: PagePayload): PagePayload {
  const table = from.extensions[LINKS_NAMESPACE];
  if (table === undefined) return payload;
  return { ...payload, extensions: { ...payload.extensions, [LINKS_NAMESPACE]: table } };
}

/**
 * Add the screenshot to the page the clip made just now, with its note and
 * link: saved, or failed with the page kept as it is, made partly, which a
 * reload or a lock finishes (`finishPartly`). A page that isn't the clip's
 * any more is left as it is: main still holds it made partly, so a lock
 * that hid the failure meets the same page changed at the unlock, never a
 * page said done.
 */
async function addShot(
  own: Own,
  path: string,
  shot: Shot,
  title: string,
  text: PageText,
  deps: SaveClipDeps,
): Promise<Saved> {
  const { spaceId, pageId } = own.page;
  let ref: AttachmentRef;
  try {
    ref = await deps.writer.attach(own.page, {
      name: `Screenshot.${shot.mediaType === 'image/jpeg' ? 'jpg' : 'png'}`,
      mediaType: shot.mediaType,
      bytes: shot.bytes,
    });
  } catch (error) {
    // Locked meanwhile, offline: the page, made partly, waits for the
    // unlock to add the screenshot to it (#670, #681).
    if (error instanceof QueueClosed) return failed('failed', SHOT_FAILED());
    // Kept with its note and link, made partly, never in the trash (`saveOwn`).
    return error instanceof ApiError && error.status === 413
      ? failed('too-large', i18n.t('clip.saved.shotTooLargeKept'))
      : failed('failed', SHOT_FAILED_KEPT());
  }
  // Not listed after all: what this device kept of it goes (#1048).
  const unlisted = async (result: Saved): Promise<Saved> => {
    await deps.writer.letGo([ref]).catch(() => {});
    return result;
  };
  let saved: 'saved' | 'theirs' | 'refused' | 'unseen';
  try {
    const payload = { ...newPayload({ title, markdown: text.shown(ref.id) }), attachments: [ref] };
    saved = await saveOwn(deps, own, payload);
  } catch (error) {
    if (error instanceof QueueClosed) return unlisted(failed('failed', SHOT_FAILED()));
    return unlisted(failed('failed', SHOT_FAILED_KEPT()));
  }
  // Someone else's now: never written over.
  if (saved === 'theirs') return unlisted(failed('failed', CHANGED()));
  if (saved === 'refused') return unlisted(failed('failed', SHOT_FAILED_KEPT()));
  if (saved === 'unseen') return unlisted(failed('failed', OFFLINE()));
  await deps.made?.({ spaceId, pageId, path }).catch(() => {});
  return {
    outcome: {
      ok: true,
      spaceId,
      pageId,
      title,
      path,
      images: { saved: 1, skipped: 0 },
      faithful: text.faithful,
    },
    place: null,
  };
}

type Shot = NonNullable<DesktopClip['screenshot']>;

/** The clip's page as written: its text, then, for a screenshot, with it shown. */
type PageText = {
  plan: ReturnType<typeof planImages>;
  /** The text its page is made with: images as links, a screenshot not yet in. */
  first: string;
  /** `first`, showing the screenshot attached as `id` above its link. */
  shown: (id: string) => string;
  faithful: boolean;
};

async function pageText(
  clip: DesktopClip,
  shot: Shot | null,
  deps: SaveClipDeps,
): Promise<PageText | Saved> {
  let body = '';
  let faithful = true;
  /** Where the last piece starts: a screenshot's link, which its image goes above. */
  let last = 0;
  try {
    for (const part of clipParts(clip)) {
      const written = await deps.convert(part.html, part.text);
      if (!written.markdown.trim()) continue;
      body += body ? '\n' : '';
      last = body.length;
      body += written.markdown;
      faithful &&= written.faithful;
    }
  } catch {
    return failed('failed', i18n.t('clip.saved.unreadable'));
  }
  let markdown: string;
  try {
    markdown = clipFrontmatter(clip, deps.today) + body;
  } catch {
    return failed('failed', i18n.t('clip.saved.properties'));
  }
  if (!mayFit(markdown)) return failed('too-large', TOO_LONG());
  let plan: ReturnType<typeof planImages>;
  try {
    plan = planImages(markdown, await (deps.spans ?? (async (text) => linkSpans(text)))(markdown));
  } catch {
    return failed('too-large', TOO_LONG());
  }
  const first = plan.written(new Map());
  if (!fitsPage(first)) return failed('too-large', TOO_LONG());
  // A screenshot's page, its image above the link: its note and link
  // name no images, so `first` is `markdown`.
  const at = markdown.length - body.length + last;
  const shown = (id: string) => first.slice(0, at) + screenshotMarkdown(id) + first.slice(at);
  if (shot && !fitsPage(shown('x'.repeat(22)))) return failed('too-large', TOO_LONG());
  return { plan, first, shown, faithful };
}

const CHANGED = () => i18n.t('clip.saved.changed');

const OFFLINE = () => i18n.t('clip.saved.offline');

const MOVED = () => i18n.t('clip.saved.moved');

/** A screenshot whose save the server may have taken, unanswered. */
const UNSURE = (): Saved => ({
  ...failed('failed', i18n.t('clip.saved.shotUnsure')),
  unsure: true,
});

/** A screenshot that couldn't be added to its page, which keeps the note and link. */
const SHOT_FAILED_KEPT = () => i18n.t('clip.saved.shotFailedKept');

/** The server's own answer that a page is gone, or not the person's: not one a proxy wrote. */
const isGone = (error: unknown) => error instanceof ApiError && error.code === 'not-found';

const bodyOf = (markdown: string) => splitFrontmatter(markdown).body;

/**
 * Add the screenshot to its page made partly before a reload or a lock:
 * saved, or failed with the page kept as it is, or `'gone'` if the page
 * is in the trash, or no longer the person's to change. On the server, it
 * goes only into the region the clip made the page in, which the server
 * checks with the save, never into the queue (#1095); on this device, only
 * into the page the clip made here, not sent yet.
 */
async function finishPartly(
  clip: DesktopClip,
  made: ClipMade,
  shot: Shot | null,
  deps: SaveClipDeps,
): Promise<Saved | 'gone'> {
  if (!shot) return failed('failed', i18n.t('clip.saved.shotUnreadableKept'));
  const text = await pageText(clip, shot, deps);
  if ('outcome' in text) return text;
  const title = clipTitle(clip);
  const { spaceId, pageId, path } = made;
  const page = { spaceId, pageId };
  const done: Saved = {
    outcome: {
      ok: true,
      spaceId,
      pageId,
      title,
      path,
      images: { saved: 1, skipped: 0 },
      faithful: text.faithful,
    },
    place: null,
  };
  const drafts = deps.writer.draft(page, { seen: null });
  /**
   * The page as it stands: what it holds, the version it's on, and, on the
   * server, the region the save stays in.
   */
  type Stands = {
    head: RevisionId;
    payload: PagePayload;
    region?: Region;
    /** Its change waiting here: the pages picked for its links, which only that change holds. */
    picks?: Record<string, PageId>;
  };
  /**
   * The page as it stands, if it's still the clip's: its change waiting on
   * this device, read so a save into it since is a conflict (`seen`), or
   * else its draft on the server, still where the clip made it; or how
   * that ends it.
   */
  const standing = async (): Promise<{ stands: Stands | null } | Saved | 'gone'> => {
    let stands: Stands | null = null;
    /** Why the screenshot can't go in, unless the page has it already. */
    let refused: Saved | null = null;
    try {
      // In the trash here, or in a folder there, which the server hasn't
      // heard yet: as one gone, so the clip's folder is looked for again.
      if (await deps.trashedHere?.(page)) return 'gone';
      const head = await drafts.waitingHead();
      const entry = await drafts.entryNow();
      if (entry) {
        // A change the server refused, which the person sorts out first.
        if (entry.failure || !head) return failed('failed', SHOT_FAILED_KEPT());
        // Saved into since it was read, as by another window.
        if (entry.version !== drafts.seen()) return failed('failed', CHANGED());
        stands = { head, payload: entry.payload, picks: entry.picks };
        // A change for a page the server has, or may have, as one being
        // sent: the queue seals it in the region the page is in when it
        // goes, so it would follow a move made meanwhile on another device,
        // which nothing here can see (#1095). Only a page made on this
        // device and not sent yet, which nobody else can move, takes it.
        if (entry.newPage === null || entry.sending !== null) {
          refused = failed('failed', SHOT_FAILED_KEPT());
        }
      }
    } catch {
      return failed('failed', SHOT_FAILED_KEPT());
    }
    if (!stands && deps.current) {
      try {
        stands = await deps.current(page);
      } catch (error) {
        if (isGone(error)) return 'gone';
        // Offline, what the server has can't be seen, and its first draft
        // may be the person's changes, sent from here: nothing is guessed.
        return failed('failed', noAnswer(error) ? OFFLINE() : SHOT_FAILED_KEPT());
      }
      // Moved into or out of a share since the clip made it, as by another
      // device during a lock: a move writes no draft, and wraps every
      // version again, so the page opens in the region it is in now, which
      // must be the one its folder was in as the clip made it (#1095).
      // Where that isn't known, nothing says the screenshot belongs there.
      const was = made.region;
      if (!was) refused = failed('failed', SHOT_FAILED_KEPT());
      else if (!sameRegion(was, stands.region ?? was)) refused = failed('failed', MOVED());
      else stands = { ...stands, region: was };
    }
    if (stands) {
      const { payload } = stands;
      const body = bodyOf(payload.markdown);
      // Saved with the screenshot already, just before a reload: done.
      if (
        payload.title === title &&
        payload.attachments.some((a) => body === bodyOf(text.shown(a.id)))
      ) {
        await deps.made?.({ spaceId, pageId, path }).catch(() => {});
        return done;
      }
      // Changed since it was made, as the person can while another clip
      // saves first: theirs, not written over. What else they changed, such
      // as its properties or cover, is kept below.
      if (payload.title !== title || body !== bodyOf(text.first))
        return failed('failed', CHANGED());
    }
    return refused ?? { stands };
  };
  // Looked at first, so a page done or changed gets no file it won't show.
  const before = await standing();
  if (typeof before === 'string' || 'outcome' in before) return before;
  let ref: AttachmentRef;
  try {
    ref = await deps.writer.attach(page, {
      name: `Screenshot.${shot.mediaType === 'image/jpeg' ? 'jpg' : 'png'}`,
      mediaType: shot.mediaType,
      bytes: shot.bytes,
    });
  } catch (error) {
    // Locked again: it waits for the next unlock, as before.
    if (error instanceof QueueClosed) return failed('failed', SHOT_FAILED());
    if (isGone(error)) return 'gone';
    return error instanceof ApiError && error.status === 413
      ? failed('too-large', i18n.t('clip.saved.shotTooLargeKept'))
      : failed('failed', SHOT_FAILED_KEPT());
  }
  // Not listed after all: what this device kept of it goes (#1048).
  const unlisted = async <T>(result: T): Promise<T> => {
    await deps.writer.letGo([ref]).catch(() => {});
    return result;
  };
  // Looked at again once the file is in, as the queue may have sent the
  // page meanwhile, or been refused it: the save goes on it as it is now.
  const now = await standing();
  if (typeof now === 'string' || 'outcome' in now) return unlisted(now);
  const { stands } = now;
  // On the page as it stands, keeping all it has but the text, or else,
  // with no `current`, on the first draft it was made with.
  const basedOn = stands?.head ?? made.revisionId;
  if (!basedOn) return unlisted(failed('failed', SHOT_FAILED_KEPT()));
  const shown = text.shown(ref.id);
  const payload = stands
    ? {
        ...stands.payload,
        markdown: (splitFrontmatter(stands.payload.markdown).frontmatter ?? '') + bodyOf(shown),
        attachments: [...stands.payload.attachments, ref],
      }
    : { ...newPayload({ title, markdown: shown }), attachments: [ref] };
  // On the server, only in the region the clip made it in (`onlyThere`),
  // which the server checks with the save, so a move made since is
  // refused, and never kept on this device to go later, unchecked (#1095).
  const there = stands?.region && { basedOnRegion: stands.region, onlyThere: true };
  // Into its change waiting here, with the pages picked for its links in
  // it, as by another window, which the save would otherwise drop: the
  // text names none (#1128).
  const picked = stands?.picks && { linkChoices: new Map(Object.entries(stands.picks)) };
  // Main hears first that it may be in: a reload or a lock before the
  // answer leaves the next unlock unable to say it isn't (`unsure`).
  if (there) await deps.made?.({ ...made, unsure: true }).catch(() => {});
  try {
    // On the page as read, never moved onto a change that landed meanwhile (#1059).
    await drafts.save({ basedOn, payload, asBased: true, ...there, ...picked });
  } catch (error) {
    if (error instanceof QueueClosed) return unlisted(failed('failed', SHOT_FAILED()));
    const code = (error as { code?: unknown } | null)?.code;
    if (error instanceof ApiError && code === 'stale-head')
      return unlisted(failed('failed', CHANGED()));
    if ((error instanceof ApiError || error instanceof CryptoError) && code === 'region-mismatch')
      return unlisted(failed('failed', MOVED()));
    // Unanswered, or its answer unread, it may have landed all the same,
    // which only the person can see once the server answers: told so. If
    // a lock hides this, the next unlock reads the page afresh, and says
    // the same if it can't, as main heard (`ClipMade.unsure`).
    if (outcomeUnknown(error)) return unlisted(UNSURE());
    return unlisted(failed('failed', SHOT_FAILED_KEPT()));
  }
  await deps.made?.({ spaceId, pageId, path }).catch(() => {});
  return done;
}

type QueueTree = Parameters<typeof queueOperations.withQueued>[0];
type QueueEntries = Parameters<typeof queueOperations.withQueued>[2];

/**
 * Whether page `pageId` is out of its space's `tree` only for a trash among
 * the queue's `entries`, its own or a folder's above it. One the server
 * refused doesn't count: the page stays. Without the tree, only its own
 * trash is known.
 */
export function hiddenByTrash(
  tree: QueueTree | null,
  spaceId: SpaceId,
  entries: QueueEntries,
  pageId: PageId,
): boolean {
  const trash = (entry: QueueEntries[number]) => entry.kind === 'delete' && entry.failure === null;
  if (entries.some((entry) => trash(entry) && entry.id === pageId)) return true;
  if (!tree || !entries.some(trash)) return false;
  const shows = (shown: QueueTree) => shown.pages.some((one) => one.id === pageId);
  // The queue's tree hides what any trash names, refused or not.
  const others = entries.filter((entry) => entry.kind !== 'delete');
  return (
    shows(queueOperations.withQueued(tree, spaceId, others)) &&
    !shows(queueOperations.withQueued(tree, spaceId, [...others, ...entries.filter(trash)]))
  );
}
