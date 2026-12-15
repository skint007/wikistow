import {
  CryptoError,
  linkablePages,
  linkKey,
  mayReferOtherPages,
  PageId,
  type ClientContext,
  pageOperations,
  type PagePayload,
  type PayloadChanges,
  type QuoteText,
  type Region,
  type RevisionId,
} from '@wikistow/client';
import { RevisionId as RevisionIdSchema } from '@wikistow/contracts';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { flushSync } from 'react-dom';
import { Paperclip, Trash2 } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import { Name, plainText } from '@/components/name';
import { Button, uploadButtonClass } from '@/components/ui/button';
import { notCredential } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { runCommand } from '../commands/command';
import { createPage } from '../commands/page-commands';
import { requirementsHere } from '../commands/ui-commands';
import { usePageIndex } from '../data/page-index';
import { contentChanged } from '../data/content-changed';
import { revisionQuery, treeQuery } from '../data/queries';
import { errorMessage, stopMessage } from '../errors';
import { decryptedQuery } from './attachments';
import { LinkChooser } from './editor/link-chooser';
import { candidatesFor, linkHeadings } from './editor/link-model';
import { PageEditor } from './editor/page-editor';
import { otherPages, type OtherPages } from './other-pages';
import { QueryTable } from './query-table';
import type { PropertyKeys } from './properties-box';
import { useMovedLinks } from './moved-links';
import { readHeadings } from './page-reader';
import type { AttachmentAssist, EditorSurfaceHandle, LinkAssist } from './editor/surface';
import { useDraftSession, type Queued } from './use-draft-session';
import type { DraftSession, DraftSnapshot, LivePublish } from './draft-session';
import { useLiveSource } from './live/use-live-source';
import { LiveNotes, useReviewing } from './live/live-notes';
import { peopleQuery } from '../sharing/people';
import { MergeView } from './merge/merge-view';
import { openOnlineMerge, openWindowMerge, type OpenedMerge } from './merge/open-merge';
import { useNotKept } from '../data/connection';
import { pageChange, queueQuery } from '../data/offline-changes';
import { useAvailability } from '../shell/availability';
import type { Passages } from '../comments/passages';
import { ErrorLine } from '@/components/use-action';
import { bytes } from '../lib/format';
import type { TFunction } from 'i18next';
import { useT } from '../i18n';

export type DraftEditorHandle = {
  /** Whether the draft is in the page's live session now: its saves and publishes go to the server. */
  live(): boolean;
  /**
   * In a live session, press **Publish**: what the editor shows now is what
   * the function returned publishes (ADR 0015 decision 5); null outside one.
   */
  pressLive(): LivePublish | null;
  /**
   * Save anything not yet saved, after a file still uploading is added.
   * Throws if it can't be, so callers don't move on.
   */
  flush(): Promise<void>;
  /**
   * Save, and leave the page's live session, before a version is restored:
   * the restore is saved from outside the session, and the draft view opens
   * again on it, joining a new one (ADR 0015 step 6).
   */
  beforeRestore(): Promise<void>;
  /**
   * Restore a version through the page's live session, as this person's
   * change (ADR 0015 decision 8); false when this draft isn't in one, or it
   * didn't go in, and the restore goes as before.
   */
  restoreLive(write: Parameters<DraftSession['restoreLive']>[0]): Promise<boolean>;
  /** Change the draft from outside the editor, as the cover pickers do, given the draft as it is now. */
  revise(changes: (current: PagePayload) => PayloadChanges): void;
  /**
   * In a live session, a change made on the older draft `base`, merged
   * from it into the page as it is now; false where it overlaps, or the
   * draft isn't in a session.
   */
  reviseFrom(base: string, changes: PayloadChanges): Promise<boolean>;
  /** Work saves and leaving wait for, as for a file uploading: a banner image, say. */
  track(work: Promise<unknown>): void;
  /**
   * Throw `PageTooLarge` if the draft, with `changes` if given, is too large
   * to save: before uploading a file for it, or making a change from outside.
   */
  checkSize(changes?: PayloadChanges): void;
  /** The draft revision everything shown is saved in, or null while some of it isn't. */
  saved(): RevisionId | null;
  /**
   * Whether anyone else is in the page's live session now, as its
   * participant last verified, read as asked rather than as last drawn;
   * false outside a session, and null while its stream is down, when the
   * list may be stale.
   */
  othersLive(): boolean | null;
  /** The draft's Markdown as the editor has it now, saved or not, an edit not yet reported included. */
  markdown(): string;
  /** The title as the editor shows it now, saved or not. */
  title(): string;
  /** What is selected where the cursor is, as Markdown, or `''` (a plugin's `selection`). */
  selection(): string;
  /** Put `markdown` in at the cursor as the person's edit (a plugin's `insert`). */
  insert(markdown: string): void;
  /** Its text, for comments on passages, while the editor is there. */
  passages(): Passages | null;
};

const NONE: readonly string[] = [];

/**
 * Why a save failed, in this app's words where it has them, and whether
 * trying again can help. A stop it explains (`stopMessage`) comes back the
 * same while the server sends the same, unless a key was since sealed for
 * this app or an owner accepted.
 */
function saveFailure(t: TFunction<'editor'>, error: unknown) {
  const stopped = stopMessage(error);
  if (stopped === undefined) return { message: t('draft.saveFailed'), retry: true };
  const retry =
    error instanceof CryptoError &&
    (error.code === 'missing-key' || error.code === 'unaccepted-owner');
  return { message: t('draft.saveFailedWhy', { why: stopped }), retry };
}

/**
 * The draft view: a title and the page's Markdown, its body in the source
 * or visual editor and its frontmatter in Properties, with its
 * attachments, saved by a `DraftSession` as the person types.
 */
export function DraftEditor({
  ctx,
  page,
  base,
  head,
  payload,
  region,
  queued = null,
  own = [],
  onReload,
  onMerged,
  hiddenAttachments = NONE,
  toolbar,
  onComment,
  ref,
}: {
  ctx: ClientContext;
  page: pageOperations.PageRef;
  /** The draft revision `payload` came from. */
  base: RevisionId;
  /** The page's draft head as last loaded, to notice saves made elsewhere. */
  head: RevisionId | null;
  payload: PagePayload;
  /** The region `payload` was opened in, which its link table was worked out for. */
  region: Region;
  /** The change waiting on this device that `payload` is, if any (`useDraftSession`). */
  queued?: Queued | null;
  /** Tries the queue holds for the page's draft, this view's own (`useDraftSession`, #1226). */
  own?: readonly RevisionId[];
  /**
   * Throw away local edits and load the draft as it is now. `keepQueued`
   * when theirs is a change another window saved on this device. `seen` is
   * the version of the change waiting here this view last saved into,
   * opened or merged with (`DraftWriter.shown`), if any: only that one goes (#1218).
   */
  onReload: (options: { keepQueued: boolean; seen: number | null }) => void;
  /** A merge was saved: the draft is `payload` now, its banner and icon included. */
  onMerged?: (payload: PagePayload) => void;
  /** Attachments kept out of the list because something else manages them (the banner, the icon). */
  hiddenAttachments?: readonly string[];
  /** Plugins' buttons for the editor's format toolbar (`editor.toolbar`). */
  toolbar?: ReactNode;
  /** Comment on the selection in the visual editor, where the page takes comments on passages. */
  onComment?: ((quote: QuoteText) => Promise<void>) | null | undefined;
  ref?: Ref<DraftEditorHandle>;
}) {
  const { t } = useT('editor');
  const surface = useRef<EditorSurfaceHandle>(null);
  const { session, snapshot, conflictWithDevice, shown } = useDraftSession({
    ctx,
    page,
    base,
    head,
    payload,
    region,
    queued,
    own,
    surface,
  });
  // Saved into this device's queue, not yet on the server (ADR 0009, decision 7).
  const onDevice = useAvailability().waiting(page.pageId) !== 'none';
  // The page's draft change among them: the person's own text, saved there.
  const { data: entries } = useQuery(queueQuery(ctx));
  const draftWaiting = pageChange(entries, page.pageId) !== null;
  const links = useLinkAssist({ ctx, page, table: snapshot.links, session });
  const live = useLiveSource(ctx, page.pageId, session, snapshot.live);
  const propertyKeys = usePropertyKeys(ctx, page);
  const others = useOtherPages(ctx, page, links.assist, snapshot.markdown);
  const { pages } = links.assist;
  // A query block's result, under its code in the visual editor.
  const queryTable = useCallback(
    (source: string) => (
      <QueryTable
        source={source}
        scope={{ ctx, spaceId: page.spaceId, pages, editor: true }}
        failed={(error) => (
          <p role="note" className="query-table-error text-xs text-muted-foreground">
            {error}
          </p>
        )}
      />
    ),
    [ctx, page.spaceId, pages],
  );
  const markdown = useRef(snapshot.markdown);
  const title = useRef(snapshot.title);
  useLayoutEffect(() => {
    markdown.current = snapshot.markdown;
    title.current = snapshot.title;
  });
  const queryClient = useQueryClient();
  const listed = useMemo(
    () => snapshot.attachments.filter((a) => !hiddenAttachments.includes(a.id)),
    [snapshot.attachments, hiddenAttachments],
  );
  const attachments = useMemo<AttachmentAssist>(
    () => ({
      list: snapshot.attachments,
      listed,
      url: (ref) =>
        queryClient
          .fetchQuery(decryptedQuery({ ctx, page, audience: 'draft' }, ref))
          .catch(() => null),
    }),
    [ctx, page, queryClient, snapshot.attachments, listed],
  );

  useImperativeHandle(
    ref,
    () => ({
      live: () => session.participant !== null,
      pressLive: () => session.pressLive(),
      flush: () => session.saveOrThrow(),
      beforeRestore: async () => {
        await session.leaveLive();
        await session.saveOrThrow();
      },
      restoreLive: (write) => session.restoreLive(write),
      revise: (changes) => session.revise(changes),
      reviseFrom: async (base, changes) => {
        if (!session.participant) return false;
        const parsed = RevisionIdSchema.safeParse(base);
        if (!parsed.success) return false;
        const opened = await pageOperations
          .openRevisionOf(ctx, page, 'draft', parsed.data)
          .catch(() => null);
        if (opened?.opened.kind !== 'current') return false;
        return session.reviseFrom(opened.opened.payload, changes);
      },
      track: (work) => session.track(work),
      checkSize: (changes) => session.checkSize(changes),
      saved: () => session.savedRevision(),
      othersLive: () => {
        const status = session.participant?.status();
        if (!status) return false;
        return status.connected ? status.people.length > 0 : null;
      },
      markdown: () => surface.current?.read() ?? markdown.current,
      title: () => title.current,
      selection: () => surface.current?.selection?.() ?? '',
      insert: (text) => surface.current?.insert?.(text),
      passages: () => surface.current?.passages ?? null,
    }),
    [session],
  );

  const failed = snapshot.status === 'error' ? saveFailure(t, snapshot.saveError) : null;
  const merging = useMerging(ctx, page, session, conflictWithDevice);
  // Merge… when there is something of the person's to merge (ADR 0013,
  // decision 1): unsaved text, or text saved into the page's draft change
  // waiting on this device. Not a move or publish waiting, which holds none.
  const mine = session.hasUnsaved() || draftWaiting;
  const canMerge = snapshot.status === 'conflict' && mine;
  const merge = merging.state?.status === 'ready' ? merging.state.opened : null;
  const reviewing = useReviewing(session);
  const review = reviewing.state?.status === 'ready' ? reviewing.state : null;
  const mergeButton = useRef<HTMLButtonElement>(null);
  // Once the conflict is resolved another way, a merge that failed is forgotten.
  const { cancel: forgetMerge } = merging;
  const conflict = snapshot.status === 'conflict';
  useEffect(() => {
    if (!conflict) forgetMerge();
  }, [conflict, forgetMerge]);

  return (
    <div className="flex flex-1 flex-col gap-4">
      {merge && (
        <MergeView
          key={merge.over.kind === 'draft' ? merge.over.revisionId : merge.over.version}
          merge={merge.merge}
          theirs={merge.theirs}
          pictures={{ ctx, page, attachments: merge.attachments }}
          onCancel={() => {
            flushSync(merging.cancel);
            mergeButton.current?.focus();
          }}
          onSave={(payload) => {
            merging.cancel();
            onMerged?.(payload);
            void session.saveMerged(merge.over, payload);
          }}
        />
      )}
      {review && (
        <MergeView
          key={review.opened.revision}
          merge={review.merge}
          theirs={review.theirs}
          pictures={{
            ctx,
            page,
            attachments: [...review.opened.ours.attachments, ...review.opened.theirs.attachments],
          }}
          onCancel={reviewing.cancel}
          onSave={() => {}}
          review={{ onApply: reviewing.apply }}
        />
      )}
      {merging.state?.status === 'loading' && (
        <p role="status" className="text-sm text-muted-foreground">
          {t('draft.merging')}
        </p>
      )}
      {/* Kept on screen while merging, so the person's text stays as it is. */}
      <div
        className={cn(
          'flex flex-1 flex-col gap-4',
          ((merging.state?.status !== 'failed' && merging.state) || review) && 'hidden',
        )}
      >
        {/* Until it saves, or someone else's save stops it saving. */}
        {snapshot.tooLarge !== null && snapshot.status !== 'conflict' && (
          <p
            role="alert"
            className="rounded-control bg-status-draft p-3 text-sm text-status-draft-foreground"
          >
            {t('draft.tooLarge', { why: snapshot.tooLarge() })}
          </p>
        )}
        {(snapshot.status === 'conflict' || snapshot.status === 'error') && (
          <div
            role="alert"
            className="grid gap-3 rounded-control bg-status-draft p-3 text-sm text-status-draft-foreground"
          >
            <p>
              {failed
                ? failed.message
                : conflictWithDevice()
                  ? t('draft.conflictDevice')
                  : mine
                    ? t('draft.conflictMine')
                    : t('draft.conflictNewer')}
            </p>
            {merging.state?.status === 'failed' && <p>{merging.state.message}</p>}
            {snapshot.status === 'conflict' ? (
              <div className="flex flex-wrap gap-2">
                {canMerge && (
                  <Button ref={mergeButton} size="sm" onClick={merging.start}>
                    {t('draft.merge')}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant={canMerge ? 'outline' : 'default'}
                  onClick={() => void session.saveMineOnTop()}
                >
                  {t('draft.saveMine')}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => onReload({ keepQueued: conflictWithDevice(), seen: shown() })}
                >
                  {t('draft.discardMine')}
                </Button>
              </div>
            ) : (
              failed?.retry && (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => void session.retry()}>
                    {t('draft.tryAgain')}
                  </Button>
                </div>
              )
            )}
          </div>
        )}
        <label className="sr-only" htmlFor="page-title">
          {t('draft.title')}
        </label>
        <input
          id="page-title"
          value={snapshot.title}
          onChange={(event) => session.setTitle(event.target.value)}
          placeholder={t('draft.untitled')}
          {...notCredential}
          className="w-full bg-transparent text-[32px] leading-tight font-extrabold outline-none placeholder:text-muted-foreground"
        />
        <PageEditor
          ref={surface}
          initial={snapshot.markdown}
          onChange={(markdown) => session.edit(markdown)}
          onEditing={() => session.editing()}
          links={links.assist}
          attachments={attachments}
          page={page}
          propertyKeys={propertyKeys}
          otherPages={others}
          queryTable={queryTable}
          toolbar={toolbar}
          onComment={onComment}
          live={live}
          onFiles={(files, place) => session.attach(files, (made) => place(made.join('\n')))}
          status={
            <span role="status" aria-live="polite">
              {snapshot.status === 'saved' && onDevice
                ? t('draft.status.onDevice')
                : t(`draft.status.${snapshot.status}`)}
            </span>
          }
        />
        <LiveNote ctx={ctx} live={snapshot.live} />
        {snapshot.liveNotice && (
          <p role="status" className="text-sm text-muted-foreground">
            {snapshot.liveNotice()}
          </p>
        )}
        <LiveNotes
          ctx={ctx}
          notes={snapshot.live?.kind === 'live' ? snapshot.live.status.notes : []}
          busy={reviewing.state?.status === 'opening' ? reviewing.state.revision : null}
          onReview={reviewing.start}
          onDismiss={(note) => session.dismissNote(note.revision)}
        />
        {reviewing.state?.status === 'message' && (
          <p role="status" className="text-sm text-muted-foreground">
            {t(`live.notes.${reviewing.state.text}`)}
          </p>
        )}
        <ErrorLine error={links.error} />
        <LinkChooser {...links.chooser} />
        <section aria-label={t('draft.attachments')} className="grid gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-bold">{t('draft.attachments')}</h2>
            <label className={cn(uploadButtonClass, 'ml-auto')}>
              <Paperclip className="size-4" strokeWidth={1.75} />
              {snapshot.uploading ? t('draft.encrypting') : t('draft.attach')}
              <input
                type="file"
                multiple
                className="sr-only"
                disabled={snapshot.uploading}
                onChange={(event) => {
                  void session.attach(Array.from(event.target.files ?? []));
                  event.target.value = '';
                }}
              />
            </label>
          </div>
          <ErrorLine error={snapshot.uploadError?.() ?? null} />
          {listed.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('draft.noAttachments')}</p>
          ) : (
            <ul className="grid gap-1">
              {listed.map((attachment) => (
                <li
                  key={attachment.id}
                  className="flex items-center gap-2 rounded-row bg-muted px-3 py-1.5 text-sm"
                >
                  <span className="min-w-0 flex-1 truncate">
                    <Name>{attachment.name}</Name>
                  </span>
                  <span className="text-xs text-muted-foreground">{bytes(attachment.size)}</span>
                  <button
                    type="button"
                    aria-label={t('draft.remove', { name: plainText(attachment.name) })}
                    onClick={() => session.removeAttachment(attachment.id)}
                    className="rounded-row p-1 text-muted-foreground hover:tint active:tint-strong"
                  >
                    <Trash2 className="size-4" strokeWidth={1.75} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

/** What the draft view says of its live session, when there is something to say. */
function LiveNote({ ctx, live }: { ctx: ClientContext; live: DraftSnapshot['live'] }) {
  const { t } = useT('editor');
  const status = live?.kind === 'live' ? live.status : null;
  const failing = status?.failing ?? null;
  const saver = status?.saver;
  const ids = [failing?.id, typeof saver === 'string' && saver !== 'me' ? saver : undefined].filter(
    (id): id is NonNullable<typeof id> => id !== undefined,
  );
  const { data: named } = useQuery({ ...peopleQuery(ctx, ids), enabled: ids.length > 0 });
  const nameOf = (id: string) => named?.get(id)?.name ?? t('live.someone');
  let text: string | null = null;
  if (live?.kind === 'left') text = t('live.left', { why: live.why() });
  else if (live?.kind === 'not-joined' && live.why.kind === 'update-app') {
    text = t('live.updateApp');
  } else if (failing && status) {
    // Said in this app's words, never the reason as sent (section 5.10, **`presence`**).
    const whose = failing.id === ctx.identity.public.id ? 'mine' : 'theirs';
    const instead = saver === 'me' ? 'me' : saver ? 'other' : 'none';
    text = t(`live.failing.${whose}.${instead}`, {
      name: nameOf(failing.id),
      saver: saver && saver !== 'me' ? nameOf(saver) : '',
    });
  }
  if (!text) return null;
  return (
    <p role="note" className="rounded-control bg-muted px-3 py-2 text-sm">
      {text}
    </p>
  );
}

type Merging =
  | { status: 'loading' }
  | { status: 'failed'; message: string }
  | { status: 'ready'; opened: OpenedMerge };

/** The merge the person opened from the conflict prompt, while it loads and shows. */
function useMerging(
  ctx: ClientContext,
  page: pageOperations.PageRef,
  session: ReturnType<typeof useDraftSession>['session'],
  /** Whether theirs is a change another window saved on this device. */
  conflictWithDevice: () => boolean,
) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<Merging | null>(null);
  // Each opening, so one cancelled while it loads shows nothing.
  const opening = useRef(0);
  const start = useCallback(() => {
    const mine = ++opening.current;
    const set = (next: Merging) => opening.current === mine && setState(next);
    setState({ status: 'loading' });
    (conflictWithDevice()
      ? openWindowMerge(ctx, page, session, queryClient)
      : openOnlineMerge(ctx, page, session, queryClient)
    ).then(
      (opened) => set({ status: 'ready', opened }),
      (error: unknown) => set({ status: 'failed', message: errorMessage(error) }),
    );
  }, [ctx, page, session, queryClient, conflictWithDevice]);
  const cancel = useCallback(() => {
    opening.current++;
    setState(null);
  }, []);
  return { state, start, cancel };
}

// Long enough for a slow tree to load; after it, the link just stays
// unresolved, as if the page had been made elsewhere.
const PICK_WAIT_MS = 60_000;

/**
 * Tries `pick` on each cache change until it holds. A draft save landing
 * while the tree reloads cancels that reload, and the tree it fetches next
 * is the first to list a page just made.
 */
function pickWhenListed(queryClient: QueryClient, pick: () => boolean) {
  const cache = queryClient.getQueryCache();
  const stop = () => {
    unsubscribe();
    clearTimeout(timer);
  };
  const unsubscribe = cache.subscribe((event) => {
    if (event.type === 'updated' && pick()) stop();
  });
  const timer = setTimeout(stop, PICK_WAIT_MS);
}

/**
 * The keys the pages in this page's folder use, from the search index,
 * which is built only once Add property asks for them.
 */
function usePropertyKeys(ctx: ClientContext, page: pageOperations.PageRef): PropertyKeys {
  const [wanted, setWanted] = useState(false);
  const { data: tree } = useQuery(treeQuery(ctx, page.spaceId));
  const { index } = usePageIndex(ctx, { enabled: wanted });
  const parentId = tree?.pages.find((p) => p.id === page.pageId)?.parentId;
  const keys = useMemo(
    () =>
      parentId === undefined
        ? undefined
        : index?.keys({ spaceId: page.spaceId, folderId: parentId }),
    [index, page.spaceId, parentId],
  );
  const load = useCallback(() => setWanted(true), []);
  return useMemo(() => ({ keys, load }), [keys, load]);
}

/**
 * The other pages the draft's references name (`` `=[[Page]].key` ``), from
 * the search index, which is built only once the draft has one, or one is
 * being typed. A reference to this page shows its saved draft's values.
 */
function useOtherPages(
  ctx: ClientContext,
  page: pageOperations.PageRef,
  assist: LinkAssist,
  markdown: string,
): OtherPages | null {
  const wanted = mayReferOtherPages(markdown);
  const { index } = usePageIndex(ctx, { enabled: wanted });
  const { pages, table } = assist;
  return useMemo(
    () =>
      wanted
        ? otherPages(index, {
            spaceId: page.spaceId,
            selfId: page.pageId,
            pages,
            links: table,
            editor: true,
          })
        : null,
    [wanted, index, page.spaceId, page.pageId, pages, table],
  );
}

/**
 * Wikilink help for the editor, from the space's tree on screen: the pages
 * to link to, their headings, making a missing page, and the chooser for a
 * link several pages have the title of.
 */
function useLinkAssist({
  ctx,
  page,
  table,
  session,
}: {
  ctx: ClientContext;
  page: pageOperations.PageRef;
  table: ReadonlyMap<string, string>;
  session: ReturnType<typeof useDraftSession>['session'];
}) {
  const queryClient = useQueryClient();
  const { data: tree } = useQuery(treeQuery(ctx, page.spaceId));
  const pages = useMemo(() => (tree ? linkablePages(tree) : null), [tree]);
  const [choosing, setChoosing] = useState<{ key: string; target: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { t } = useT('editor');
  // Offline, a page is made on this device, but not for a missing link
  // while some of the space's pages aren't kept: it may name one of them
  // (ADR 0009, decision 4).
  const notKept = useNotKept(ctx, page.spaceId);
  const unsure = notKept !== undefined && notKept.size > 0;
  const moved = useMovedLinks(ctx, page, pages, table);

  const assist = useMemo<LinkAssist>(() => {
    const parentId = tree?.pages.find((p) => p.id === page.pageId)?.parentId ?? null;
    return {
      pages,
      targets: () => session.linkTargets(),
      selfId: page.pageId,
      table,
      moved,
      ownHeadings: async (markdown) => linkHeadings(await readHeadings(markdown)),
      async headings(pageId) {
        const entry = tree?.pages.find((p) => p.id === pageId);
        const head = entry?.draftHead ?? entry?.publishedHead;
        if (!entry || !head) return [];
        const audience = entry.draftHead ? 'draft' : 'published';
        try {
          const target = { spaceId: page.spaceId, pageId: entry.id };
          const { opened } = await queryClient.fetchQuery(
            revisionQuery(ctx, target, audience, head),
          );
          return opened.kind === 'current'
            ? linkHeadings(await readHeadings(opened.payload.markdown))
            : [];
        } catch {
          return [];
        }
      },
      // Not at the top of a space whose own name failed its checks: nothing
      // can be made there.
      create:
        unsure || (parentId === null && !tree?.space?.metadata)
          ? null
          : (title) => {
              setError(null);
              runCommand(
                createPage,
                { spaceId: page.spaceId, parentId, title },
                {
                  ctx,
                  satisfies: requirementsHere({ editor: true }),
                  // Once the tree lists the new page, the link just written means
                  // it, even where a page this draft can't name has the same title.
                  onCreated: async (pageId) => {
                    const pick = () => session.chooseLink(linkKey({ target: title }), pageId);
                    await contentChanged(queryClient, ctx, { spaceId: page.spaceId });
                    if (!pick()) pickWhenListed(queryClient, pick);
                  },
                },
              ).catch((caught: unknown) =>
                setError(t('links.notCreated', { title, error: errorMessage(caught) })),
              );
            },
      pick: (key, pageId) => void session.chooseLink(key, PageId.parse(pageId)),
      choose: setChoosing,
    };
  }, [ctx, page, pages, queryClient, session, table, tree, unsure, moved, t]);

  const scope = { pages: pages ?? [], selfId: page.pageId };
  const chooser = {
    link: choosing,
    candidates: choosing ? candidatesFor(choosing.target, scope) : [],
    chosen: choosing ? (table.get(choosing.key) ?? null) : null,
    allowed: choosing ? session.linkTargets() : null,
    onPick: (pageId: string) => {
      if (choosing) session.chooseLink(choosing.key, PageId.parse(pageId));
      setChoosing(null);
    },
    onOpenChange: (open: boolean) => {
      if (!open) setChoosing(null);
    },
  };
  return { assist, chooser, error };
}
