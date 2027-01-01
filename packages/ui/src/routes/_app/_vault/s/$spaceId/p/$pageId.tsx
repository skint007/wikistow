import {
  bannerAttachment,
  CommentId,
  coverOf,
  linkablePages,
  linkTableOf,
  OWNER_REGION,
  pageOperations,
  PageId,
  publicationOperations,
  revisePayload,
  RevisionId,
  type FolderId,
  type OpenedPayload,
  type PagePayload,
  type queueOperations,
  type QuoteText,
  type Region,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate, useRouter } from '@tanstack/react-router';
import { Check, Globe, Image, MoreHorizontal, Pencil, Share, Undo2, Unlink } from 'lucide-react';
import { useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { Trans } from 'react-i18next';
import { z } from 'zod';
import { Name } from '@/components/name';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverAnchor, PopoverContent, useReturnFocus } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { runCommand } from '../../../../../../commands/command';
import {
  changeBanner,
  changeEmoji,
  expandEditor,
  editPage,
  findOnPage,
  finishEditing,
  openComments,
  publishPage,
  requirementsHere,
} from '../../../../../../commands/ui-commands';
import {
  detachPage,
  moveNode,
  copyNode,
  publishElsewhere,
  unpublishPage,
} from '../../../../../../commands/page-commands';
import type { PaletteEntry } from '../../../../../../commands/palette';
import { usePaletteEntries } from '../../../../../../commands/palette-entries';
import { usePluginPaletteEntries } from '../../../../../../commands/plugin-palette';
import { AgentName, agentPersonName } from '../../../../../../agents/agent-name';
import {
  AssistantButton,
  useChatColumn,
  useChatPage,
  useWide,
} from '../../../../../../ai/chat-column';
import { CommentsButton, useCommentsPage } from '../../../../../../comments/button';
import {
  PassageButton,
  PassageUnderlines,
  usePassages,
} from '../../../../../../comments/passage-button';
import { QUOTE_ROOT, readerPassages, type Passages } from '../../../../../../comments/passages';
import { useCommentsColumn } from '../../../../../../comments/panel';
import { commentsStore, unsentKey } from '../../../../../../comments/store';
import { ago } from '../../../../../../agents/model';
import {
  historyQuery,
  pageQuery,
  publicLinksQuery,
  publishedCopiesQuery,
  treeQuery,
} from '../../../../../../data/queries';
import { BesideNote } from '../../../../../../daily/beside';
import { contentChanged } from '../../../../../../data/content-changed';
import { pageGone, useOpenPageFollows } from '../../../../../../data/tree-changes';
import { useNotKept } from '../../../../../../data/connection';
import { keepEveryPage, pageOpened } from '../../../../../../data/keeper';
import { keptStore } from '../../../../../../data/kept-store';
import { useDeviceSwitch } from '../../../../../../shell/device-switch';
import { PLAIN } from '../../../../../../vault/store';
import { errorMessage, pageOpenMessage } from '../../../../../../errors';
import { useT } from '../../../../../../i18n';
import { decryptedQuery } from '../../../../../../page/attachments';
import { PageFind } from '../../../../../../page/find/find-bar';
import { pageText } from '../../../../../../page/find/page-text';
import { BannerPicker } from '../../../../../../page/cover/banner-picker';
import { bodyTop, CoverBand, PageBadge } from '../../../../../../page/cover/cover-band';
import { EmojiPicker } from '../../../../../../page/cover/emoji-picker';
import { useCoverEditor } from '../../../../../../page/cover/use-cover-editor';
import { DraftEditor, type DraftEditorHandle } from '../../../../../../page/draft-editor';
import type { Queued } from '../../../../../../page/use-draft-session';
import type { LivePublish } from '../../../../../../page/draft-session';
import { DetachDialog } from '../../../../../../page/detach-dialog';
import { Markdown } from '../../../../../../page/markdown';
import { DeletePageDialog } from '../../../../../../page/delete-dialog';
import { MoveDialog } from '../../../../../../page/move-dialog';
import { readWikilinks } from '../../../../../../page/page-reader';
import { usePlaceKept, useSelectionKept } from '../../../../../../page/keep-selection';
import {
  PublicLinkDialog,
  PublishWithLinkDialog,
  usePublicLink,
} from '../../../../../../page/public-link';
import { PublishDialog } from '../../../../../../page/publish-dialog';
import {
  ReadingChanges,
  ReadingNotices,
  publishedHere,
  useReadingQueue,
} from '../../../../../../page/reading-changes';
import {
  applyChanges,
  madeIn,
  onlyTicked,
  pageFlushing,
  readingRights,
  ShownBodies,
  type ReadingChange,
  type ReadingQueue,
} from '../../../../../../page/reading-changes-model';
import { PublishedCopiesDialog } from '../../../../../../page/published-copies';
import { LinkedFrom } from '../../../../../../page/linked-from';
import { TableOfContents, useHeadings } from '../../../../../../page/table-of-contents';
import { UnpublishDialog } from '../../../../../../page/unpublish-dialog';
import { DiscardDialog } from '../../../../../../page/discard-dialog';
import type { LiveWrite } from '../../../../../../page/restore-draft';
import {
  isUnpublishedCopy,
  pageViewModel,
  showsDraftChanges,
  type Pill,
} from '../../../../../../page/view-model';
import { PageCard, PageColumns, PageToolbar } from '../../../../../../page/page-layout';
import { LivePeople, useEditingToo } from '../../../../../../page/live/live-people';
import { useAppPlugins } from '../../../../../../plugins/app-plugins';
import { PagePlugins } from '../../../../../../plugins/page-plugins';
import { OWN_PANELS, Place, Replaceable, type OpenPanel } from '../../../../../../plugins/places';
import type { ShownPage } from '../../../../../../plugins/runtime';
import { shareCovering } from '../../../../../../sharing/model';
import { mayDelete, useOwnerStanding } from '../../../../../../sharing/owner-standing';
import { ShareDialog } from '../../../../../../sharing/share-dialog';
import {
  availability as availabilityOf,
  needsConnection,
  sendsFirst,
  useAvailability,
  useNeedsConnection,
  waitingOf,
  type ActionKind,
} from '../../../../../../shell/availability';
import { useArrivedMoved, useOldAddress } from '../../../../../../shell/old-address';
import { starEntry, useFavourites } from '../../../../../../shell/favourites';
import { PageRenameDialog } from '../../../../../../shell/page-rename';
import { mayRename } from '../../../../../../shell/tree-menus';
import { useEditorRename } from '../../../../../../page/use-editor-rename';
import { useShownVersion } from '../../../../../../page/use-shown-version';
import { useRevisionQuery, useTrustNow } from '../../../../../../data/trust-now';
import {
  discardSeen,
  pageChange,
  publishTryOf,
  pageWriter,
  queueChoices,
  queueQuery,
} from '../../../../../../data/offline-changes';
import { useNoteOpened } from '../../../../../../data/recent-pages';
import { asOf } from '../../../../../../shell/offline-pill';
import { pageTitle } from '../../../../../../shell/sidebar';
import { useClient } from '../../../../../../vault/store';
import { failedToLoad, LoadFailed } from '@/components/load-failed';
import { ErrorLine, useAction } from '@/components/use-action';

export const Route = createFileRoute('/_app/_vault/s/$spaceId/p/$pageId')({
  params: {
    parse: ({ pageId }) => ({ pageId: PageId.parse(pageId) }),
    stringify: ({ pageId }) => ({ pageId }),
  },
  // The view is in the URL, so links to a draft work and Back returns to the publication.
  validateSearch: z.object({
    view: z.enum(['draft', 'published']).optional().catch(undefined),
    rev: RevisionId.optional().catch(undefined),
    // A thread to show in the page's comments, as New comments links to.
    thread: CommentId.optional().catch(undefined),
  }),
  component: PageView,
});

function PageView() {
  const { t } = useT('routes');
  const { spaceId, pageId } = Route.useParams();
  const search = Route.useSearch();
  const ctx = useClient();
  const queryClient = useQueryClient();
  const page = { spaceId, pageId };
  const { data: info, error } = useQuery(pageQuery(ctx, pageId));
  // Offline, a page not kept suggests Every page only where that would keep it.
  const everyPage = useDeviceSwitch(keepEveryPage());
  const { data: onDisk } = useQuery({
    queryKey: ['kept-on-disk'],
    queryFn: async () => (await keptStore()).onDisk,
  });
  const { data: tree } = useQuery(treeQuery(ctx, spaceId));
  useChatPage(spaceId, pageId, tree?.pages.find((p) => p.id === pageId)?.title ?? null);
  // Bumped to open the draft afresh: after "view theirs", or a restore.
  const [opening, setOpening] = useState(0);
  // The opening after a Discard mine that kept another window's change,
  // which the draft view then says (#1218).
  const [keptAt, setKeptAt] = useState<{ pageId: PageId; opening: number } | null>(null);
  // The draft view keeps the draft head it opens on, so it opens on the
  // page's info as the server has it now, loaded afresh (or the load already
  // running). The cached info can be older: the live tree shows an agent's
  // draft (the agent activity card) but leaves the open page's info as it
  // is. Opened on that, the agent's draft would show as someone else's save
  // over text the person never typed. Once per opening, so loads while the
  // draft is open leave it be. The draft shows when asked for, and for a
  // page not published, which opens on its draft from the tree.
  const shown =
    info &&
    pageViewModel({
      viewer: { role: info.role, canPublish: info.canPublish },
      heads: info.heads,
      requested: search,
    });
  // One of the pages opened lately (#1733), where it is, which an old address may not say.
  useNoteOpened(ctx, info && shown?.found ? { spaceId: info.spaceId, pageId } : null);
  const draftOpening = shown?.found && shown.view === 'draft' ? `${pageId}:${opening}` : null;
  // Loaded again as others change the page, which then shows what they did
  // (#820); not a draft opened only as the page isn't published yet.
  useOpenPageFollows(
    ctx,
    spaceId,
    pageId,
    info,
    draftOpening === null ? 'reading' : search.view === 'draft' ? 'draft' : null,
  );
  const [draftOpened, setDraftOpened] = useState<{ opening: string; failed: boolean } | null>(null);
  useEffect(() => {
    if (draftOpening === null) {
      setDraftOpened(null);
      return;
    }
    if (draftOpening === draftOpened?.opening) return;
    let live = true;
    void queryClient
      .fetchQuery({ ...pageQuery(ctx, pageId), staleTime: 0 })
      // A failed load shows why, from the page's own query.
      .then(
        () => false,
        () => true,
      )
      .then((failed) => live && setDraftOpened({ opening: draftOpening, failed }));
    return () => {
      live = false;
    };
  }, [ctx, queryClient, pageId, draftOpening, draftOpened]);
  const draftWaits = draftOpening !== null && draftOpening !== draftOpened?.opening;
  // Once the draft is open, a load that fails, as when the network drops
  // before this device keeps the page, leaves the editor be: one swapped for
  // the error would drop what is typed next (#1794). The app says it's
  // offline, and loads the page again once back. The error shows in its
  // place (`failed`) only where the load the draft opens on failed, or the
  // page is gone, and then until a load succeeds.
  if (draftOpened && draftOpened.opening === draftOpening) {
    const failed = error !== null && (draftOpened.failed || pageGone(error));
    if (failed !== draftOpened.failed) setDraftOpened({ ...draftOpened, failed });
  }
  const keepsEditor = draftOpening !== null && !draftWaits && !draftOpened?.failed;
  // The page whose public link dialog is open. It lives here, as the
  // published view mounts afresh for each publication, which mustn't close
  // it or forget an upload. Leaving the page closes it for good.
  const [sharingLinkFor, setSharingLinkFor] = useState<string | null>(null);
  useEffect(() => setSharingLinkFor(null), [pageId]);
  const sharingLink = sharingLinkFor === pageId;
  // Changes made while reading, kept across the publications they make.
  // The page's name, for the publish of what was ticked while reading it offline (#695).
  const reading = useReadingQueue(ctx, page, tree?.pages.find((p) => p.id === pageId)?.title ?? '');
  const queued = useSyncExternalStore(reading.subscribe, reading.get);
  // Turning to the draft or an older version saves what waits first, at
  // once, saying only how that went; the draft opens once it's done, on
  // top of what it saved, not under it.
  const leavingLatest = search.view === 'draft' || search.rev !== undefined;
  useEffect(() => {
    if (!leavingLatest) return;
    reading.forget();
    void reading.flush();
  }, [leavingLatest, reading]);
  // Changes that failed to save don't wait to go in under the draft the
  // person now edits, which they would overwrite: the page said why.
  const failedBeforeDraft =
    search.view === 'draft' && !queued.saving && queued.error !== null && queued.changes.length > 0;
  useEffect(() => {
    if (failedBeforeDraft) reading.discard();
  }, [failedBeforeDraft, reading]);
  // A flush of this page still running from before, as from a queue left
  // when the person went to another page and came back: the draft waits
  // for it too, drawn again once it has settled.
  const earlier = pageFlushing(ctx, pageId);
  const [, settled] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    let live = true;
    void earlier?.then(() => live && settled());
    return () => {
      live = false;
    };
  }, [earlier]);
  // A copy unpublished here is shown to editors by its last publication.
  const unpublishedCopy =
    info !== undefined &&
    isUnpublishedCopy({ role: info.role, canPublish: info.canPublish }, info.heads);
  const { data: history } = useQuery({
    ...historyQuery(ctx, page),
    enabled: unpublishedCopy,
  });
  // A page a move took into another space opens there, saying so.
  const following = useOldAddress(
    { spaceId, nodeId: pageId },
    error instanceof ApiError && error.code === 'not-found',
  );
  const arrivedMoved = useArrivedMoved();

  if (following) return <PageCard>{null}</PageCard>;
  if (error && !keepsEditor)
    return (
      <PageCard>
        <Missing
          message={pageOpenMessage(error, { everyPageWouldKeep: !everyPage && onDisk === true })}
        />
      </PageCard>
    );
  if (!info || (unpublishedCopy && !history) || draftWaits) return <PageCard>{null}</PageCard>;
  const model = pageViewModel({
    viewer: { role: info.role, canPublish: info.canPublish },
    heads: info.heads,
    requested: search,
    lastPublished: history?.[0]?.revisionId ?? null,
  });
  if (!model.found)
    return (
      <PageCard>
        <Missing message={t('page.notPublished')} />
      </PageCard>
    );

  // Where the tree has it, which shows a move waiting on this device too (#331).
  const listed = tree?.pages.find((p) => p.id === pageId);
  const parentId = listed ? listed.parentId : info.parentId;
  const folder = tree?.folders.find((f) => f.id === parentId);
  const folderName =
    folder?.metadata?.opened.kind === 'current' ? folder.metadata.opened.metadata.name : null;
  const spaceName =
    tree?.space?.metadata?.opened.kind === 'current'
      ? tree.space.metadata.opened.metadata.name
      : '';

  if (
    model.view === 'draft' &&
    (earlier !== undefined || queued.saving || (queued.changes.length > 0 && queued.error === null))
  )
    return (
      <PageCard>
        <p role="status" className="p-8 text-center text-sm text-muted-foreground">
          {t('page.savingFirst')}
        </p>
      </PageCard>
    );

  // The draft view stays mounted while its own saves move the draft head,
  // and the latest publication's view while newer ones replace it, made by
  // ticks here or by anyone (#820), so reading goes on where it was,
  // scrolled and focused, with menus and comments open. A version the
  // address names, or an older one, is shown per revision.
  const key =
    model.view === 'draft'
      ? `${pageId}:draft:${opening}`
      : model.older || search.rev !== undefined
        ? `${pageId}:rev:${model.revision}`
        : `${pageId}:latest`;
  return (
    <>
      <PageBody
        key={key}
        page={page}
        info={info}
        model={model}
        crumbs={[spaceName, folderName].filter((c): c is string => Boolean(c))}
        movedTo={arrivedMoved ? spaceName : null}
        // Share opens the share the page is in, or offers to share its folder,
        // or the space for a top-level page.
        shareRoot={tree ? (shareCovering(tree, info.parentId)?.rootId ?? info.parentId) : null}
        onReopen={async ({ keptOther = false } = {}) => {
          await queryClient.refetchQueries({ queryKey: pageQuery(ctx, pageId).queryKey });
          setKeptAt(keptOther ? { pageId, opening: opening + 1 } : null);
          setOpening((n) => n + 1);
        }}
        keptOther={
          model.view === 'draft' && keptAt?.pageId === pageId && keptAt.opening === opening
        }
        onKeptShown={() => setKeptAt(null)}
        onShareLink={() => setSharingLinkFor(pageId)}
        reading={reading}
      />
      {((info.heads.publishedHead && info.canPublish) || sharingLink) && (
        <PublicLinkDialog
          page={page}
          title={pageTitle(tree?.pages.find((p) => p.id === pageId)?.title ?? null)}
          open={sharingLink}
          onOpenChange={(open) => setSharingLinkFor(open ? pageId : null)}
        />
      )}
    </>
  );
}

type Found = Extract<ReturnType<typeof pageViewModel>, { found: true }>;

/** What the draft view opens with (`DraftEditor`). */
type DraftFrom = {
  base: RevisionId;
  payload: PagePayload;
  region: Region;
  queued: Queued | null;
  /**
   * The tries the queue holds for the page's draft as it opened, the
   * change's and its publish's, which the view counts as its own whatever
   * it opened on (#1226).
   */
  own: RevisionId[];
};
type Info = Awaited<ReturnType<typeof pageOperations.loadPage>>;

function PageBody({
  page,
  info,
  model,
  crumbs,
  movedTo,
  shareRoot,
  onReopen,
  keptOther,
  onKeptShown,
  onShareLink,
  reading,
}: {
  page: pageOperations.PageRef;
  info: Info;
  model: Found;
  crumbs: string[];
  /** The space's name, when the page was opened by its address before a move brought it here. */
  movedTo: string | null;
  shareRoot: FolderId | null;
  /**
   * Load the draft as it is now, dropping the editor's state. `keptOther`
   * when the change waiting here was kept, as another window's (#1218).
   */
  onReopen: (options?: { keptOther?: boolean }) => Promise<void>;
  /** The draft view opened on another window's change that Discard mine kept (#1218). */
  keptOther: boolean;
  /** This view took `keptOther` on: it says so for as long as it is open, and no other does. */
  onKeptShown: () => void;
  /** Open the public link dialog, which outlasts this view. */
  onShareLink: () => void;
  /** The page's changes made while reading, which outlast this view. */
  reading: ReadingQueue;
}) {
  const { t } = useT('routes');
  // Said for as long as this view is open, and by no view opened after it (#1218).
  const [keptNote] = useState(keptOther);
  // Taken by this view, or left by a reopen this view outlived, as the
  // person went to the publication meanwhile: no later view says it.
  useEffect(() => {
    if (keptOther || model.view !== 'draft') onKeptShown();
  });
  const { t: tPage } = useT('page');
  const ctx = useClient();
  const navigate = useNavigate();
  const router = useRouter();
  const queryClient = useQueryClient();
  // The draft the editor opened on: the draft head moves on with every save,
  // but the editor already holds that text. Until it opens, which waits for
  // the queue to be read, the newest, or it would open on one a change sent
  // from here has replaced since (#1600). A publication is the one shown,
  // which a change made while reading moves on in this view.
  const [openedDraft, setOpenedDraft] = useState<RevisionId | null>(null);
  const revisionId =
    (model.view === 'draft' ? openedDraft : null) ?? RevisionId.parse(model.revision);
  // The page's change waiting on this device, if any (ADR 0009, decision 7).
  const queueLoad = useQuery(queueQuery(ctx));
  const { data: entries, isSuccess: queueRead, isFetching: queueFetching } = queueLoad;
  // A read that failed, before any that didn't: a publication shows all the
  // same, and what waits here isn't known (#1600).
  const queueUnread = failedToLoad(queueLoad);
  const change = pageChange(entries, page.pageId);
  // What the draft view opens, once: the page's change waiting on this
  // device, as typed, else its draft. Kept as it opened, as the editor
  // holds that text from then on, through the change being sent.
  const [draftFrom, setDraftFrom] = useState<DraftFrom | null>(null);
  // The version on screen, never one checked under keys trusted no more (#1554).
  const {
    revision,
    own: ownRevision,
    revisionId: shownRevision,
    error,
  } = useShownVersion(ctx, page, model.view, revisionId, {
    // A page made offline has no version on the server until it is made.
    // Nor is the draft an editor opened on checked again: it holds what was typed over it since.
    enabled:
      (queueRead || (model.view === 'published' && queueLoad.errorUpdateCount > 0)) &&
      !change?.newPage &&
      draftFrom === null,
  });
  // Kept for offline from its first opening here, with Pages I open (ADR
  // 0009); a page made offline once it is made (`useOfflineChanges`).
  const revisionShown = revision !== undefined;
  useEffect(() => {
    if (revisionShown) pageOpened(ctx, { spaceId: page.spaceId, pageId: page.pageId });
  }, [ctx, revisionShown, page.spaceId, page.pageId]);
  // Wikilinks resolve by title among the pages this person can open.
  const { data: tree } = useQuery(treeQuery(ctx, page.spaceId));
  const linkable = useMemo(() => (tree ? linkablePages(tree) : null), [tree]);
  const editor = useRef<DraftEditorHandle>(null);
  const bannerButton = useRef<HTMLButtonElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  // The cover picker open, if any; a menu item opening one keeps focus off the menu's button.
  const [picker, setPicker] = useState<'banner' | 'emoji' | null>(null);
  const fromMenu = useRef(false);
  const pickerFocus = useReturnFocus();
  const [panel, setPanel] = useState<OpenPanel>(null);
  const [deleting, setDeleting] = useState(false);
  const [moving, setMoving] = useState<'move' | 'copy' | null>(null);
  // The title Rename… opened with, while its dialog is open (#816).
  const [renaming, setRenaming] = useState<string | null>(null);
  const [unpublishing, setUnpublishing] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [detaching, setDetaching] = useState(false);
  const [showingCopies, setShowingCopies] = useState(false);
  // Where Publish was pressed on a page with a public link, while it asks first.
  const [publishingFrom, setPublishingFrom] = useState<string | null>(null);
  // The draft as it was when Publish asked, for what the public copy will show.
  const [publishingMarkdown, setPublishingMarkdown] = useState<string | null>(null);
  const publicLink = usePublicLink(page);
  const copiesPill = useRef<HTMLButtonElement>(null);
  const crumbsNav = useRef<HTMLElement>(null);
  const [sharing, setSharing] = useState(false);
  // Sharing waits until a new owner has confirmed who added them.
  const standing = useOwnerStanding(page.spaceId);
  const sharer = standing === 'owner';
  // Nothing can be made or shared at the top of a space whose own name
  // failed its checks; one in a newer format still opened.
  const topOpened = !!tree?.space?.metadata;
  const shareable = sharer && (shareRoot !== null || topOpened);
  const { busy, error: actionError, setError: setActionError, run: act } = useAction();
  // Offline, what needs the server says so (ADR 0009, decision 8), and the
  // page says when its space was last listed, which it is shown as of.
  // What acts on this page waits for its change made offline too (`here`).
  const availability = useAvailability();
  const waiting = availability.waiting(page.pageId);
  const here = availability.of(page.pageId);
  const needs = useNeedsConnection();
  const listedAt = needs.offline ? ctx.keptContent?.space(page.spaceId)?.listedAt : undefined;
  // Offline, links to the space's pages this device doesn't keep say so.
  const notKept = useNotKept(ctx, page.spaceId);
  // The published body as shown, whose headings the table of contents lists.
  const [shownBody, setShownBody] = useState<HTMLElement | null>(null);
  const headings = useHeadings(shownBody);
  // The page's card, whose scrolling says which heading is being read.
  const [card, setCard] = useState<HTMLElement | null>(null);
  // The draft's editor expanded to fill the window (#1764), until the person
  // leaves the page or the draft view.
  const [expandedHere, setExpandedHere] = useState(false);
  const expanded = expandedHere && model.view === 'draft' && draftFrom !== null;
  if (expandedHere && model.view !== 'draft') setExpandedHere(false);
  // How far the page, or a narrow window, was scrolled as it was expanded.
  const scrolledTo = useRef({ window: 0, card: 0 });
  const setExpandedTo = (next: boolean) => {
    if (next === expanded) return;
    if (next) scrolledTo.current = { window: window.scrollY, card: card?.scrollTop ?? 0 };
    const change = () => flushSync(() => setExpandedHere(next));
    if (editor.current) editor.current.keepPlace(change);
    else change();
    const back = next ? { window: 0, card: 0 } : scrolledTo.current;
    window.scrollTo(0, back.window);
    if (card) card.scrollTop = back.card;
    if (!next) return;
    // Once the palette has given the focus back: to the editor, if that was to what's now covered.
    requestAnimationFrame(() => {
      const at = document.activeElement;
      const lost = !at || at === document.body || at.closest('[inert]') || !at.checkVisibility?.();
      if (lost) editor.current?.focus();
    });
  };
  // Comments and the Assistant show beside the page where there's room, so
  // under an expanded editor, which gives way; else they open over it.
  const wide = useWide();
  const besideEditor = () => {
    if (wide) setExpandedTo(false);
  };
  const chatBeside = useChatColumn();
  const commentsBeside = useCommentsColumn();
  const beside = chatBeside || commentsBeside;
  const [wasBeside, setWasBeside] = useState(beside);
  if (beside !== wasBeside) {
    setWasBeside(beside);
    if (beside) setExpandedHere(false);
  }
  // Find on page (#276): the page as read is searched in its title and
  // body (`data-find-root`); the draft view's editor gives itself.
  const [find] = useState(() => new PageFind());
  const reader = useMemo(
    () =>
      card && model.view === 'published'
        ? pageText(() => [...card.querySelectorAll('[data-find-root]')])
        : null,
    [card, model.view],
  );
  useEffect(() => (reader ? find.add(reader) : undefined), [find, reader]);
  const contents = model.view === 'published' && headings.length > 1;
  // The latest publication as shown, with the changes made while reading it.
  const queued = useSyncExternalStore(reading.subscribe, reading.get);
  // A version the address names stays that one, so it isn't changed while it's read.
  const pinned = Route.useSearch({ select: (search) => search.rev !== undefined });
  // A page with a public link isn't changed while it's read, nor before its links are known.
  const { data: publicLinks } = useQuery(publicLinksQuery(ctx, page.spaceId));
  const linked = publicLinks ? publicLinks.some((link) => link.pageId === page.pageId) : null;
  // A page with a public link publishes online only (#331). Online, so does
  // one whose links aren't known yet; offline, a publish waiting checks them
  // once it is sent.
  const publishKind: ActionKind =
    linked === true || (linked === null && !availability.offline) ? 'publish-linked' : 'publish';
  // A publish waiting on this device, which the person can cancel until it is sent.
  const publishWaiting = entries?.find(
    (entry): entry is queueOperations.QueuedPublish =>
      entry.kind === 'publish' && entry.id === page.pageId && entry.failure === null,
  );
  // What was ticked while reading, waiting on this device as the page's
  // draft, the publication with only tasks ticked or not, and its publish
  // (#695): more may be ticked into it, and the page shows it.
  // Compared with the draft it is based on, not the publication, whose files
  // and links are sealed for readers (#695).
  const { data: changeBase } = useQuery({
    ...useRevisionQuery(ctx, page, 'draft', change?.basedOn ?? RevisionId.parse(model.revision)),
    enabled: model.view === 'published' && !!change?.basedOn,
  });
  // Prepared as the flush prepares it, so their formats compare alike.
  const basePayload = useMemo(
    () => (changeBase?.opened.kind === 'current' ? revisePayload(changeBase.opened, {}) : null),
    [changeBase],
  );
  // Parsed once for each draft, not on each render: a page may be long.
  const changeOnlyTicked = useMemo(
    () => !!basePayload && !!change && onlyTicked(basePayload, change.payload),
    [basePayload, change],
  );
  const ticksOnly =
    model.view === 'published' &&
    !pinned &&
    revisionId === info.heads.publishedHead &&
    basePayload !== null &&
    change !== null &&
    !change.newPage &&
    change.failure === null &&
    // Queued by ticks, not by the person's own Publish, of the draft as it is (#700).
    publishWaiting?.publishedOn !== undefined &&
    publishWaiting.draft?.version === change.version &&
    (entries ?? []).every(
      (entry) => entry.id !== page.pageId || entry === change || entry === publishWaiting,
    ) &&
    changeOnlyTicked;
  const rights = useMemo(
    () =>
      readingRights({
        viewer: { role: info.role, canPublish: info.canPublish },
        heads: info.heads,
        view: model.view,
        revision: revisionId,
        pinned,
        publicLink: linked,
        offline: availability.offline,
        waiting: ticksOnly ? 'none' : waiting,
      }),
    [
      info.role,
      info.canPublish,
      info.heads,
      model.view,
      revisionId,
      pinned,
      linked,
      availability.offline,
      waiting,
      ticksOnly,
    ],
  );

  const go = (view: 'draft' | 'published') =>
    navigate({
      to: '/s/$spaceId/p/$pageId',
      params: page,
      search: view === 'draft' ? { view } : {},
    });

  // What waits for the page as Publish is pressed, read then: the app's list
  // may be from before a read that failed. One that can't be read stops the
  // Publish, as the server's draft may be from before what was typed (#1600).
  const waitsNow = async () =>
    waitingOf((await ctx.keptContent?.queue.waitingNow(page.pageId)) ?? []);
  // The press of Publish in a live session, while the public link dialog asks first.
  const pressedAt = useRef<LivePublish | null>(null);
  // Others in the page's live session: Publish says so.
  const editingToo = useEditingToo(ctx, page.pageId);
  // In a live session, Publish publishes the page as it was at the press,
  // taken before anything is awaited (ADR 0015 decision 5).
  const publishDraft = async (pressed = editor.current?.pressLive() ?? null) => {
    if (pressed) {
      const written = await pressed(async (draftHead, check) => {
        const { heads } = await pageOperations.loadPage(ctx, page.pageId);
        if (heads.draftHead !== draftHead) {
          throw new ApiError(409, 'stale-head', 'The draft moved on', {
            draftHead: heads.draftHead,
          });
        }
        // The draft as it is published: only the one pressed goes out.
        const draft = await pageOperations.openRevisionOf(ctx, page, 'draft', draftHead, {
          fresh: true,
        });
        if (draft.opened.kind !== 'current') throw new Error(t('page.updateToPublish'));
        check(draft.opened.payload);
        return pageOperations.publishPage(ctx, page, {
          read: readWikilinks,
          expected: { draftHead, publishedHead: heads.publishedHead },
          draft,
        });
      });
      await contentChanged(queryClient, ctx, page);
      return written;
    }
    await editor.current?.flush();
    // What was typed may have gone into the queue just now, as when the
    // server didn't answer: its draft is from before that (#1600).
    if (!editor.current?.live() && (await waitsNow()) !== 'none') throw new Error(sendsFirst());
    const written = await pageOperations.publishPage(ctx, page, { read: readWikilinks });
    await contentChanged(queryClient, ctx, page);
    return written;
  };
  // A rename from a menu goes into the editor while the draft view shows it (#816).
  useEditorRename({
    ctx,
    page,
    editing: model.view === 'draft' && info.role !== 'reader',
    editor,
    heads: info.heads,
    offline: availability.offline,
    waiting,
    editingToo: editingToo !== null,
  });
  // A page opened without ?view=draft turns to its publication as soon as
  // it refetches; if the person moved on meanwhile (Edit, another page),
  // don't drag them back.
  const showPublished = async (from: string) => {
    if (router.state.location.href === from) await go('published');
  };
  // One click, unless the page has a public link: then Publish asks first,
  // as publishing updates the public page too (ADR 0005).
  const publishOrAsk = async () => {
    // Offline, or after a change waiting here, it waits on this device,
    // sent after that change (#331). The page stays as it is meanwhile. In
    // a live session it goes to the server, never behind what this tab
    // keeps on the device for the session (ADR 0015 decision 1).
    const live = editor.current?.live() ?? false;
    const from = router.state.location.href;
    // The press, before anything is awaited: what goes out is what the page showed now.
    const pressed = live && !availability.offline ? (editor.current?.pressLive() ?? null) : null;
    const waits = live ? 'none' : await waitsNow();
    if (availability.offline || waits !== 'none') {
      // As its button waits, where the app's list had it.
      const now = availabilityOf(publishKind, { offline: availability.offline, waiting: waits });
      if (!now.allowed) throw new Error(now.hint);
      await editor.current?.flush();
      const { draftHead } = info.heads;
      if (!draftHead) throw new Error(t('page.noDraft'));
      await pageWriter(ctx).publish({ page, title: payload?.title ?? '', draftHead });
      return;
    }
    const links = await queryClient.ensureQueryData(publicLinksQuery(ctx, page.spaceId));
    if (links.some((link) => link.pageId === page.pageId)) {
      setPublishingMarkdown(editor.current?.markdown() ?? null);
      // The dialog publishes what this press took, however long it asks.
      pressedAt.current = pressed;
      setPublishingFrom(from);
      return;
    }
    await publishDraft(pressed);
    await showPublished(from);
  };

  const commandEnv = {
    satisfies: requirementsHere({ editor: info.role !== 'reader' }),
    navigate,
    flushDraft: async () => editor.current?.flush(),
  };
  const expandEnv = { ...commandEnv, toggleExpanded: () => setExpandedTo(!expanded) };
  const expandLabel = t(expanded ? 'page.shrinkEditor' : 'page.expandEditor');
  const publish = () =>
    act(() => runCommand(publishPage, page, { ...commandEnv, publish: publishOrAsk }));
  const done = () => act(() => runCommand(finishEditing, page, commandEnv));
  // Discard mine and view theirs: the change waiting on this device goes
  // too, unless it is theirs, saved by another window. Only the version
  // this view last saved into or opened (`seen`): one it never showed, as
  // another window saved since, may be the only copy of that window's
  // typing. It is kept, and the draft view opens on it, saying so (#1218).
  const viewTheirs = async ({ keepQueued, seen }: { keepQueued: boolean; seen: number | null }) => {
    let keptOther = false;
    // Whatever the cached queue read says: one being refreshed may not have
    // another window's change yet. The note shows only if one is kept.
    if (!keepQueued) {
      keptOther = await discardSeen(queueChoices(ctx), page.pageId, seen);
      await queryClient.refetchQueries({ queryKey: queueQuery(ctx).queryKey });
    }
    await onReopen({ keptOther });
  };

  const opened: OpenedPayload | undefined = revision?.opened;
  // Opened on the queue as read since it last changed, not a cached read
  // from before: a try recorded meanwhile, which may land as the page's
  // head, is the view's own only if it opens knowing it (#1226).
  if (model.view === 'draft' && draftFrom === null && queueRead && !queueFetching) {
    const opening = change
      ? {
          base: change.basedOn ?? change.newPage?.revisionId ?? revisionId,
          payload: change.payload,
          region:
            change.region ??
            revision?.region ??
            tree?.pages.find((p) => p.id === page.pageId)?.region ??
            OWNER_REGION,
          queued: {
            version: change.version,
            at: change.at,
            sending: change.sending?.revisionId ?? null,
            picks: change.picks,
            live: change.live ?? null,
            // Someone saved since it was based: it opens as the conflict it came back as.
            // One kept from a live session merges from its kept base, the head unchanged too.
            theirs:
              change.failure?.kind === 'conflict' &&
              (info.heads.draftHead !== change.basedOn || change.live)
                ? info.heads.draftHead
                : null,
          },
        }
      : // Never the one before it, which shows while a newer one opens.
        revision && ownRevision && opened?.kind === 'current'
        ? { base: revisionId, payload: opened.payload, region: revision.region, queued: null }
        : null;
    // The change's and its publish's, whatever the view opened on (#1226).
    const own = [change?.sending?.revisionId, publishTryOf(entries, page.pageId)].filter(
      (id): id is RevisionId => !!id,
    );
    if (opening) {
      setDraftFrom({ ...opening, own });
      setOpenedDraft(revisionId);
    }
  }
  const payload =
    model.view === 'draft'
      ? (draftFrom?.payload ?? null)
      : opened?.kind === 'current'
        ? opened.payload
        : null;
  const canEdit = info.role !== 'reader';
  const { publishedHead } = info.heads;
  // A dialog acts on the version that was on screen when it opened, as a
  // newer one may arrive meanwhile (#820).
  // Its own ticks' publications are taken, as the person saw them made.
  const ownSince = (kept: RevisionId | null, now: RevisionId | null) =>
    publishedHere(page.pageId, kept, now);
  const publishingOf = useKeptWhileOpen(publishing, shownRevision, ownSince);
  // Unpublish names the publication on screen as it opened, refused if
  // someone else's came since.
  const unpublishingOf = useKeptWhileOpen(
    unpublishing,
    model.view === 'published' && shownRevision !== revisionId ? shownRevision : publishedHead,
    ownSince,
  );
  // And who could read it then: unpublishing for another audience is refused.
  const unpublishingWith = useKeptWhileOpen(unpublishing, info.permissionVersion);
  // The comments panel shows this page and view, checked against the version on screen.
  const commentsPage = {
    spaceId: page.spaceId,
    pageId: page.pageId,
    view: model.view,
    region: (model.view === 'draft' ? draftFrom?.region : revision?.region) ?? null,
    version: { revisionId: shownRevision, audience: model.view },
    editor: canEdit,
    published: publishedHead !== null,
  };
  useCommentsPage(commentsPage);
  // Comments on passages (ADR 0014, decision 5): in the app's own reader,
  // which a plugin's view of the text replaces, or in the visual editor.
  const shownPassages = useMemo(
    () => (shownBody ? readerPassages(() => shownBody.querySelector(`[${QUOTE_ROOT}]`)) : null),
    [shownBody],
  );
  const draftPassages = useMemo<Passages | null>(
    () =>
      model.view === 'draft'
        ? {
            root: () => editor.current?.passages()?.root() ?? null,
            quote: () => editor.current?.passages()?.quote() ?? null,
            find: (quote) => editor.current?.passages()?.find(quote),
            show: (quote) => editor.current?.passages()?.show(quote) ?? false,
          }
        : null,
    [model.view],
  );
  const passages = model.view === 'published' ? shownPassages : draftPassages;
  usePassages(passages, model.view === 'published' ? shownBody : card, {
    underlined: model.view === 'published',
  });
  // What's selected stays so as newer versions are drawn in place, and so
  // does the place being read (#820).
  useSelectionKept(model.view === 'published' ? shownBody : null);
  usePlaceKept(model.view === 'published' ? shownBody : null, card);
  // Readers comment while the page is published; in the draft view, its
  // editors, once no change of the page waits on this device, as the draft
  // a quote names must hold its text.
  const commentable =
    model.view === 'published' ? publishedHead !== null : canEdit && waiting === 'none';
  const commentOn = async (quote: QuoteText) => {
    const key = unsentKey(commentsPage, 'new');
    if (model.view === 'published') {
      commentsStore.comment(key, { revisionId: shownRevision, ...quote });
      return;
    }
    // The draft is saved first, so the version the quote names holds its text.
    try {
      await editor.current?.flush();
    } catch (caught) {
      setActionError(errorMessage(caught));
      return;
    }
    const saved = editor.current?.saved();
    if (!saved) return;
    besideEditor();
    commentsStore.comment(key, { revisionId: saved, ...quote });
  };
  // New comments opens the page with its thread, once: the address lets it go.
  const showThread = Route.useSearch({ select: (search) => search.thread });
  useEffect(() => {
    if (!showThread) return;
    commentsStore.open(showThread);
    void navigate({ to: '.', search: (prev) => ({ ...prev, thread: undefined }), replace: true });
  }, [showThread, navigate]);
  const title = pageTitle(payload?.title ?? null);
  const latest = model.view === 'published' && revisionId === publishedHead;
  // What was ticked offline, as the page's draft waiting to be published, shows over the publication.
  const readMarkdown = (ticksOnly ? change?.payload.markdown : payload?.markdown) ?? null;
  // Only where they may be made: never on a version the address names (#700).
  const madeHere = useMemo(
    () => (latest && !pinned ? queued.changes.map(({ change }) => change) : []),
    [latest, pinned, queued.changes],
  );
  const shownMarkdown = useMemo(
    () => (readMarkdown !== null ? applyChanges(readMarkdown, madeHere).markdown : readMarkdown),
    [readMarkdown, madeHere],
  );
  // The bodies shown as this person's changes were made, which the reader's
  // tree may still be drawn from while it reads the text shown (#728).
  const [shownBodies] = useState(() => new ShownBodies());
  // An older version can't change, but its boxes say why to editors.
  const readingHere = useMemo(() => {
    if (readMarkdown !== null) shownBodies.see(readMarkdown, madeHere);
    return model.view === 'published' && readMarkdown !== null && shownMarkdown !== null
      ? {
          markdown: shownMarkdown,
          rights,
          shownBefore: (body: string) => shownBodies.has(body),
          // What it was made on, as shown now: offline, a change made before
          // another tab changed the page is left out (#700). A tick keeps the
          // text it was made in, as its offset may be another task's in newer text (#703).
          change: (made: ReadingChange) =>
            reading.add(madeIn(made, shownMarkdown, readMarkdown), {
              version: change?.version ?? null,
              publishedOn: shownRevision,
            }),
        }
      : null;
  }, [
    model.view,
    shownMarkdown,
    readMarkdown,
    madeHere,
    shownBodies,
    reading,
    rights,
    change?.version,
    shownRevision,
  ]);
  // A copy names its source only inside its payload: a label, never a link,
  // and named only once this app has checked it against the source.
  const provenance = payload ? publicationOperations.provenanceOf(payload) : null;
  // Banner and emoji change only on the draft view, saved with the draft.
  const editingCover = model.view === 'draft' && payload !== null;
  const coverEditor = useCoverEditor({
    ctx,
    page,
    payload: model.view === 'draft' ? payload : null,
    editor,
  });
  const shown =
    model.view === 'draft'
      ? coverEditor.shown
      : payload && { cover: coverOf(payload), attachments: payload.attachments };
  const emoji = shown?.cover.emoji ?? null;
  const icon = shown?.cover.icon ?? null;
  const symbol = shown?.cover.symbol?.name ?? null;
  const { data: iconUrl } = useQuery(
    decryptedQuery(
      { ctx, page, audience: model.view },
      icon ? shown?.attachments.find((a) => a.id === icon.attachmentId) : undefined,
    ),
  );
  // The attachments the cover shows, which the draft's attachment list leaves out.
  const banner = shown ? bannerAttachment(shown.cover) : null;
  const coverParts = useMemo(
    () => [banner, icon?.attachmentId ?? null].filter((id) => id !== null),
    [banner, icon?.attachmentId],
  );
  const coverEnv = {
    ...commandEnv,
    openBannerPicker: () => setPicker('banner'),
    openEmojiPicker: () => setPicker('emoji'),
  };
  const openFromMenu = (command: typeof changeBanner | typeof changeEmoji) => {
    fromMenu.current = true;
    pickerFocus.opener.current = menuButton.current;
    void act(() => runCommand(command, page, coverEnv));
  };

  // Where this page is published, which only someone who can publish it learns (section 13).
  const publisher = canEdit && info.canPublish;

  // How the draft view takes part in a restore: History's, or Discard changes.
  const restoreSteps = {
    beforeRestore: async () => editor.current?.beforeRestore(),
    restoreLive: async (write: LiveWrite) => (await editor.current?.restoreLive(write)) ?? false,
  };
  // Discard changes (#945): in the draft view of a published page whose
  // draft has changes, the publication made the draft again. It waits for
  // the connection and for a change waiting here, as History's restore
  // does, and never goes while others edit the page live, as their typing
  // would go too.
  const discardable =
    model.view === 'draft' && canEdit && publishedHead !== null && showsDraftChanges(info.heads);
  const discardHint = here.hint('restore') ?? (editingToo ? tPage('discard.othersEditing') : null);
  const discardWaits = discardHint
    ? ({
        'aria-disabled': true,
        'data-hint': discardHint,
        'aria-description': discardHint,
      } as const)
    : null;
  const {
    data: copies,
    error: copiesError,
    isError: copiesUnknown,
    isFetching: checkingCopies,
    refetch: checkCopies,
  } = useQuery({
    ...publishedCopiesQuery(ctx, page),
    enabled: publisher,
  });
  // Refused, this person can no longer publish the page: loaded again, the
  // page says so, and stops asking.
  const lostRights = copiesError instanceof ApiError && copiesError.code === 'forbidden';
  useEffect(() => {
    if (lostRights)
      void queryClient.invalidateQueries({ queryKey: pageQuery(ctx, page.pageId).queryKey });
  }, [lostRights, queryClient, ctx, page.pageId]);

  const trustNow = useTrustNow(ctx);
  const { data: sourceTitle } = useQuery({
    queryKey: [PLAIN, 'publication-source', shownRevision, trustNow],
    queryFn: () =>
      provenance && payload
        ? publicationOperations.sourceTitle(ctx, { provenance, copy: payload })
        : null,
    enabled: provenance !== null,
  });

  // The page as plugins see it: their views, commands and panels.
  const pluginShown: ShownPage = {
    page,
    version: model.view,
    revision: revisionId,
    draft:
      model.view === 'draft'
        ? {
            ready: () => editor.current !== null,
            flush: async () => {
              if (!editor.current) throw new Error(t('page.stillOpening'));
              await editor.current.flush();
            },
            saved: () => editor.current?.saved() ?? null,
            fits: (changes) => editor.current?.checkSize(changes),
            revise: (changes) => editor.current?.revise(() => changes),
            reviseFrom: async (base, changes) =>
              (await editor.current?.reviseFrom(base, changes)) ?? false,
            selection: () => editor.current?.selection() ?? '',
            insert: (markdown) => editor.current?.insert(markdown),
          }
        : null,
  };
  // Plugins are told the version shown here, where the router has the page.
  const { location } = useAppPlugins();
  useEffect(
    () =>
      location.showing({
        page: { spaceId: page.spaceId, pageId: page.pageId },
        version: model.view,
        revision: revisionId,
      }),
    // `page` is new each render; its IDs aren't.
    [location, page.spaceId, page.pageId, model.view, revisionId],
  );

  // The toolbar's and menu's commands, for the palette, while they show here.
  const waitsFor = (kind: ActionKind) => {
    const now = availabilityOf(kind, { offline: availability.offline, waiting });
    return now.allowed ? null : now.hint;
  };
  const coverFromPalette = (command: typeof changeBanner | typeof changeEmoji) => {
    // Where it's picked is what an expanded editor covers.
    setExpandedTo(false);
    // Where the focus went back to, inside the source editor's shadow root too.
    let focused = document.activeElement;
    while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
    pickerFocus.opener.current = focused instanceof HTMLElement ? focused : null;
    void act(() => runCommand(command, page, coverEnv));
  };
  const pluginEntries = usePluginPaletteEntries(pluginShown, setActionError);
  const changeEmojiTitle = icon
    ? t('page.changeImage')
    : symbol
      ? t('page.changeIcon')
      : t('page.changeEmoji');
  const pageEntries: (Omit<PaletteEntry, 'satisfies'> | false)[] = [
    model.actions.edit && {
      command: editPage,
      title: t('page.editPage'),
      run: () => void act(() => runCommand(editPage, page, commandEnv)),
    },
    model.actions.done && {
      command: finishEditing,
      title: t('page.doneEditing'),
      run: () => void done(),
    },
    model.actions.publish && {
      command: publishPage,
      title: t('page.publish'),
      waiting: waitsFor(publishKind),
      run: () => void publish(),
    },
    { command: findOnPage, title: t('page.find'), keys: 'Mod-f', run: () => find.open() },
    {
      command: openComments,
      title: t('page.comments'),
      waiting: needs.offline ? needsConnection() : null,
      run: () => {
        besideEditor();
        commentsStore.open();
      },
    },
    model.view === 'draft' &&
      draftFrom !== null && {
        command: expandEditor,
        title: expandLabel,
        run: () => void runCommand(expandEditor, page, expandEnv),
      },
    editingCover && {
      command: changeBanner,
      title: t('page.changeBanner'),
      run: () => coverFromPalette(changeBanner),
    },
    editingCover && {
      command: changeEmoji,
      title: changeEmojiTitle,
      run: () => coverFromPalette(changeEmoji),
    },
    canEdit && {
      command: moveNode,
      title: t('page.moveTo'),
      waiting: waitsFor('move'),
      run: () => setMoving('move'),
    },
    canEdit && {
      command: copyNode,
      title: t('page.copyTo'),
      waiting: waitsFor('copy'),
      run: () => setMoving('copy'),
    },
    canEdit &&
      info.canPublish && {
        command: publishElsewhere,
        title: t('page.publishElsewhere'),
        waiting: waitsFor('publish-elsewhere'),
        run: () => setPublishing(true),
      },
    !!publishedHead &&
      info.canPublish && {
        command: unpublishPage,
        title: t('page.unpublish'),
        waiting: waitsFor('unpublish'),
        run: () => setUnpublishing(true),
      },
    model.actions.detach && {
      command: detachPage,
      title: t('page.detach'),
      waiting: needs.offline ? needsConnection() : null,
      run: () => setDetaching(true),
    },
  ];
  const star = useFavourites().action({
    kind: 'page',
    id: page.pageId,
    spaceId: page.spaceId,
  });
  usePaletteEntries([
    starEntry(star),
    ...pageEntries
      .filter((entry) => entry !== false)
      .map((entry) => ({ ...entry, satisfies: commandEnv.satisfies })),
    ...pluginEntries,
  ]);

  // A Publish waiting on this device, and taking it back; said over an expanded editor too.
  const publishWaits = publishWaiting && !ticksOnly && (
    <span className="flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-[3px] text-subtle-foreground">
      {t('page.publishWaits')}
      <button
        type="button"
        className="underline underline-offset-2 hover:text-foreground"
        onClick={() =>
          void act(async () => {
            await queueChoices(ctx)?.cancelPublish(page.pageId);
          })
        }
      >
        {t('page.cancel')}
      </button>
    </span>
  );

  return (
    <PageCard ref={setCard} find={find} expanded={expanded}>
      <CoverBand
        banner={shown?.cover.banner ?? { kind: 'theme' }}
        attachments={{ ctx, page, audience: model.view, attachments: shown?.attachments ?? [] }}
      >
        <Popover
          open={picker === 'banner'}
          onOpenChange={(open) => setPicker(open ? 'banner' : null)}
        >
          <PopoverAnchor asChild>
            <PageToolbar>
              {/* On phones: only the folder, and History and Share as icons, to fit one row. */}
              <nav
                ref={crumbsNav}
                aria-label={t('page.breadcrumbs')}
                tabIndex={-1}
                className="min-w-0 flex-1 truncate font-bold outline-none"
              >
                {crumbs.map((crumb, index) => {
                  const last = index === crumbs.length - 1;
                  return (
                    <span key={index} className={cn(!last && 'max-[899px]:hidden')}>
                      <Name>{crumb}</Name>
                      {!last && ' › '}
                    </span>
                  );
                })}
              </nav>
              {model.view === 'draft' && <LivePeople ctx={ctx} pageId={page.pageId} />}
              <AssistantButton />
              {OWN_PANELS.map(({ id, label, icon: Icon }) => (
                <Button key={id} variant="ghost" size="sm" {...needs.click(() => setPanel(id))}>
                  <Icon strokeWidth={1.75} /> <span className="max-[899px]:sr-only">{label()}</span>
                </Button>
              ))}
              <CommentsButton page={commentsPage} />
              <Place name="page.toolbar" shown={pluginShown} />
              <PagePlugins shown={pluginShown} onOpenPanel={setPanel} />
              {shareable && (
                <Button variant="ghost" size="sm" {...needs.click(() => setSharing(true))}>
                  <Share strokeWidth={1.75} />{' '}
                  <span className="max-[899px]:sr-only">{t('page.share')}</span>
                </Button>
              )}
              {model.actions.edit && (
                <Button
                  size="sm"
                  // Drafts are saved on this device offline (ADR 0009, decision 7).
                  onClick={() => void act(() => runCommand(editPage, page, commandEnv))}
                >
                  <Pencil strokeWidth={1.75} /> {t('page.edit')}
                </Button>
              )}
              {editingCover && (
                <Button
                  ref={bannerButton}
                  variant="ghost"
                  size="sm"
                  aria-expanded={picker === 'banner'}
                  className="max-[899px]:hidden"
                  onClick={() => {
                    if (picker === 'banner') {
                      setPicker(null);
                      return;
                    }
                    pickerFocus.opener.current = bannerButton.current;
                    void act(() => runCommand(changeBanner, page, coverEnv));
                  }}
                >
                  <Image strokeWidth={1.75} /> {t('page.banner')}
                </Button>
              )}
              {model.actions.done && (
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => void done()}>
                  {t('page.done')}
                </Button>
              )}
              {discardable && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="max-[899px]:hidden"
                  disabled={busy}
                  {...discardWaits}
                  onClick={(event) => (discardWaits ? event.preventDefault() : setDiscarding(true))}
                >
                  <Undo2 strokeWidth={1.75} /> {t('page.discardChanges')}
                </Button>
              )}
              {model.actions.publish && (
                <Button
                  size="sm"
                  disabled={busy}
                  {...(editingToo && { title: editingToo, 'aria-description': editingToo })}
                  {...here.click(publishKind, () => void publish())}
                >
                  <Check strokeWidth={1.75} /> {t('page.publish')}
                </Button>
              )}
              {model.actions.detach && (
                <Button size="sm" variant="secondary" {...needs.click(() => setDetaching(true))}>
                  <Unlink strokeWidth={1.75} /> {t('page.detach')}
                </Button>
              )}
              {/* Everyone has it, for Find on page, which phones have no key for. */}
              <DropdownMenu>
                <DropdownMenuTrigger
                  ref={menuButton}
                  aria-label={t('page.actions')}
                  className="grid size-8 place-items-center rounded-control hover:tint active:tint-strong"
                >
                  <MoreHorizontal className="size-4" strokeWidth={1.75} />
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  onCloseAutoFocus={(event) => {
                    if (fromMenu.current) event.preventDefault();
                    fromMenu.current = false;
                  }}
                >
                  <DropdownMenuItem
                    onSelect={() => {
                      fromMenu.current = true;
                      void runCommand(
                        findOnPage,
                        {},
                        {
                          ...commandEnv,
                          openFind: () => find.open(menuButton.current),
                        },
                      );
                    }}
                  >
                    {t('page.find')}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void star.toggle()}>
                    {star.label}
                  </DropdownMenuItem>
                  {/* On phones the toolbar has no room for Banner, nor Discard changes. */}
                  {discardable && (
                    <DropdownMenuItem
                      className="min-[900px]:hidden"
                      {...discardWaits}
                      onSelect={(event) =>
                        discardWaits ? event.preventDefault() : setDiscarding(true)
                      }
                    >
                      {t('page.discardChanges')}
                    </DropdownMenuItem>
                  )}
                  {editingCover && (
                    <>
                      <DropdownMenuItem
                        className="min-[900px]:hidden"
                        onSelect={() => openFromMenu(changeBanner)}
                      >
                        {t('page.changeBanner')}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        className="min-[900px]:hidden"
                        onSelect={() => openFromMenu(changeEmoji)}
                      >
                        {changeEmojiTitle}
                      </DropdownMenuItem>
                    </>
                  )}
                  {mayRename(info) && (
                    <DropdownMenuItem
                      {...here.select('rename-page', () =>
                        setRenaming(
                          // The title now, as the editor or the sidebar shows it, never an older version's.
                          (model.view === 'draft' && editor.current?.title()) ||
                            listedTitle(tree, page.pageId, title),
                        ),
                      )}
                    >
                      {t('page.rename')}
                    </DropdownMenuItem>
                  )}
                  {canEdit && (
                    <DropdownMenuItem {...here.select('move', () => setMoving('move'))}>
                      {t('page.moveTo')}
                    </DropdownMenuItem>
                  )}
                  {canEdit && (
                    <DropdownMenuItem {...here.select('copy', () => setMoving('copy'))}>
                      {t('page.copyTo')}
                    </DropdownMenuItem>
                  )}
                  {/* Only someone who can publish a page publishes it elsewhere (section 13). */}
                  {canEdit && info.canPublish && (
                    <DropdownMenuItem
                      {...here.select('publish-elsewhere', () => setPublishing(true))}
                    >
                      {t('page.publishElsewhere')}
                    </DropdownMenuItem>
                  )}
                  {publishedHead && info.canPublish && (
                    <DropdownMenuItem {...here.select('server', onShareLink)}>
                      {t('page.shareLink')}
                    </DropdownMenuItem>
                  )}
                  {publishedHead && info.canPublish && (
                    <DropdownMenuItem {...here.select('unpublish', () => setUnpublishing(true))}>
                      {t('page.unpublish')}
                    </DropdownMenuItem>
                  )}
                  {mayDelete(standing, availability.offline) && (
                    <DropdownMenuItem
                      variant="destructive"
                      {...here.select('delete', () => setDeleting(true))}
                    >
                      {t('page.delete')}
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </PageToolbar>
          </PopoverAnchor>
          {editingCover && shown && (
            <PopoverContent
              align="end"
              aria-label={t('page.banner')}
              onInteractOutside={(event) => {
                // The Banner button toggles the popover itself.
                if (event.target instanceof Node && bannerButton.current?.contains(event.target))
                  event.preventDefault();
                pickerFocus.content.onInteractOutside(event);
              }}
              onCloseAutoFocus={pickerFocus.content.onCloseAutoFocus}
            >
              <BannerPicker
                banner={shown.cover.banner}
                uploading={coverEditor.uploading}
                error={coverEditor.error}
                onChoose={coverEditor.setBanner}
                onUpload={coverEditor.upload}
              />
            </PopoverContent>
          )}
        </Popover>
        {editingCover ? (
          <EmojiPicker
            emoji={emoji}
            hasImage={icon !== null}
            symbol={{
              current: symbol,
              onPick: coverEditor.setSymbol,
              onRemove: () => coverEditor.setSymbol(null),
            }}
            image={{
              current: iconUrl ?? null,
              onPick: coverEditor.uploadIcon,
              onRemove: coverEditor.removeIcon,
              working: t('page.encrypting'),
              spaceId: page.spaceId,
            }}
            open={picker === 'emoji'}
            onOpenChange={(open) => setPicker(open ? 'emoji' : null)}
            onPick={coverEditor.setEmoji}
            returnFocus={pickerFocus.content}
          />
        ) : (
          // An image with no emoji shows once it's decrypted, not as an empty badge.
          (emoji || symbol || iconUrl) && (
            <PageBadge emoji={emoji} symbol={symbol} image={iconUrl ?? null} />
          )
        )}
      </CoverBand>
      <PageColumns
        shown={pluginShown}
        contents={contents ? { headings, card } : null}
        className={bodyTop(emoji !== null || icon !== null || symbol !== null)}
      >
        {!expanded && <ErrorLine error={actionError} />}
        {model.view === 'published' && (
          <h1 data-find-root className="text-[32px] leading-tight font-extrabold">
            <Name>{pageTitle(payload?.title ?? null)}</Name>
          </h1>
        )}
        <Pills pills={model.pills} older={model.older} onSwitch={(view) => void go(view)}>
          {ticksOnly && change && publishWaiting && (
            <span className="flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-[3px] text-subtle-foreground">
              {t('page.tickedWaits')}
              {/* Once it is being sent, its draft may have landed already, as that of one it replaced has (`orOn`). */}
              {!change.sending && !publishWaiting.sending && !publishWaiting.orOn && (
                <button
                  type="button"
                  className="underline underline-offset-2 hover:text-foreground"
                  onClick={() =>
                    void act(async () => {
                      // Both at once, refused if another tab saved into the draft or published since.
                      await queueChoices(ctx)?.undoTicked(page, change.version);
                      // And those still waiting for their pause, made on the draft it dropped;
                      // those saving now are left out, as made on a draft that is gone.
                      reading.discard();
                    })
                  }
                >
                  {t('page.undo')}
                </button>
              )}
            </span>
          )}
          {!expanded && publishWaits}
          {listedAt && (
            <span
              data-hint={t('page.asOfHint')}
              className="rounded-full bg-muted px-2.5 py-[3px] text-subtle-foreground"
            >
              {t('page.asOf', { when: asOf(new Date(listedAt)) })}
            </span>
          )}
          {provenance && (
            <span className="flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-[3px] text-subtle-foreground">
              <span aria-hidden>↗</span>
              {sourceTitle ? (
                <span>
                  <Trans
                    t={t}
                    i18nKey="page.publishedFrom"
                    components={{
                      name: (
                        <>
                          <Name>{sourceTitle}</Name>
                        </>
                      ),
                    }}
                  />
                </span>
              ) : (
                <span>{t('page.publishedFromOther')}</span>
              )}
            </span>
          )}
          {/* Publishers only: the server tells nobody else where the page went. */}
          {publisher && copies && !copiesUnknown && (copies.length > 0 || showingCopies) && (
            <button
              ref={copiesPill}
              type="button"
              {...needs.click(() => setShowingCopies(true))}
              className="flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-[3px] text-subtle-foreground hover:underline active:tint-strong"
            >
              <span aria-hidden>⇉</span>
              <span>{t('page.publishedIn', { count: copies.length })}</span>
            </button>
          )}
          {publisher && copiesUnknown && !needs.offline && (
            // Said as it changes, so a retry that fails again is heard.
            <span aria-live="polite">
              <button
                ref={copiesPill}
                type="button"
                onClick={() =>
                  void checkCopies({ cancelRefetch: false }).then(({ isError }) => {
                    // The pill there is now, or with no copies, the page's menu.
                    if (!isError) {
                      requestAnimationFrame(() =>
                        (copiesPill.current ?? menuButton.current)?.focus(),
                      );
                    }
                  })
                }
                className="rounded-full bg-muted px-2.5 py-[3px] text-subtle-foreground hover:underline active:tint-strong"
              >
                {checkingCopies ? t('page.checkingCopies') : t('page.copiesFailed')}
              </button>
            </span>
          )}
          {/* Everyone who sees the page; only those who can publish it get the link. */}
          {publicLink &&
            (publisher && publishedHead ? (
              <button
                type="button"
                {...here.click('server', onShareLink)}
                className="flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-[3px] text-subtle-foreground hover:underline active:tint-strong"
              >
                <Globe aria-hidden className="size-3.5" strokeWidth={2} />
                <span>{t('page.publicLinkOpen')}</span>
              </button>
            ) : (
              <span
                data-hint={t('page.publicLinkHint')}
                className="flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-[3px] text-subtle-foreground"
              >
                <Globe aria-hidden className="size-3.5" strokeWidth={2} />
                <span>{t('page.publicLink')}</span>
              </span>
            ))}
          {/* Editors only: the server tells readers of no draft. */}
          {info.agentEdit && (
            <span className="flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-[3px] text-subtle-foreground">
              <span aria-hidden>🤖</span>
              <span>
                <Trans
                  t={t}
                  i18nKey="page.draftEditedBy"
                  components={{
                    hidden: <span className="sr-only" />,
                    agent: (
                      <>
                        <AgentName
                          ctx={ctx}
                          agentId={info.agentEdit.agentId}
                          serverName={info.agentEdit.agentName}
                          person={agentPersonName(
                            ctx,
                            info.agentEdit.personId,
                            info.agentEdit.personName,
                          )}
                          brief
                          told
                        />
                      </>
                    ),
                  }}
                />{' '}
                · {ago(info.agentEdit.at, new Date())}
              </span>
            </span>
          )}
        </Pills>
        <BesideNote page={page} pages={tree?.pages} />
        <ReadingNotices state={queued} />
        {movedTo !== null && (
          <p role="note" className="text-sm text-muted-foreground">
            {movedTo ? (
              <Trans
                t={t}
                i18nKey="page.movedTo"
                components={{
                  name: (
                    <>
                      <Name>{movedTo}</Name>
                    </>
                  ),
                }}
              />
            ) : (
              t('page.movedToOther')
            )}
          </p>
        )}
        {model.view === 'published' && change && (
          <p role="note" className="text-sm text-muted-foreground">
            {t('page.changedHere')}
          </p>
        )}
        {canEdit && provenance && info.heads.draftHead === null && !model.actions.detach && (
          <p className="text-sm text-muted-foreground">{t('page.copyNote')}</p>
        )}
        {/* What waits here couldn't be read: the draft view opens on nothing
              meanwhile, as it may be this page's own text (#1600). */}
        {(queueUnread || (queueLoad.isError && model.view === 'draft' && draftFrom === null)) && (
          <LoadFailed
            queries={[
              {
                data: undefined,
                error: queueLoad.error,
                errorUpdateCount: queueLoad.errorUpdateCount,
                fetchStatus: queueLoad.fetchStatus,
                refetch: queueLoad.refetch,
              },
            ]}
            message={t('page.queueUnread')}
          />
        )}
        {/* A page made offline has no version to fail to open, though one read
              of the queue from before it was made may have tried. */}
        {/* Nor does a draft the editor holds, which it opened already. */}
        {error && !change?.newPage && draftFrom === null && (
          <Missing message={errorMessage(error)} />
        )}
        {opened?.kind === 'newer-format' && <Missing message={t('page.newerFormat')} />}
        {keptNote && draftFrom?.queued && (
          <p role="status" className="text-sm text-muted-foreground">
            {t('page.keptOtherWindow')}
          </p>
        )}
        {model.view === 'draft' && draftFrom && (
          <DraftEditor
            ref={editor}
            ctx={ctx}
            page={page}
            base={draftFrom.base}
            head={info.heads.draftHead}
            payload={draftFrom.payload}
            region={draftFrom.region}
            queued={draftFrom.queued}
            own={draftFrom.own}
            onReload={(options) => void viewTheirs(options)}
            onMerged={coverEditor.show}
            hiddenAttachments={coverParts}
            toolbar={<Place name="editor.toolbar" shown={pluginShown} />}
            onComment={commentable && !needs.offline ? commentOn : null}
            expand={{
              on: expanded,
              label: expandLabel,
              toggle: () => void runCommand(expandEditor, page, expandEnv),
              notice: (
                <>
                  <ErrorLine error={actionError} />
                  {publishWaits && (
                    <div className="flex text-[12.5px] font-bold">{publishWaits}</div>
                  )}
                </>
              ),
            }}
          />
        )}
        {revision && payload && model.view === 'published' && (
          <>
            {contents && (
              <TableOfContents
                headings={headings}
                card={card}
                collapsed
                className="@min-[960px]:hidden"
              />
            )}
            <div ref={setShownBody} data-find-root className="contents">
              <ReadingChanges value={readingHere}>
                <Markdown
                  source={shownMarkdown ?? payload.markdown}
                  passages
                  attachments={{
                    ctx,
                    page,
                    audience: 'published',
                    attachments: payload.attachments,
                  }}
                  pages={linkable}
                  links={linkTableOf(payload)}
                  notKept={notKept}
                  editing={
                    canEdit
                      ? {
                          parentId: info.parentId,
                          // Offline, a missing link's page is made from the draft view, which knows what is kept.
                          create: !needs.offline && (info.parentId !== null || topOpened),
                        }
                      : null
                  }
                  // A plugin may draw the text in place of the app's reader.
                  bodyIn={(own, body) => (
                    <Replaceable
                      name="page.reader"
                      // A newer version keeps the view drawn until it is drawn for that one.
                      keep
                      inputs={{ page, revision: shownRevision, markdown: body }}
                    >
                      {own}
                    </Replaceable>
                  )}
                />
              </ReadingChanges>
            </div>
          </>
        )}
        {payload && !change?.newPage && <LinkedFrom ctx={ctx} page={page} />}
      </PageColumns>
      {/* In the draft view, Comment is in the visual editor's toolbar, clear of its text. */}
      {model.view === 'published' && commentable && !needs.offline && (
        <PassageButton passages={passages} onComment={commentOn} />
      )}
      {model.view === 'published' && <PassageUnderlines page={commentsPage} />}
      <Place
        name="page.panel"
        shown={pluginShown}
        open={panel}
        onOpenChange={setPanel}
        own={{
          ctx,
          page,
          // A copy of another page has no draft to change until it is detached.
          editor: canEdit && info.heads.draftHead !== null,
          published: model.view === 'published' ? shownRevision : null,
          draft:
            model.view === 'draft'
              ? {
                  flush: async () => editor.current?.flush(),
                  ...restoreSteps,
                  reopen: () => onReopen(),
                }
              : null,
        }}
      />
      {shareable && (
        <ShareDialog
          spaceId={page.spaceId}
          rootId={shareRoot}
          open={sharing}
          onOpenChange={setSharing}
        />
      )}
      <MoveDialog
        spaceId={page.spaceId}
        moving={moving && { id: page.pageId, kind: 'page', name: title, action: moving }}
        onOpenChange={(open) => !open && setMoving(null)}
      />
      <PageRenameDialog
        page={page}
        title={renaming ?? title}
        info={info}
        open={renaming !== null}
        onOpenChange={(open) => !open && setRenaming(null)}
      />
      <PublishDialog
        page={page}
        title={title}
        version={{ revisionId: publishingOf, audience: model.view }}
        open={publishing}
        onOpenChange={setPublishing}
      />
      <PublishWithLinkDialog
        page={page}
        title={title}
        markdown={publishingMarkdown}
        open={publishingFrom !== null}
        onOpenChange={(open) => !open && setPublishingFrom(null)}
        publish={() => {
          // Once: after a stop, Publish again takes a press of its own.
          const pressed = pressedAt.current;
          pressedAt.current = null;
          return publishDraft(pressed ?? undefined);
        }}
        onDone={() => publishingFrom !== null && void showPublished(publishingFrom)}
      />
      {/* Kept while open, so losing publish rights meanwhile doesn't take what it says away. */}
      {(publisher || showingCopies) && (
        <PublishedCopiesDialog
          page={page}
          title={title}
          copies={copies ?? []}
          unknown={copiesUnknown}
          refused={lostRights}
          checking={checkingCopies}
          onRetry={async () => {
            // Not cancelling a check already running, so its outcome is the one told.
            const { error } = await checkCopies({ cancelRefetch: false });
            if (!error) return 'loaded';
            return error instanceof ApiError && error.code === 'forbidden' ? 'refused' : 'failed';
          }}
          open={showingCopies}
          onOpenChange={(open) => {
            setShowingCopies(open);
            // The pill that opened it may have gone or been replaced since:
            // back to the pill there is now, the page's menu, or the top of the page.
            if (!open) {
              requestAnimationFrame(() =>
                (copiesPill.current ?? menuButton.current ?? crumbsNav.current)?.focus(),
              );
            }
          }}
        />
      )}
      {model.actions.detach && (
        <DetachDialog
          page={page}
          title={title}
          open={detaching}
          onOpenChange={setDetaching}
          onDone={() => go('draft')}
        />
      )}
      {/* Kept while open, so the draft changing back doesn't take it away mid-discard. */}
      {(discardable || discarding) && (
        <DiscardDialog
          ctx={ctx}
          page={page}
          open={discarding}
          onOpenChange={setDiscarding}
          editingToo={editingToo}
          editor={() => editor.current}
          waits={here.hint('restore')}
          flush={async () => editor.current?.flush()}
          {...restoreSteps}
          onRestored={() => onReopen()}
        />
      )}
      {publishedHead && (
        <UnpublishDialog
          page={page}
          title={title}
          publishedHead={unpublishingOf ?? publishedHead}
          copy={info.heads.draftHead === null}
          permissionVersion={unpublishingWith}
          open={unpublishing}
          onOpenChange={setUnpublishing}
          onDone={() => go('draft')}
        />
      )}
      <DeletePageDialog
        page={page}
        title={title}
        open={deleting}
        onOpenChange={setDeleting}
        onDone={() => {
          setDeleting(false);
          void navigate({ to: '/s/$spaceId', params: { spaceId: page.spaceId } });
        }}
      />
    </PageCard>
  );
}

function Pills({
  pills,
  older,
  onSwitch,
  children,
}: {
  pills: Pill[];
  older: boolean;
  onSwitch: (view: 'draft' | 'published') => void;
  /** Pills that tell, or open more about the page, after the ones that switch the view. */
  children?: React.ReactNode;
}) {
  const { t } = useT('routes');
  const style = (pill: Pill) =>
    pill.kind === 'published'
      ? 'bg-status-published text-status-published-foreground'
      : 'bg-status-draft text-status-draft-foreground';
  return (
    <div className="flex flex-wrap gap-2 text-[12.5px] font-bold">
      {/* With no publication to turn to, no pill says the page isn't on its draft (#1331). */}
      {older && !pills.some((pill) => pill.kind === 'published') && (
        <span className="rounded-full bg-muted px-2.5 py-[3px] text-subtle-foreground ring-[1.5px] ring-current ring-inset">
          {t('page.olderVersion')}
        </span>
      )}
      {pills.map((pill) => {
        const label = pill.kind === 'published' && older ? t('page.olderVersion') : pill.label;
        if (pill.kind === 'not-published' || ('current' in pill && pill.current && !older)) {
          return (
            <span
              key={pill.kind}
              data-hint={pill.kind === 'not-published' ? pill.hint : undefined}
              aria-description={pill.kind === 'not-published' ? pill.hint : undefined}
              className={cn(
                'rounded-full px-2.5 py-[3px]',
                style(pill),
                pill.kind !== 'not-published' && 'ring-[1.5px] ring-current ring-inset',
              )}
            >
              {pill.kind === 'published' ? '✓' : '✎'} {label}
            </span>
          );
        }
        const target = pill.kind === 'draft' ? 'draft' : 'published';
        return (
          <button
            key={pill.kind}
            type="button"
            onClick={() => onSwitch(target)}
            className={cn(
              'rounded-full px-2.5 py-[3px] hover:underline active:tint-strong',
              style(pill),
            )}
          >
            {pill.kind === 'published' ? '✓' : '✎'}{' '}
            {pill.kind === 'published' && older ? t('page.latestVersion') : pill.label} ›
          </button>
        );
      })}
      {children}
    </div>
  );
}

/**
 * `value` as it was when `open` turned true, until it turns false again,
 * or a newer value that `takes` from the one kept.
 */
function useKeptWhileOpen<T>(
  open: boolean,
  value: T,
  takes: (kept: T, now: T) => boolean = () => false,
): T {
  const [kept, setKept] = useState<{ value: T } | null>(null);
  if (open && (kept === null || (kept.value !== value && takes(kept.value, value))))
    setKept({ value });
  if (!open && kept !== null) setKept(null);
  return open && kept ? kept.value : value;
}

/** The page's title as the sidebar lists it, or `shown` while the tree doesn't list it. */
function listedTitle(
  tree: { pages: readonly { id: string; title: string | null }[] } | undefined,
  pageId: string,
  shown: string,
): string {
  const listed = tree?.pages.find((p) => p.id === pageId);
  return listed ? pageTitle(listed.title) : shown;
}

function Missing({ message }: { message: string }) {
  const { t } = useT('routes');
  return (
    <div className="grid gap-2 p-8 text-center">
      <p className="text-sm text-muted-foreground">{message}</p>
      <Link to="/" className="text-sm font-bold text-primary">
        {t('page.goHome')}
      </Link>
    </div>
  );
}
