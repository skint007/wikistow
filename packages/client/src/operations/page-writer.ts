// The one place the app's offline-capable writes go through (ADR 0009,
// decision 7): drafts, new pages, new folders, files, folder renames,
// deletes, moves and publishing. It decides whether each goes to the server
// or into this device's queue, and falls back to the queue when the server
// doesn't answer. A move or publish goes into the queue only: online, each
// goes through its own operation, which first shows the person what it does.
import {
  FolderId,
  MetadataRevisionId,
  PageId,
  RevisionId,
  type Position,
  type SpaceId,
} from '@wikistow/contracts';
import { ApiError, noAnswer, refusedForNow } from '../api/client.ts';
import { newId } from '../ids.ts';
import {
  ICON_NAMESPACE,
  newFolderMetadata,
  type FolderLook,
  type FolderPicture,
} from '../metadata.ts';
import { withLinkPicks } from '../link-table.ts';
import { newPayload, type AttachmentRef, type PagePayload } from '../payload.ts';
import { OWNER_REGION, type Region } from '../regions.ts';
import {
  checkFileSize,
  createPage,
  deleteNode,
  saveDraft,
  uploadAttachment,
  uploadBlob,
  type PageRef,
  type Written,
} from './pages.ts';
import {
  QueueReadFailed,
  type FolderChanges,
  type KeptLive,
  type OfflineQueue,
  type QueuedPage,
} from './queue.ts';
import type { Served } from './typed-live.ts';
import type { LoadedMetadata } from './records.ts';
import type { ClientContext } from './session.ts';
import { createFolderAs, updateMetadata } from './spaces.ts';

type File = { name: string; mediaType: string; bytes: Uint8Array };

/**
 * A draft save as the draft view asks for it; the writer picks its revision
 * ID, unless the caller gives one (`revisionId`), as a caller that sends a
 * save again under its ID after an answer it couldn't read does. `live`,
 * for text made from a live session's document, is kept beside it if it
 * goes into the queue (ADR 0015 decision 10).
 */
export type DraftSave = Omit<Parameters<typeof saveDraft>[1], 'page' | 'revisionId'> & {
  live?: KeptLive | null;
  /** With `live`: whether its base may count another's text as the person's (`OfflineQueue.inDoubt`). */
  liveInDoubt?: boolean;
  revisionId?: RevisionId;
  /**
   * With `revisionId`: a request under it may have gone already, its answer
   * lost or unreadable. Into the queue, the save then waits as being sent
   * under that ID, so it reads as landed if it did, not as a conflict with
   * itself (#1049). Without it, the queue sends it under an ID of its own.
   */
  sent?: boolean;
  /**
   * Into the queue, never moved onto a change of the page that landed
   * meanwhile (`OfflineQueue.saveDraft`'s `asBased`): a draft on `basedOn`
   * alone, which meets any draft saved since as a conflict, on the server
   * as it would online (a clip's, #1059).
   */
  asBased?: boolean;
};

/** The server operations the writer writes through, as `serverWrites` gives them for a session. */
export type ServerWrites = {
  createPage(input: {
    spaceId: SpaceId;
    parentId: FolderId | null;
    title: string;
    markdown?: string;
    extensions?: PagePayload['extensions'];
    pageId: PageId;
    revisionId: RevisionId;
    /** Hears the region the server made it in. */
    madeIn?: (region: Region) => void;
    /** Hears the region its request is sealed in, before it goes (#1170). */
    sealedIn?: (region: Region) => Promise<void>;
    /** Hears how the creation request itself failed, as it fails: unheard, it never went. */
    requestFailed?: (error: unknown) => void;
  }): Promise<unknown>;
  createFolder(input: Parameters<typeof createFolderAs>[1]): Promise<void>;
  saveDraft(input: Parameters<typeof saveDraft>[1]): Promise<Written>;
  /** Refuse a file of `size` bytes the server says it wouldn't take (`payload-too-large`). */
  checkFileSize(size: number): Promise<void>;
  /** Seal a file for a page's draft and upload it. */
  uploadAttachment(page: PageRef, file: File): Promise<AttachmentRef>;
  /** Upload a draft file sealed already, as the queue holds it. */
  uploadBlob(page: PageRef, blob: Uint8Array): Promise<void>;
  updateMetadata(input: Parameters<typeof updateMetadata>[1]): Promise<unknown>;
  deleteNode(input: Parameters<typeof deleteNode>[1]): Promise<void>;
};

/** The server operations for `ctx`'s session. */
export const serverWrites = (ctx: ClientContext): ServerWrites => ({
  createPage: (input) => createPage(ctx, input),
  createFolder: (input) => createFolderAs(ctx, input),
  saveDraft: (input) => saveDraft(ctx, input),
  checkFileSize: (size) => checkFileSize(ctx, size),
  uploadAttachment: (page, file) => uploadAttachment(ctx, page, file),
  uploadBlob: (page, blob) => uploadBlob(ctx, page, 'draft', blob),
  updateMetadata: (input) => updateMetadata(ctx, input),
  deleteNode: (input) => deleteNode(ctx, input),
});

/**
 * One draft view's saves of one page. It remembers the version of the
 * page's waiting change it last saw, so a save over one another tab or
 * window saved into since is a conflict.
 */
export type DraftWriter = {
  /**
   * Save the draft: on the server, or into the page's waiting change,
   * offline or while there is one. A save that got no answer is kept as a
   * change under the revision ID it was sent with. A save into the queue
   * comes back as written on its base, as typed. A save only for its
   * region (`onlyThere`) goes to the server or nowhere, since the queue
   * seals in the region the page is in when it goes: offline, or with no
   * answer, it fails as unanswered (`noAnswer`), and with a change waiting
   * as `stale-head`.
   */
  save(input: DraftSave): Promise<Written>;
  /**
   * Keep the draft on this device, online too, as a change waiting for the
   * page: a live session's document while it isn't saved (ADR 0015 decision
   * 10), held back while this app is in the page's session. On `basedOn`,
   * rebasing an entry on another base. The entry's version now.
   */
  keep(input: {
    basedOn: RevisionId;
    region: Region | null;
    payload: PagePayload;
    live: KeptLive;
    /** Whether that base may count another's text as the person's (`OfflineQueue.inDoubt`). */
    liveInDoubt?: boolean;
    /** The texts its session may share with it, as its last request may or may not have arrived (`TypedLive`). */
    served?: readonly Served[];
    /** Kept stopped as a conflict, sent only once the person merges it. */
    stopped?: boolean;
    /** The pages picked for its links that no saved table holds yet, kept beside it. */
    linkChoices?: ReadonlyMap<string, PageId>;
  }): Promise<number>;
  /**
   * A file for the draft, as `PageWriter.attach` takes it; to the server at
   * once with `server`, as in a live session, kept here too all the same, as
   * the session may end before its save and the draft go into the queue.
   */
  attach(file: File, options?: { server?: boolean }): Promise<AttachmentRef>;
  /** The page's draft entry as it is now, read in turn with the queue's sending (`OfflineQueue.entryNow`). */
  entryNow(): Promise<QueuedPage | null>;
  /** The page's draft entry as a live join puts it in, and whether its publish holds a draft try (`OfflineQueue.joinEntry`). */
  joinEntry(): Promise<{ entry: QueuedPage | null; publishTry: boolean }>;
  /**
   * Whether the view's text, on `basedOn`, lacks some of what the page was
   * made with, though its first draft has that ID (`FirstLanded`, #1817). A
   * save on it is refused (`stale-head`), unless the person chose to put
   * theirs on top (`onTopOf`).
   */
  lacksFirst(basedOn: RevisionId): Promise<boolean>;
  /** Whether the base kept beside `entry` may count another's text as the person's (`OfflineQueue.inDoubt`). */
  inDoubt(entry: QueuedPage): Promise<boolean>;
  /** The texts the session `entry` was typed in may share with it, if known (`TypedLive.servedOf`). */
  servedOf(entry: QueuedPage): Promise<readonly Served[]>;
  /** The entry at `version` was put into the page's live session (`OfflineQueue.markPutIn`). */
  markPutIn(version: number, live: KeptLive): Promise<void>;
  /** The version of the page's entry this writer last saw, if any. */
  seen(): number | null;
  /**
   * The version of the page's entry this writer last saved into, opened
   * with, or merged with, if any: what its view showed. Unlike `seen`,
   * never moved on by `waitingHead` (#1218).
   */
  shown(): number | null;
  /**
   * How much of the page's change at `version`, made at `at`
   * (`QueuedPage.at`), this writer's view showed: all of it (`held`), only an
   * earlier version (`older`), or none of that change (`none`). A version
   * alone doesn't say, as a change made since has a later one (#1784).
   */
  showed(change: { version: number; at?: number | undefined }): 'held' | 'older' | 'none';
  /** Withdraw the entry at `version`, which a compared draft of the session holds (`OfflineQueue.withdraw`). */
  withdraw(version: number): Promise<boolean>;
  /** The person chose to save theirs on top of `revisionId` (Save mine on top). */
  onTopOf(revisionId: RevisionId): void;
  /**
   * The draft the page's waiting change stands for, or null if it has none
   * (then the server's draft head is). The next save goes on top of that
   * change as it is now, so a conflict with another window's ends here.
   */
  waitingHead(): Promise<RevisionId | null>;
  /**
   * The page's draft change waiting on this device as it is now, for a
   * merge with another window's (ADR 0013, decision 2): its version, the
   * draft it stands for (as `waitingHead`), its payload, and the pages picked
   * for its links. Null if it has none.
   */
  waitingChange(): Promise<WaitingChange | null>;
  /**
   * The person merged with the waiting change at `version`, made at `at`:
   * the next save goes into it, unless another tab or window saved into it
   * since, and keeps the draft it is on, unless `onTopOf` says another after.
   */
  mergedWith(version: number, at: number): void;
  /** Whether the last save was refused over a change another tab or window saved here. */
  conflictWithDevice(): boolean;
};

/** A page's draft change waiting on this device, as `DraftWriter.waitingChange` reads it. */
export type WaitingChange = {
  version: number;
  /** When it was made, which tells it from one made after it went (`QueuedPage.at`). */
  at: number;
  head: RevisionId | null;
  payload: PagePayload;
  /** The pages picked for its links, by key (`QueuedPage.picks`). */
  picks: QueuedPage['picks'];
  /** Made from a live session's document: what is kept beside it. */
  live?: KeptLive | null;
};

export type PageWriter = {
  /**
   * A new page with that title, at the space root or in a folder. It is
   * made on this device, to be made on the server once it answers, offline
   * or in a folder made offline and not sent yet, as is one whose request
   * got no answer, under the IDs it was sent with: unless a change to it
   * waits there already, as another window's once the server made it,
   * which is kept, and the page counts as made (#1089).
   */
  newPage(input: { spaceId: SpaceId; parentId: FolderId | null; title: string }): Promise<PageId>;
  /**
   * As `newPage`, its first draft holding `markdown`: the page, and that
   * draft's revision, for a save on top of it (`draft`), as a clip from the
   * browser is saved once its images are attached (ADR 0017).
   *
   * `ids`, if given, are the page's and its first draft's, which the
   * caller kept before making it, so making it again after a reload makes
   * no second: a page this device or the server has under that ID already
   * is refused as `duplicate` (an `ApiError`). `sent`: a request under
   * them may have gone already, as before a reload, so one kept on this
   * device is kept as sent, to be taken as made if the server has it.
   *
   * `version`: the version of its change waiting on this device, if it was
   * made there, for a save into it as made (`draft`'s `seen`), or null.
   * `region`: the region the server made it in, or null if it waits here,
   * to be sealed in its folder's region once sent.
   */
  newPageDraft(input: {
    spaceId: SpaceId;
    parentId: FolderId | null;
    title: string;
    markdown: string;
    /** Its cover and link table, for one made from a template (#1734). */
    extensions?: PagePayload['extensions'];
    ids?: { pageId: PageId; revisionId: RevisionId; sent: boolean };
  }): Promise<{
    pageId: PageId;
    revisionId: RevisionId;
    version: number | null;
    region: Region | null;
  }>;
  /** A new folder, made where `newPage` would make a page. */
  newFolder(input: {
    spaceId: SpaceId;
    parentId: FolderId | null;
    name: string;
    look?: FolderLook;
    picture?: FolderPicture;
  }): Promise<FolderId>;
  /**
   * Seal a file for a page's draft and upload it, or, where the draft saves
   * into the queue, keep it there until the change is sent. Uploaded, it
   * is kept in the queue too until a save naming it lands, so a draft that
   * goes into the queue after can send it again (#1048). Add the returned
   * ref to the draft's attachments to keep it, or let go of it (`letGo`).
   * Online, one the server says is too large for it is refused before it is
   * encrypted, even where it would go into the queue, whose sending would
   * be refused; offline, only its sending tells.
   */
  attach(page: PageRef, file: File): Promise<AttachmentRef>;
  /** Files attached that no draft will list: what the queue holds of them goes, unless a change there names it. */
  letGo(refs: readonly AttachmentRef[]): Promise<void>;
  /** Saves of `page`'s draft, by a view that opened its waiting change at version `seen`, made at `at`, or none. */
  draft(page: PageRef, { seen, at }: { seen: number | null; at?: number | null }): DraftWriter;
  /**
   * Rename a folder, or change its look: `changes` on top of `current`, its
   * metadata as the tree shows it. On the server (`'saved'`), or on this
   * device (`'waiting'`), as for a draft. An image is changed online only.
   */
  renameFolder(input: {
    spaceId: SpaceId;
    folderId: FolderId;
    current: LoadedMetadata;
    changes: FolderChanges;
  }): Promise<'saved' | 'waiting'>;
  /**
   * Put a page or folder in the trash (`'trashed'`), or, on this device, wait
   * to (`'waiting'`), or drop it with what's in it if it was made offline and
   * isn't sent yet (`'dropped'`). `dropChanges` drops the page's draft
   * waiting here, which otherwise goes before, into the trash with it: the
   * delete then waits here online too, as both are one change to the queue (#1617).
   * A folder waits online too while a move in its space does, as one that
   * takes something out of it, or a page's text, as of one in it
   * (`OfflineQueue.goesBeforeFolder`, #1306, #1997). What waits for it is
   * read strictly: a read that fails for now deletes nothing. `mayDrop`
   * false: it fails (`DropsForGood`) rather than drop it (#1600).
   */
  deleteNode(input: {
    spaceId: SpaceId;
    nodeId: PageId | FolderId;
    node: 'page' | 'folder';
    name: string;
    dropChanges?: boolean;
    mayDrop?: boolean;
  }): Promise<'trashed' | 'waiting' | 'dropped'>;
  /**
   * Move a page or folder within its space, and within one share, on this
   * device (#331), as `OfflineQueue.move`. One that changes who can read it
   * is made online, once the person looked it over (`moveNode`).
   */
  moveNode(input: {
    spaceId: SpaceId;
    nodeId: PageId | FolderId;
    node: 'page' | 'folder';
    name: string;
    parentId: FolderId | null;
    /** Where among what is there (#400); a reorder moves it where it is already. */
    position?: Position | null;
  }): Promise<void>;
  /** Publish a page's draft as it stands now on this device (#331), as `OfflineQueue.publish`. */
  publish(input: { page: PageRef; title: string; draftHead: RevisionId }): Promise<void>;
  /** Put what is in a folder, or at the top, in order on this device (#400), as `OfflineQueue.order`. */
  order(input: {
    spaceId: SpaceId;
    parentId: FolderId | null;
    name: string;
    positions: readonly { nodeId: string; position: Position | null }[];
  }): Promise<void>;
};

/**
 * The writer over `queue` (none where the device keeps nothing: then every
 * write goes to the server) and `server`. A write goes into the queue
 * offline (`isOnline`), and online too while what it writes on has a
 * change waiting, so it goes after: the page itself for a draft or a
 * file, the folder it goes in for a new page or folder, the folder or
 * page renamed or deleted, and, for a folder deleted, any move, or page's
 * text, in its space.
 */
export function createPageWriter({
  queue,
  server,
  isOnline,
}: {
  queue: OfflineQueue | null;
  server: ServerWrites;
  isOnline: () => boolean;
}): PageWriter {
  // The queue, if what's written on `id` goes there.
  const onDevice = async (id: PageId | FolderId | null) =>
    queue && (!isOnline() || (id !== null && (await queue.waiting(id)).length > 0)) ? queue : null;

  const attachOnline = (page: PageRef, file: File) =>
    queue
      ? queue.attachOnline(page, file, (blob) => server.uploadBlob(page, blob))
      : server.uploadAttachment(page, file);

  const writer: PageWriter = {
    newPage: async (input) => (await writer.newPageDraft({ ...input, markdown: '' })).pageId,

    async newPageDraft({ spaceId, parentId, title, markdown, extensions, ids }) {
      const payload = newPayload({ title, markdown, ...(extensions && { extensions }) });
      // Made on this device already, to be sent or being sent: as the
      // server says of one it has, so it isn't written over.
      if (ids && (await queue?.entry(ids.pageId))) {
        throw new ApiError(409, 'duplicate', 'That page ID is taken');
      }
      const device = await onDevice(parentId);
      if (device) {
        const entry = await device.newPage({ spaceId, parentId, payload, ...ids });
        const { id, newPage, version } = entry;
        return { pageId: id, revisionId: newPage!.revisionId, version, region: null };
      }
      const pageId = ids?.pageId ?? newId(PageId);
      const revisionId = ids?.revisionId ?? newId(RevisionId);
      let region: Region | null = null;
      // The region its request was sealed in, which a page that may have
      // landed holds the files added later to (#1170): known only when no
      // earlier request went, sealed where none can say.
      let sealed: Region | undefined;
      // Whether it may have landed: sent before, or its request went now. One
      // that failed before it went, as on reading its folder or keys, waits
      // as never sent, so a delete or move of it still folds into it (#1126).
      let sent = ids?.sent ?? false;
      try {
        await server.createPage({
          spaceId,
          parentId,
          title,
          ...(markdown && { markdown }),
          ...(extensions && { extensions }),
          pageId,
          revisionId,
          madeIn: (made) => void (region = made),
          sealedIn: async (to) => void (sealed = ids?.sent ? undefined : to),
          requestFailed: () => void (sent = true),
        });
      } catch (error) {
        if (!queue || !noAnswer(error)) throw error;
        try {
          const entry = await queue.newPage({
            spaceId,
            parentId,
            payload,
            pageId,
            revisionId,
            sent,
            ...(sealed && { madeIn: sealed }),
          });
          return { pageId, revisionId, version: entry.version, region: null };
        } catch (queued) {
          // An entry for the page already, which `newPage` never writes
          // over (#1089). Under IDs made just now, only one made from the
          // page the server made, as another window's edit of it: it's
          // there, in a region its lost answer never said. Under the
          // caller's, refused as `duplicate`, as above.
          const taken = queued instanceof ApiError && queued.code === 'duplicate';
          if (!taken || ids) throw queued;
        }
      }
      return { pageId, revisionId, version: null, region };
    },

    async newFolder({ spaceId, parentId, name, look, picture }) {
      const metadata = newFolderMetadata(name, look, picture);
      const folderId = newId(FolderId);
      const device = await onDevice(parentId);
      if (device) return (await device.newFolder({ spaceId, parentId, metadata, folderId })).id;
      try {
        await server.createFolder({ spaceId, parentId, folderId, metadata });
      } catch (error) {
        if (!queue || !noAnswer(error)) throw error;
        await queue.newFolder({ spaceId, parentId, metadata, folderId, tried: true });
      }
      return folderId;
    },

    async attach(page, file) {
      // First, as asking the server may find the app offline.
      if (isOnline()) await server.checkFileSize(file.bytes.length);
      const device = await onDevice(page.pageId);
      if (device) return device.attach(page, file);
      // Online, kept here too until a save naming it lands, in case that
      // save goes into the queue after all (#1048).
      return attachOnline(page, file);
    },

    async letGo(refs) {
      await queue?.sent(refs);
    },

    draft(page, { seen: opened, at: openedAt = null }) {
      // An entry gone since, when its change was sent, is made afresh by the next save into it.
      let seen = opened;
      // The version this view last saved into, opened or merged with: never
      // one `waitingHead` moved `seen` onto, which it didn't show (#1218).
      let shown = opened;
      // The changes this view showed, each from the first version known to be
      // of it to the last it showed, and when it was made, unless it went
      // before that was read. And the one `seen` is of.
      type Shown = { at: number | null; first: number; last: number };
      const changes: Shown[] = [];
      let change: Shown | null = null;
      const show = (version: number, at: number | null) => {
        change = { at, first: version, last: version };
        changes.push(change);
        shown = seen = version;
      };
      if (opened !== null) show(opened, openedAt);
      // Saved into the queue: into the change last seen, each version one
      // later than the one before, or else a new change, made by this save.
      const savedAs = async (version: number) => {
        const into = change && seen !== null && version === seen + 1 ? change : null;
        if (into) {
          into.last = version;
          if (!changes.includes(into)) changes.push(into);
          shown = seen = version;
          return;
        }
        show(version, null);
        const made = changes.at(-1)!;
        const entry = await queue?.entry(page.pageId).catch(() => null);
        if (entry?.kind === 'page' && entry.version === version) made.at = entry.at;
      };
      // What the person chose to save theirs on top of, for the next save into the queue.
      let onTop: RevisionId | null = null;
      let otherWindow = false;
      const lacksFirst = async (basedOn: RevisionId) =>
        (await queue?.firstLanded.lacks(page.pageId, basedOn, seen)) ?? false;
      // A save into the queue, as the draft view takes it: on its base, as
      // typed, its links worked out once it is sent. What shows the page
      // meanwhile, as the search index, goes by the picks sent with it
      // (#1301); the view's next save sends them again (`inUse`).
      const asTyped = (input: DraftSave): Written => ({
        revisionId: input.basedOn,
        repaired: false,
        region: input.basedOnRegion ?? input.tableRegion ?? OWNER_REGION,
        payload: input.linkChoices
          ? withLinkPicks(input.payload, input.linkChoices)
          : input.payload,
        inUse: input.payload,
        renamed: [],
        linksKept: true,
      });
      const entryOf = (input: DraftSave) => ({
        page,
        basedOn: input.basedOn,
        region: input.tableRegion ?? input.basedOnRegion ?? null,
        payload: input.payload,
        ...(input.linkChoices && { linkChoices: input.linkChoices }),
        ...(input.live !== undefined && { live: input.live }),
        ...(input.liveInDoubt !== undefined && { liveInDoubt: input.liveInDoubt }),
      });
      return {
        async save(input) {
          // A conflict with another window's change is the last save's only.
          otherWindow = false;
          const device = await onDevice(page.pageId);
          // Saved only in its region (`onlyThere`), it never waits here: the
          // queue seals a draft in the region its page is in when it goes.
          if (device && input.onlyThere) {
            throw isOnline()
              ? new ApiError(409, 'stale-head', 'This page has a change waiting on this device')
              : new ApiError(0, 'network', 'Offline: a save only for its region isn’t kept');
          }
          if (device) {
            try {
              await savedAs(
                await device.saveDraft({
                  ...entryOf(input),
                  seen,
                  onTop: onTop === input.basedOn,
                  ...(input.sent && input.revisionId && { revisionId: input.revisionId }),
                  ...(input.asBased && { asBased: true }),
                }),
              );
            } catch (error) {
              otherWindow = error instanceof ApiError && error.code === 'stale-head';
              throw error;
            }
            onTop = null;
            return asTyped(input);
          }
          // The server would take it on a page's first draft, whose ID says
          // nothing of the text another window typed before it was made (#1817).
          if (onTop !== input.basedOn && (await lacksFirst(input.basedOn))) {
            otherWindow = true;
            throw new ApiError(409, 'stale-head', 'This page was changed in another window');
          }
          const revisionId = input.revisionId ?? newId(RevisionId);
          const { attachments } = input.payload;
          const {
            live: _live,
            liveInDoubt: _inDoubt,
            revisionId: _given,
            sent: _sent,
            asBased: _asBased,
            ...save
          } = input;
          // Whether the save's own request went, so may have landed.
          let asked = false;
          // Why files didn't go up, where the request went without them.
          let refusedFiles: unknown = null;
          try {
            // Files the queue holds go up first, and are let go of once
            // saved: added while the page's changes went into the queue,
            // there only, or kept since they were uploaded, unless uploaded
            // just now.
            try {
              await queue?.upload(attachments, (blob) => server.uploadBlob(page, blob), {
                skipRecent: true,
              });
            } catch (error) {
              // A file refused as too large or the account full, as by a
              // server that takes no `hash` for bytes it has: the server may
              // have it, as one uploaded online, and a retry's earlier try
              // under its ID may have landed with it, which only the save's
              // own request can tell, as the queue's sending does. It goes
              // anyway; `missing-blob` says it didn't, and the file's
              // refusal is the caller's. So too where the files here can't
              // be listed or read for now (#1840): most are on the server
              // already, and the text needn't wait for one that may be.
              const goesAnyway =
                error instanceof QueueReadFailed ||
                (error instanceof ApiError && error.status === 413);
              if (!goesAnyway) throw error;
              refusedFiles = error;
            }
            asked = true;
            const written = await server.saveDraft({ page, ...save, revisionId });
            void queue?.sent(attachments).catch(() => {});
            return written;
          } catch (error) {
            if (refusedFiles && error instanceof ApiError && error.code === 'missing-blob') {
              throw refusedFiles;
            }
            // Landed under its ID before, as the caller takes it: its files are there.
            if (error instanceof ApiError && error.code === 'duplicate') {
              void queue?.sent(attachments).catch(() => {});
            }
            // A retry whose file was refused for now (too many requests, the
            // server failing) before it went: an earlier try under its ID may
            // have landed, which only sending it under that ID can tell, so
            // it waits here as sent under it. Any other refusal, as of the
            // session, the page or the file itself, is the caller's to show.
            const retry = !asked && input.sent === true && input.revisionId !== undefined;
            if (!queue || input.onlyThere) throw error;
            if (!noAnswer(error) && !(retry && refusedForNow(error))) throw error;
            try {
              // No answer to a file before it: this try never went, and waits
              // here as one made offline, on its own base, never moved onto a
              // change that landed meanwhile (`asBased`), unless an earlier
              // try under its ID may have (`sent`). Else as sent under its ID.
              await savedAs(
                asked || (input.sent && input.revisionId)
                  ? await queue.lost({ ...entryOf(input), revisionId })
                  : await queue.saveDraft({
                      ...entryOf(input),
                      seen,
                      onTop: onTop === input.basedOn,
                      asBased: true,
                    }),
              );
            } catch (lost) {
              // Another tab or window's change went in meanwhile: theirs, to merge with.
              otherWindow = lost instanceof ApiError && lost.code === 'stale-head';
              throw lost;
            }
            return asTyped(input);
          }
        },
        async keep({ basedOn, region, payload, live, liveInDoubt, served, stopped, linkChoices }) {
          if (!queue) throw new Error('This device keeps no changes');
          // As any save into it: one another tab or window saved into since is theirs (`stale-head`).
          const version = await queue.saveDraft({
            page,
            basedOn,
            region,
            payload,
            seen,
            onTop: true,
            live,
            ...(liveInDoubt !== undefined && { liveInDoubt }),
            liveServed: served ?? [],
            ...(stopped !== undefined && { stopped }),
            ...(linkChoices && { linkChoices }),
          });
          await savedAs(version);
          return version;
        },
        attach: async (file, options) => {
          if (!options?.server) return writer.attach(page, file);
          await server.checkFileSize(file.bytes.length);
          return attachOnline(page, file);
        },
        entryNow: async () => (queue ? queue.entryNow(page.pageId) : null),
        joinEntry: async () =>
          queue ? queue.joinEntry(page.pageId) : { entry: null, publishTry: false },
        inDoubt: async (entry) => (queue ? queue.inDoubt(entry) : false),
        servedOf: async (entry) => (queue ? queue.typedLive.servedOf(entry) : []),
        markPutIn: async (version, live) => {
          await queue?.markPutIn(page.pageId, version, live);
        },
        lacksFirst,
        seen: () => seen,
        shown: () => shown,
        showed({ version, at }) {
          const its = changes.filter((each) =>
            each.at === null || at === undefined ? version >= each.first : each.at === at,
          );
          if (its.some((each) => version <= each.last)) return 'held';
          return its.some((each) => each.at !== null && each.at === at) ? 'older' : 'none';
        },
        withdraw: async (version) => (queue ? queue.withdraw(page.pageId, version) : false),
        onTopOf(revisionId) {
          onTop = revisionId;
        },
        async waitingHead() {
          otherWindow = false;
          const entry = await queue?.entry(page.pageId);
          if (entry?.kind !== 'page' || entry.failure) return null;
          seen = entry.version;
          // Shown only once a save goes over it, which it then is part of.
          change = { at: entry.at, first: entry.version, last: entry.version };
          return entry.basedOn ?? entry.newPage?.revisionId ?? null;
        },
        async waitingChange() {
          const entry = await queue?.entry(page.pageId);
          if (entry?.kind !== 'page') return null;
          const head = entry.basedOn ?? entry.newPage?.revisionId ?? null;
          const { version, at, payload, picks, live = null } = entry;
          return { version, at, head, payload, picks, live };
        },
        mergedWith(version, at) {
          show(version, at);
          // What an earlier choice was to go on top of, which the change may have moved past.
          onTop = null;
          otherWindow = false;
        },
        conflictWithDevice: () => otherWindow,
      };
    },

    async renameFolder({ spaceId, folderId, current, changes }) {
      const device = await onDevice(folderId);
      const image = changes.extensions?.[ICON_NAMESPACE] !== undefined;
      if (device) {
        if (image) throw new Error('A folder’s image is changed online only');
        await device.rename({ spaceId, folderId, current, changes });
        return 'waiting';
      }
      const metadataRevisionId = newId(MetadataRevisionId);
      const subject = { kind: 'folder' as const, folderId };
      try {
        await server.updateMetadata({ spaceId, subject, current, changes, metadataRevisionId });
        return 'saved';
      } catch (error) {
        // An image is never kept in the queue: the person tries again online.
        if (!queue || !noAnswer(error) || image) throw error;
        await queue.rename({ spaceId, folderId, current, changes, metadataRevisionId });
        return 'waiting';
      }
    },

    async deleteNode({ spaceId, nodeId, node, name, dropChanges = false, mayDrop = true }) {
      // Never taken as none where it can't be read, before anything goes (#1600).
      const waiting = (await queue?.waitingNow(nodeId)) ?? [];
      const own = dropChanges ? waiting.find((entry) => entry.kind === 'page') : undefined;
      // A folder's goes after the moves waiting, which may take something out of
      // it, and the text, which may be of a page in it (#1997).
      const after = async () =>
        waiting.length > 0 || (node === 'folder' && !!(await queue?.goesBeforeFolder(spaceId)));
      if (queue && (!isOnline() || (await after()))) {
        // With changes to drop too: both in one change there, never one alone (#1617).
        const drop = own?.kind === 'page' && !own.newPage ? { dropDraft: own.version } : {};
        return queue.delete({ spaceId, id: nodeId, node, name, mayDrop, ...drop });
      }
      try {
        await server.deleteNode({ spaceId, nodeId });
        return 'trashed';
      } catch (error) {
        if (!queue || !noAnswer(error)) throw error;
        return queue.delete({ spaceId, id: nodeId, node, name, tried: true, mayDrop });
      }
    },

    async moveNode({ spaceId, nodeId, node, name, parentId, position }) {
      if (!queue) throw new Error('This device keeps no changes');
      await queue.move({
        spaceId,
        id: nodeId,
        node,
        name,
        parentId,
        ...(position !== undefined && { position }),
      });
    },

    async publish(input) {
      if (!queue) throw new Error('This device keeps no changes');
      await queue.publish(input);
    },

    async order(input) {
      if (!queue) throw new Error('This device keeps no changes');
      await queue.order(input);
    },
  };
  return writer;
}
