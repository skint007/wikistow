import { Ionicons } from '@expo/vector-icons';
import { readingSettled } from '../page-ticks';
import { usePreventRemove } from '@react-navigation/native';
import { useHeaderHeight } from '@react-navigation/elements';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQueryClient } from '@tanstack/react-query';
import type {
  AttachmentRef,
  CoverChanges,
  DraftWriter,
  LinkablePage,
  queueOperations,
  QuoteText,
  RevisionId,
  ShownCover,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import type { FolderId, PageId, SpaceId } from '@wikistow/contracts';
import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import {
  type ComponentRef,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { accessOfPage, tick } from '../access';
import { EditSession, type EditBase } from '../editing';
import { editorPageFor } from '../editor-page';
import { useAskToDrop } from './ask-to-drop';
import { CoverSheet } from './CoverSheet';
import { pickPicture, type PickedPicture } from '../device';
import { GivenFiles } from '../given-files';
import { coverMark, picks, type PickPlace } from '../held-picks';
import { useResumedPick } from './resumed-picks';
import { bannerImage, iconImage, refusalText, type ReadyImage } from '../image-prep';
import { pageScripts } from '../page-scripts';
import { fileProblem } from '../file-problem';
import { pickFiles, type FileToAdd, type PickedFiles } from '../picked-files';
import { ReadTooLarge } from '../transfer';
import { isolated, pageAddress, type Tree } from '../pages';
import { headerButtons, space, themed, useColors } from '../theme';
import { runAfter, runInPage } from '../../modules/wikistow-page';
import { NATIVE_HEADER, useNativeHeader } from './native-header';
import { settleEditor } from '../settle-editor';
import { beingKept, editorOpened, keptOf, rescueEdits, type OpenEditor } from '../unsaved';
import { onWithdrawn, takenAway, withdrawnCount } from '../withdrawals';
import { filled, useShownLanguage } from '../words';
import { Button, Problem } from './parts';
import { failureText, oneRecovery, saveAsNew, useConfirm } from './WaitingChanges';
import { useEditorParts } from './editor-parts';
import { quoteIn, selectionOf, unsentKey, unsentQuotes, type CommentsPage } from '../comments';
import { CommentsSheet } from './CommentsSheet';
import { live, treeChanged, type PageInfoOf, type PagesParams, type PagesTools } from './PagesTab';
import { followUnreadTree, spaceTree, type SpaceTree } from '../space-tree';
import { noteActivity } from '../activity';
import { notOpened, PluginRefusal } from '../plugins';
import { draftOpened } from '../plugin-drafts';
import { leavePage } from './plugin-pages';
import { pluginCallOf, usePagePlugins, type PluginCall } from './page-plugins';
import { replaceOwn } from './own-route';
import type { IconMediaType } from '@wikistow/client/pictures';

/** The editor page, built by `apps/mobile-editor` into one file. */
const EDITOR = require('../../assets/editor/index.html') as number;

/**
 * Where the editor page says it is: an address no request can reach (the
 * page's CSP allows none), but not an opaque one, so its Markdown worker
 * can start from a `blob:`.
 */
export const EDITOR_BASE = 'https://editor.wikistow.invalid/';

/**
 * The largest file added from the phone: a public link's (`MAX_FILE_BYTES`)
 * less what sealing it adds, as the editor page also refuses it.
 */
const FILE_LIMIT = 25 * 1024 * 1024 - 40;
// How long leaving waits for the editor between its steps in adding files
// (reading the next, putting the links in), uploads aside.
const ADDING_WAIT = 60_000;

/** How many bytes `data`, base64, holds. */
const base64Bytes = (data: string) =>
  Math.floor((data.length * 3) / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);

/** What the editor opens again to go on with (`useResumedPick`). */
const RESUMED = ['cover', 'files'] as const;

/** The bytes of `data`, base64. */
const fromBase64 = (data: string): Uint8Array => {
  const text = atob(data);
  const bytes = new Uint8Array(text.length);
  for (let at = 0; at < text.length; at += 1) bytes[at] = text.charCodeAt(at);
  return bytes;
};

/** A file the editor's page read and sent, decoded only once it is known not to be too large. */
const sentFile = (sent: { name: string; mediaType: string; data: string }): FileToAdd => ({
  read: async (max) => {
    if (base64Bytes(sent.data) > max) throw new ReadTooLarge();
    return { name: sent.name, mediaType: sent.mediaType, bytes: fromBase64(sent.data) };
  },
});

/** The largest image the editor is given, as the reader's (`PagesTab.tsx`). */
const IMAGE_LIMIT = 8 * 1024 * 1024;
/** All the images it is given together, and how many are read at once, as the reader's. */
const IMAGES_LIMIT = 24 * 1024 * 1024;
const IMAGES_AT_ONCE = 4;

/** How long the editor may take to say its text before leaving goes on without it. */
const READ_MS = 2_000;

let editorHtml: Promise<string> | null = null;
export function loadEditor(): Promise<string> {
  editorHtml ??= (async () => {
    const asset = Asset.fromModule(EDITOR);
    await asset.downloadAsync();
    if (!asset.localUri) throw new Error('The editor is missing');
    return editorPageFor(await new File(asset.localUri).text(), Platform.OS);
  })();
  editorHtml.catch(() => {
    editorHtml = null;
  });
  return editorHtml;
}

/** What the editor opens on: the draft, from the server, and what its wikilinks may name. */
type QueueFailure = queueOperations.QueueFailure;

type Prepared =
  | {
      kind: 'draft';
      /** When the server was asked about it (`tick`): what it takes away after counts. */
      asked: number;
      ref: { spaceId: SpaceId; pageId: PageId };
      base: EditBase;
      attachments: AttachmentRef[];
      pages: LinkablePage[] | null;
      table: [string, string][];
      /** The space's tree as loaded, which a page made for a link is placed in; null if it couldn't be. */
      tree: Tree | null;
      /** The draft's title, which what a link may name depends on. */
      title: string;
      /**
       * The page's change waiting on this phone, which it opens on: its
       * version, as the queue counts saves into it, when it was made, the
       * pages picked for its links, and why it stopped, if it did. Null if
       * none waits.
       */
      waiting: {
        version: number;
        at: number;
        picks: [string, string][];
        failure: QueueFailure | null;
      } | null;
    }
  /** Saved by a newer version of WikiStow. */
  | { kind: 'newer' }
  /** Not this person's to edit now, as the server says. */
  | { kind: 'readOnly' }
  /** Moved to another space, where it opens instead. */
  | { kind: 'moved'; spaceId: SpaceId; pageId: PageId };

async function prepare(
  tools: PagesTools,
  pageInfo: PageInfoOf,
  spaceId: SpaceId,
  pageId: PageId,
  /** Whether this load still opens the editor, not backed out of or replaced. */
  opening: () => boolean,
): Promise<Prepared> {
  const { ctx, library } = tools;
  // What was ticked while reading the page saved first, as the web's draft
  // waits for it (#1251): the draft opens on top of it, never under it.
  await readingSettled(ctx, pageId, library.reading, opening);
  // As the page's screen asks (`pageInfo`): what the server answers of
  // access to it is followed at once, in what's kept too, and a move found.
  const found = await pageInfo(tools, spaceId, pageId);
  if (found.kind === 'moved') return found;
  const { info, served, asked } = found;
  const draftHead = info.heads.draftHead as RevisionId | null;
  if (info.role === 'reader' || !draftHead) return { kind: 'readOnly' };
  // Offline, as what's kept says: unless the server last gave this person
  // the page to read only (`access.ts`), as the page's screen reads it.
  const holding = served ? undefined : accessOfPage(ctx, pageId);
  if (holding && !holding.refused) return { kind: 'readOnly' };
  const ref = { spaceId: info.spaceId, pageId };
  // A change waiting on this phone is what the draft is here: edits go on
  // in it, as the web's draft view opens one, until it is sent.
  const entry = await ctx.keptContent?.queue.entryNow(pageId);
  // A page made on this phone and not sent yet is its change: its first
  // draft is the one it will be made with (`newPage`), as the web edits it.
  const head = entry?.basedOn ?? entry?.newPage?.revisionId ?? null;
  const waiting = entry && head ? entry : null;
  let base: EditBase;
  if (waiting && head) {
    base = { revisionId: head, region: waiting.region, payload: waiting.payload };
  } else {
    // From the server, not what's kept: the draft edits build on is the
    // newest. Offline, the draft kept, whose saves go into the queue.
    const revision = await library.openRevisionOf(
      ctx,
      ref,
      'draft',
      draftHead,
      served ? { fresh: true } : {},
    );
    if (revision.opened.kind !== 'current') return { kind: 'newer' };
    base = { revisionId: draftHead, region: revision.region, payload: revision.opened.payload };
  }
  const { payload } = base;
  const tree = await linkTree(tools, info.spaceId, served).catch((error: unknown) => {
    // The session ended stands; anything else only leaves links unhelped.
    if (error instanceof ApiError && error.code === 'unauthenticated') throw error;
    return null;
  });
  const { reader } = library;
  const table = reader.linkTableOf({ extensions: payload.extensions as never });
  return {
    kind: 'draft',
    asked,
    ref,
    base,
    attachments: payload.attachments,
    pages: tree ? reader.linkablePages(tree) : null,
    table: [...table],
    tree,
    title: payload.title,
    waiting: waiting && {
      version: waiting.version,
      at: waiting.at,
      picks: Object.entries(waiting.picks),
      failure: waiting.failure,
    },
  };
}

/**
 * The space's tree that links are worked out from: the server's, or what's
 * kept, with the changes waiting on this phone (`withQueued`), as the web's
 * draft view takes the tree it shows, so a page made offline can be linked.
 */
const linkTree = (tools: PagesTools, spaceId: SpaceId, fromServer: boolean): Promise<SpaceTree> =>
  spaceTree(tools, spaceId, fromServer);

/**
 * Where a page made for a link from `pageId` goes, as the space's tree now
 * has it: the page's own folder. Null where none can be made: no tree, the
 * page not in it, or the top of a space whose own name failed its checks,
 * as on the web.
 */
function madeIn(tree: Tree | null, pageId: PageId): { parentId: FolderId | null } | null {
  const entry = tree?.pages.find((page) => page.id === pageId);
  if (!tree || !entry) return null;
  if (entry.parentId === null && !tree.space?.metadata) return null;
  return { parentId: entry.parentId };
}

export const base64 = (bytes: Uint8Array): string => {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
};

type Message =
  | { type: 'ready' }
  | { type: 'changed'; markdown: string; plugin: boolean }
  | { type: 'title'; title: string; plugin: boolean }
  | { type: 'remove'; id: string }
  | { type: 'wantIndex' }
  | { type: 'wantHeadings'; pageId: string }
  | { type: 'attachment'; id: string }
  | { type: 'text'; id: number; markdown: string; title: string | null; places: Typed[] }
  | { type: 'revised'; id: number; ok: boolean }
  | { type: 'upload'; id: number; name: string; mediaType: string; data: string }
  | { type: 'upload'; id: number; key: number }
  | { type: 'choose'; id: number }
  | { type: 'fileRefused'; name: string; tooLarge: boolean }
  | { type: 'pick'; key: string; pageId: string }
  | { type: 'create'; title: string }
  | { type: 'adding'; on: boolean }
  | { type: 'diagram'; id: number; source: string; look: unknown }
  | { type: 'merged'; payload: unknown }
  | { type: 'mergeCancelled'; why: 'failed' | 'changed' | null }
  | { type: 'mergeRefused' }
  | { type: 'comment'; id: number; quote: QuoteText }
  | ({ type: 'plugin' } & PluginCall);

/** What the editor's page said when read (`read`). */
type Said = Extract<Message, { type: 'text' }>;

/** What was typed at a merge's place (#1290), as its card names it. */
type Typed = { place: string; text: string };

/** The places typed at in an open merge, as the editor's page says them; none if it says otherwise. */
const typedOf = (value: unknown): Typed[] =>
  Array.isArray(value)
    ? value.filter(
        (each): each is Typed =>
          typeof each === 'object' &&
          each !== null &&
          typeof (each as Typed).place === 'string' &&
          typeof (each as Typed).text === 'string',
      )
    : [];

/** What the editor page said, if it is one of its messages. */
function messageOf(data: string): Message | null {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const message = value as Record<string, unknown>;
  switch (message['type']) {
    case 'ready':
      return { type: 'ready' };
    case 'changed':
      return typeof message['markdown'] === 'string'
        ? { type: 'changed', markdown: message['markdown'], plugin: message['plugin'] === true }
        : null;
    case 'title':
      return typeof message['title'] === 'string'
        ? { type: 'title', title: message['title'], plugin: message['plugin'] === true }
        : null;
    case 'remove':
      return typeof message['id'] === 'string' ? { type: 'remove', id: message['id'] } : null;
    case 'wantIndex':
      return { type: 'wantIndex' };
    case 'wantHeadings':
      return typeof message['pageId'] === 'string'
        ? { type: 'wantHeadings', pageId: message['pageId'] }
        : null;
    case 'attachment':
      return typeof message['id'] === 'string' ? { type: 'attachment', id: message['id'] } : null;
    case 'text':
      return typeof message['id'] === 'number' && typeof message['markdown'] === 'string'
        ? {
            type: 'text',
            id: message['id'],
            markdown: message['markdown'],
            title: typeof message['title'] === 'string' ? message['title'] : null,
            places: typedOf(message['places']),
          }
        : null;
    case 'revised':
      return typeof message['id'] === 'number' && typeof message['ok'] === 'boolean'
        ? { type: 'revised', id: message['id'], ok: message['ok'] }
        : null;
    case 'upload': {
      const { id, name, mediaType, data, key } = message;
      if (typeof id === 'number' && typeof key === 'number') return { type: 'upload', id, key };
      return typeof id === 'number' &&
        typeof name === 'string' &&
        typeof mediaType === 'string' &&
        typeof data === 'string'
        ? { type: 'upload', id, name, mediaType, data }
        : null;
    }
    case 'choose':
      return typeof message['id'] === 'number' ? { type: 'choose', id: message['id'] } : null;
    case 'fileRefused':
      return typeof message['name'] === 'string'
        ? { type: 'fileRefused', name: message['name'], tooLarge: message['tooLarge'] === true }
        : null;
    case 'adding':
      return typeof message['on'] === 'boolean' ? { type: 'adding', on: message['on'] } : null;
    case 'pick':
      return typeof message['key'] === 'string' && typeof message['pageId'] === 'string'
        ? { type: 'pick', key: message['key'], pageId: message['pageId'] }
        : null;
    case 'create':
      return typeof message['title'] === 'string' && message['title'] !== ''
        ? { type: 'create', title: message['title'] }
        : null;
    case 'diagram':
      return typeof message['id'] === 'number' && typeof message['source'] === 'string'
        ? { type: 'diagram', id: message['id'], source: message['source'], look: message['look'] }
        : null;
    // Read as a payload where it is taken (`parsePayload`).
    case 'merged':
      return typeof message['payload'] === 'object' && message['payload'] !== null
        ? { type: 'merged', payload: message['payload'] }
        : null;
    case 'mergeCancelled': {
      const why = message['why'];
      return { type: 'mergeCancelled', why: why === 'failed' || why === 'changed' ? why : null };
    }
    case 'mergeRefused':
      return { type: 'mergeRefused' };
    case 'comment': {
      const quote = selectionOf(message['quote']);
      return typeof message['id'] === 'number' && quote !== null && quote !== 'too-long'
        ? { type: 'comment', id: message['id'], quote }
        : null;
    }
    case 'plugin': {
      const call = pluginCallOf(message);
      return call ? { type: 'plugin', ...call } : null;
    }
    default:
      return null;
  }
}

/** A refusal of the server's own: the page gone, or not this person's to edit. */
const refused = (error: unknown) =>
  error instanceof ApiError &&
  [403, 404, 410].includes(error.status) &&
  error.code !== 'unreadable-response';

type Props = NativeStackScreenProps<PagesParams, 'Edit'> & {
  tools: PagesTools;
  /** How the page's screen asks the server about a page (`PagesTab.tsx`). */
  pageInfo: PageInfoOf;
};

/**
 * A page's draft in the web app's editor (`apps/mobile-editor`), in a
 * WebView with script: the source and visual editors, and Properties.
 * Saved as drafts as the web saves them (`EditSession`): to the server, or
 * into this phone's queue offline (`createPageWriter`).
 * Opened once: the tools made afresh, as when the connection comes back,
 * keep the draft and what saving it has done.
 */
export function EditScreen({ route, navigation, tools, pageInfo }: Props) {
  const colors = useColors();
  const styles = useStyles();
  // The editor's page opens in the app's language and palette (#1263).
  const language = useShownLanguage();
  const themeCss = colors.theme?.css ?? '';
  const look = useRef({ language, palette: colors.palette, theme: themeCss });
  look.current = { language, palette: colors.palette, theme: themeCss };
  const { spaceId, pageId } = route.params;
  const { words } = tools;
  const current = useRef(tools);
  current.current = tools;
  const queries = useQueryClient();
  const headerHeight = useHeaderHeight();
  const [html, setHtml] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [failed, setFailed] = useState(false);
  const [status, setStatus] = useState<EditSession['status']>('saved');
  // Whether what's saved waits on this phone to be sent, and why the change
  // waiting stopped, if it did (someone else saved first, the page gone, or
  // refused): the person chooses what becomes of it.
  const [onDevice, setOnDevice] = useState(false);
  // Questions asked in this screen, which go with it (`useConfirm`).
  const [confirm, ask] = useConfirm(words);
  const [failure, setFailure] = useState<QueueFailure | null>(null);
  // The page's draft writer (`createPageWriter`), which files go through too.
  const drafts = useRef<DraftWriter | null>(null);
  // What the queue said before the editor opened (`hearQueue`).
  const heardEarly = useRef<queueOperations.QueueEvent[]>([]);
  // The server took the draft away: the editor goes, nothing asked.
  const [lost, setLost] = useState(false);
  // A save refused: saving has stopped, the text is kept.
  const [refusal, setRefusal] = useState(false);
  const stoppedByRefusal = useRef(false);
  stoppedByRefusal.current = refusal;
  const session = useRef<EditSession | null>(null);
  // Whether a title was typed here, which the space's tree shows.
  const titled = useRef(false);
  // The draft's files, with those added here since it opened.
  const files = useRef<AttachmentRef[]>([]);
  // What a link in the draft may name, and the tree a page made for one
  // goes in: as opened, then as loaded again once one is made. Another
  // object each time it is asked for or taken (`followUnreadTree`).
  const linking = useRef<{
    tree: SpaceTree | null;
    pages: LinkablePage[] | null;
    targets: ReadonlySet<PageId> | null;
  }>({ tree: null, pages: null, targets: null });
  // Each page being made, by its link's key, under the same IDs and title
  // until a tree lists it: sent again after an answer that was lost, it is
  // refused as made.
  const making = useRef(
    new Map<string, { title: string; pageId: PageId; revisionId: RevisionId }>(),
  );
  // Trees asked for (`reloadLinks`): only the latest is taken, which those
  // before it wait for.
  const refreshes = useRef(0);
  const latestReload = useRef<Promise<void>>(Promise.resolve());
  // What the editor was last given of links, so the same isn't sent again.
  const lastLinks = useRef('');
  // Files being added, which leaving waits for.
  const uploads = useRef(new Set<Promise<void>>());
  // Choices of files the editor is adding (`adding`), until their links are
  // in and said; when it last moved on; and what waits on it.
  const adding = useRef({ count: 0, moved: 0, waiting: [] as (() => void)[] });
  // Those chosen in the app's own picker, until the editor's page asks for each (#1891).
  const given = useRef(new GivenFiles());
  // Whether files are being added, said as saving until their links are in.
  const [addingFiles, setAddingFiles] = useState(false);
  const stir = useCallback(() => {
    const now = adding.current;
    now.moved = Date.now();
    setAddingFiles(now.count > 0 || uploads.current.size > 0);
    for (const wake of now.waiting.splice(0)) wake();
  }, []);
  // The images given, as the reader gives a page's (`readImages`): a few
  // read at a time, and all of them together within its limit.
  const images = useRef({ taken: 0, reading: 0, closed: false, waiting: [] as (() => void)[] });
  const view = useRef<ComponentRef<typeof WebView>>(null);
  const [scripts] = useState(() =>
    pageScripts(runInPage, (script) => view.current?.injectJavaScript(script)),
  );
  // When the draft was asked for (`tick`), against what the server takes away since.
  const openedAt = useRef(0);
  const loads = useRef(0);
  const readied = useRef(false);
  const loaded = useRef(false);

  const open = useCallback(() => {
    if (session.current) return;
    const mine = (loads.current += 1);
    setFailed(false);
    // Not counted while it loads: what `pageInfo` notes meanwhile, as a
    // move's refusal of the old place, is the load's own to follow.
    openedAt.current = Number.POSITIVE_INFINITY;
    void Promise.all([
      loadEditor(),
      prepare(current.current, pageInfo, spaceId, pageId, () => mine === loads.current),
    ]).then(
      ([page, draft]) => {
        if (mine !== loads.current) return;
        // A draft counts from when the server was asked about it, so what is
        // taken away while the rest loads still closes it; anything else is
        // the load's own to follow (a move, a reader's access).
        openedAt.current = draft.kind === 'draft' ? draft.asked : tick();
        // A change of this phone's landed while the server's draft was read:
        // that draft may be older than what landed, so it is read again,
        // rather than build on a version without its text.
        if (
          draft.kind === 'draft' &&
          !draft.waiting &&
          heardEarly.current.some((event) => event.kind === 'landed' && event.pageId === pageId)
        ) {
          heardEarly.current = [];
          loads.current += 1;
          setTimeout(open, 0);
          return;
        }
        if (draft.kind === 'draft') {
          files.current = draft.attachments;
          linking.current = {
            tree: draft.tree,
            pages: draft.pages,
            targets: draft.tree
              ? current.current.library.draftLinkTargets(draft.tree, { id: pageId }, draft.title)
              : null,
          };
          setLinkPages(draft.pages);
          // Saves go as the web's do (`createPageWriter`): to the server, or
          // into this phone's queue offline, with no answer, or while the
          // page has a change waiting, which this opened on.
          // Online as reads go (`live`): a session opened offline and not yet
          // confirmed saves into the queue, as it may be about to lock.
          const writer = current.current.library
            .pageWriter(current.current.ctx, () => live(current.current))
            .draft(draft.ref, {
              seen: draft.waiting?.version ?? null,
              at: draft.waiting?.at ?? null,
            });
          drafts.current = writer;
          setFailure(draft.waiting?.failure ?? null);
          session.current = new EditSession(
            current.current.library.editing,
            draft.base,
            // As a live session's saves do, no link is renamed: the editor
            // holds the text as typed, and the next save builds on it. Each
            // version goes under the session's ID: one whose answer was lost
            // goes into the queue under it, or, answered unreadably, is sent
            // again under it, so it reads as its own (`duplicate`).
            (input) =>
              writer.save({
                renames: false,
                ...input,
                // The tree the editor offered links from, as the web's saves
                // take theirs: loaded again only where there is none.
                ...(linking.current.tree ? { tree: linking.current.tree } : {}),
              }),
            async (revisionId) => {
              const { library, ctx } = current.current;
              const { opened, region } = await library.openRevisionOf(
                ctx,
                draft.ref,
                'draft',
                revisionId,
                { fresh: true },
              );
              if (opened.kind !== 'current') throw new Error('Saved in a newer format');
              return { revisionId, region, payload: opened.payload };
            },
            (now, error) => {
              setStatus(now);
              setOnDevice(session.current?.onDevice ?? false);
              // The session ended by the server: signed out, as anywhere. At
              // once, so a lock or sign-out waiting for this save finds its
              // text being kept, if that is what comes of it (#1707).
              if (error instanceof ApiError && error.code === 'unauthenticated')
                current.current.signedOut();
              // Refused, as after a move or a share changed: saving stops
              // and the text stays, to copy or take to the browser. Only
              // what the server then says of the page, asked as the page's
              // screen asks (`pageInfo`), closes the editor: deleted, or no
              // longer this person's to edit, it is taken away, and what
              // wasn't saved is kept (#1395).
              if (now === 'error' && refused(error)) {
                if (!stoppedByRefusal.current) {
                  void pageInfo(current.current, spaceId, pageId).catch((asked: unknown) => {
                    // The session ended meanwhile: signed out, as anywhere.
                    if (asked instanceof ApiError && asked.code === 'unauthenticated')
                      current.current.signedOut();
                  });
                }
                stoppedByRefusal.current = true;
                setRefusal(true);
              }
            },
          );
          if (draft.waiting) {
            session.current.openedWaiting(
              new Map(draft.waiting.picks.map(([key, id]) => [key, id as PageId])),
            );
            setOnDevice(true);
          }
          // What the queue said while this loaded, as a change of its own
          // landing: heard now, so the editor goes on from it.
          for (const event of heardEarly.current.splice(0)) hearQueue(event);
          lookAtQueue();
        }
        setHtml(page);
        setPrepared(draft);
        // A reader now, as the server just said (`pageInfo` noted it): the page's screen shows the publication.
        if (draft.kind === 'readOnly') setLost(true);
        // Elsewhere now: edited there.
        if (draft.kind === 'moved') {
          replaceOwn(navigation, route, 'Edit', { spaceId: draft.spaceId, pageId: draft.pageId });
        }
      },
      (error: unknown) => {
        if (mine !== loads.current) return;
        // Refused by the server (`pageInfo` noted it): the page's screen says so.
        if (refused(error)) setLost(true);
        else if (error instanceof ApiError && error.code === 'unauthenticated') {
          current.current.signedOut();
        } else setFailed(true);
      },
    );
  }, [pageInfo, spaceId, pageId, navigation]);
  useEffect(() => {
    open();
    return () => {
      loads.current += 1;
      session.current?.close();
      // Files its page hadn't asked for yet: the app's access to them goes too.
      given.current.gone();
      images.current.closed = true;
      for (const wake of images.current.waiting.splice(0)) wake();
    };
  }, [open]);

  // Taken away since it opened, as a share ended or made this person a reader.
  useSyncExternalStore(onWithdrawn, withdrawnCount);
  const taken = takenAway(tools.ctx, pageId);
  // Once taken away, for good: the person decides what becomes of the text
  // it held, whatever comes after.
  const latched = useRef(false);
  if (lost || (taken !== undefined && taken.at > openedAt.current)) latched.current = true;
  const withdrawn = latched.current;
  // Once taken away: saving stops at once and the editor is covered; the
  // text it holds is read before it goes, and text typed and not saved
  // stays the person's own to copy until they discard it.
  const [released, setReleased] = useState(false);
  // Free to go: nothing kept back, or what was is copied or discarded.
  const [free, setFree] = useState(false);
  useEffect(() => {
    if (free && withdrawn) navigation.goBack();
  }, [free, withdrawn, navigation]);
  // The change waiting here was dropped (Discard): gone, once leaving no longer asks.
  const [dropped, setDropped] = useState(false);
  useEffect(() => {
    if (free && dropped) navigation.goBack();
  }, [free, dropped, navigation]);
  // Dropping it from here (`dropped`), which the queue then says too.
  const dropping = useRef(false);
  // Opened again on the draft as it is now (`reopenFresh`).
  const [reopening, setReopening] = useState(false);
  useEffect(() => {
    if (free && reopening) navigation.replace('Edit', { spaceId, pageId });
  }, [free, reopening, navigation, spaceId, pageId]);
  useEffect(() => {
    if (!withdrawn) return;
    let live = true;
    // Files still to be added go with the page, which asks for none now.
    if (given.current.gone()) Alert.alert(current.current.words.edit.fileNotAdded);
    images.current.closed = true;
    for (const wake of images.current.waiting.splice(0)) wake();
    // Its text read and kept, once, however else it is taken away
    // (`rescueEdits`); then the editor goes.
    void rescueEdits(registered.current ?? undefined).then(() => {
      if (!live) return;
      setReleased(true);
      setFree(true);
    });
    return () => {
      live = false;
    };
  }, [withdrawn]);

  // Back online, what failed is saved again, and a while after a save the
  // server failed while it answered others (#1688).
  useEffect(() => {
    const again = () => {
      if (
        tools.connection.get().online &&
        session.current?.status === 'error' &&
        !stoppedByRefusal.current
      ) {
        void session.current.retry();
      }
    };
    const stops = [tools.connection.subscribe(again), tools.connection.onAskAgain(again)];
    return () => {
      for (const stop of stops) stop();
    };
  }, [tools.connection]);

  // Merge… (ADR 0013): opening the versions, then shown in the editor's
  // page until saved or cancelled; and why the last couldn't be opened.
  const [merging, setMergingShown] = useState<'opening' | 'open' | null>(null);
  // As shown, read where a render's closure would be stale.
  const mergePhase = useRef<'opening' | 'open' | null>(null);
  const setMerging = useCallback((phase: 'opening' | 'open' | null) => {
    mergePhase.current = phase;
    setMergingShown(phase);
  }, []);
  const [mergeProblem, setMergeProblem] = useState<string | null>(null);
  // The draft the merge open reads as theirs, which its save goes on top of,
  // and the links it chose a page for since the merge's base (#1296).
  const mergeOver = useRef<{ over: EditBase; links: ReadonlySet<string> } | null>(null);
  // Each opening, so one the person left meanwhile shows nothing.
  const mergeOpening = useRef(0);
  // Theirs' files, whose pictures the merge shows too.
  const mergeFiles = useRef<AttachmentRef[]>([]);

  // Drawn afresh after its renderer ended (`redraw`).
  const [drawn, setDrawn] = useState(0);
  // Whether the editor's page said it is there, for Merge…, which it shows.
  const [ready, setReady] = useState(false);
  const renderer = useRef(0);
  const redraw = () => {
    renderer.current += 1;
    scripts.gone();
    // A plugin's change the page that went never answered: not taken.
    for (const took of revisions.current.values()) took(false);
    revisions.current.clear();
    readied.current = false;
    setReady(false);
    loaded.current = false;
    // The images the renderer that ended was given went with it.
    const before = images.current;
    before.closed = true;
    for (const wake of before.waiting.splice(0)) wake();
    images.current = { taken: 0, reading: 0, closed: false, waiting: [] };
    // What it was adding went with it, and a merge it showed.
    adding.current.count = 0;
    if (given.current.gone()) Alert.alert(words.edit.fileNotAdded);
    stir();
    mergeOpening.current += 1;
    mergeOver.current = null;
    setMerging(null);
    setDrawn((count) => count + 1);
  };
  const post = useCallback(
    (message: unknown) => {
      const text = JSON.stringify(JSON.stringify(message));
      scripts.run(`window.wikistowReceive(${text}); true;`);
    },
    [scripts],
  );
  // Its diagrams, query tables and references to other pages (`useEditorParts`).
  const [openedIn, setOpenedIn] = useState(-1);
  // Its plugins (#1270): a handle's read gets the draft with what was typed
  // saved first, as the web's draft view gives it (`drafts.ts`).
  const pluginHeard = usePagePlugins(tools.plugins, {
    post,
    ready: openedIn === drawn,
    drawn,
    place: {
      page: { spaceId, pageId },
      // What the editor holds, saved first, as Comment saves it: only a
      // version the server holds, with all of it, is read.
      read: async (from) => {
        const editing = session.current;
        const closed = () => new PluginRefusal('unloaded', 'The draft view was closed');
        if (!editing || editing.closed || !tools.plugins) throw closed();
        let spoke = false;
        try {
          spoke = await settle();
        } finally {
          resume();
        }
        if (editing.closed || session.current !== editing) throw closed();
        const saved = spoke ? editing.savedVersion() : null;
        if (!saved)
          throw editing.onDevice
            ? new PluginRefusal(
                'unsupported',
                'This draft has changes saved on this device only. Try again once they are sent.',
              )
            : new PluginRefusal('failed', 'The draft couldn’t be saved');
        return tools.plugins.readVersion(from, { spaceId, pageId }, 'draft', saved.revisionId);
      },
      // In the editor's place, so leaving saves and asks as it does (`usePreventRemove`).
      open: (page) =>
        navigation.replace('Page', {
          spaceId: page.spaceId as SpaceId,
          pageId: page.pageId as PageId,
          title: '',
          emoji: null,
          ...(page.version && { view: page.version }),
        }),
      // A page a plugin moved to the trash: every screen reading it goes;
      // an editor of it learns it is gone as when anyone deletes it.
      left: (page) => leavePage(navigation, page.pageId),
      // One of a plugin's pages, on a tap in its toolbar button or block
      // (#1401): in the editor's place, as a page opens. Never for its start,
      // which would take the editor away as it opens: that waits for another
      // page, and isn't used up here.
      openView: (view, why) => {
        if (!why.activated) {
          if (why.starting) return false;
          throw notOpened();
        }
        if (!navigation.isFocused()) return false;
        navigation.replace('PluginView', view);
        return true;
      },
    },
  });
  // A palette chosen while the editor is open: its page follows.
  const pageOpen = openedIn === drawn;
  // On Android the picker is another app's screen. Where leaving the app
  // locks the vault, the app opens it for the editor's page, and keeps what
  // was chosen until the unlock (#1891); elsewhere the page opens its own,
  // which on Android offers the camera too.
  const locksOnLeaving = useSyncExternalStore(picks.subscribe, () => picks.locksOnLeaving);
  const appPicker = Platform.OS === 'android' && locksOnLeaving;
  useEffect(() => {
    if (pageOpen) post({ type: 'appPicker', on: appPicker });
  }, [pageOpen, appPicker, post]);
  useEffect(() => {
    if (pageOpen) post({ type: 'look', palette: colors.palette, theme: themeCss });
  }, [pageOpen, colors.palette, themeCss, post]);
  // The cover's sheet (#1244), and the cover as last changed there, which it shows.
  const [coverOpen, setCoverOpen] = useState(false);
  const [, setCoverShown] = useState<ShownCover | null>(null);
  // The banner and icon choices made here, counted, so an upload that ends
  // after one doesn't undo it (#1363), as the web's `useCoverEditor` counts them.
  const coverChoices = useRef({ banner: 0, icon: 0 });
  const parts = useEditorParts(tools, {
    post,
    spaceId: prepared?.kind === 'draft' ? prepared.ref.spaceId : null,
    ready: openedIn === drawn,
    drawn,
    tree: () => linking.current.tree,
  });

  // Lock and sign-out ask it first. Kept, so what takes this page alone
  // away keeps this editor's text alone (`rescueEdits`).
  const registered = useRef<OpenEditor | null>(null);
  // The editor's text as it is now: the visual editor says an edit only once checked.
  const reads = useRef(new Map<number, (said: Said | null) => void>());
  // The text the editor said when `settle` last asked: what a plugin's change is made on.
  const lastRead = useRef<string | null>(null);
  // All of what it holds: the text, the title as typed, and what was typed in an open merge.
  const readAll = useCallback(
    // `settled`: work under way goes in first, as for a plugin's change
    // (#1270); `pastes`, only a long paste still being checked, as every
    // save of all it holds reads it (`settleEditor`), and recovery (#1395),
    // not files being added, which may take minutes.
    (settled: boolean | 'pastes' = false) =>
      new Promise<Said | null>((resolve) => {
        if (!readied.current) return resolve(null);
        const id = reads.current.size + Date.now();
        reads.current.set(id, resolve);
        post({ type: 'read', id, ...(settled && { settled }) });
        // In the background too, as a lock on leaving reads it (#1910).
        runAfter(() => {
          if (reads.current.delete(id)) resolve(null);
        }, READ_MS);
      }),
    [post],
  );
  // What the editor's page said of a plugin's change (`revise`), by its number.
  const revisions = useRef(new Map<number, (ok: boolean) => void>());
  // The plugins' calls on the draft, taken in turn (`nextTurn`).
  const turns = useRef<Promise<void>>(Promise.resolve());
  /**
   * Wait for files being added, until their links are in the text; true if
   * some are still being added, as when `hurry` (Lock and Sign out) waits
   * for none, or the editor stopped short and never said it was done.
   */
  const filesIn = useCallback(async (hurry: boolean): Promise<boolean> => {
    let stalled = false;
    for (;;) {
      if (hurry && (uploads.current.size > 0 || adding.current.count > 0)) {
        stalled = true;
        break;
      }
      if (uploads.current.size > 0) {
        await Promise.allSettled([...uploads.current]);
        continue;
      }
      const now = adding.current;
      if (now.count === 0) break;
      // An editor that stopped short never says it's done: what it holds
      // then may lack links, and isn't counted as said.
      const left = now.moved + ADDING_WAIT - Date.now();
      if (left <= 0) {
        stalled = true;
        break;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      await new Promise<void>((resolve) => {
        now.waiting.push(resolve);
        timer = setTimeout(resolve, left);
      });
      clearTimeout(timer);
    }
    return stalled;
  }, []);
  /** Save what the editor holds now, a long paste still being checked too (`settleEditor`). */
  const settle = useCallback(
    async (how?: Parameters<typeof settleEditor>[1]): Promise<boolean> => {
      const editing = session.current;
      if (!editing) return true;
      return settleEditor(
        {
          filesIn,
          // `resume` lets go.
          hold: () => post({ type: 'hold', on: true }),
          read: async (work) =>
            (lastRead.current = (await readAll(work === 'all' ? true : work))?.markdown ?? null),
          open: () => readied.current,
          edit: (text) => editing.edit(text),
          flush: () => editing.flush(),
        },
        how,
      );
    },
    [readAll, post, filesIn],
  );
  // Not once its text is being kept to copy (`rescueEdits`): what was typed
  // after that read would go with the editor.
  const resume = useCallback(() => {
    if (registered.current && beingKept(registered.current)) return;
    post({ type: 'hold', on: false });
  }, [post]);

  // Plugins change the draft through the editor (#1270), as the web's change
  // one open in its draft view: what is typed is saved first, and the
  // change is the person's next edit, saved at once, shown in the editor.
  const draftRef = prepared?.kind === 'draft' ? prepared.ref : null;
  useEffect(() => {
    if (!draftRef) return;
    const closed = () => new PluginRefusal('unloaded', 'The draft view was closed');
    const changedSince = () =>
      new PluginRefusal('conflict', 'This draft changed since that revision; read it again');
    /** Why what the editor holds isn't saved, as the plugin is told. */
    const notSaved = (editing: EditSession) =>
      editing.status === 'conflict'
        ? new PluginRefusal('conflict', 'Someone saved this page since that revision')
        : new PluginRefusal('failed', 'The draft couldn’t be saved');
    /**
     * Save what the editor holds, a paste still being checked first, and
     * keep it held: the session, once all of it is saved; refused (and let
     * go) otherwise, or while a merge is open, the person's choices.
     */
    const held = async () => {
      const editing = session.current;
      if (!editing || editing.closed) throw closed();
      try {
        const spoke = await settle({ work: 'all' });
        if (editing.closed || session.current !== editing) throw closed();
        if (mergePhase.current) throw changedSince();
        if (!spoke || !editing.done) throw notSaved(editing);
        return editing;
      } catch (error) {
        resume();
        throw error;
      }
    };
    /**
     * The plugins' calls on this draft, one at a time, each to its end, so
     * one never checks a base another is about to change: the turn they
     * wait for, and what ends this one.
     */
    const nextTurn = (): Promise<() => void> => {
      let end!: () => void;
      const mine = new Promise<void>((resolve) => {
        end = resolve;
      });
      const before = turns.current;
      turns.current = before.then(() => mine);
      return before.then(() => end);
    };
    const closeDraft = draftOpened({
      page: draftRef,
      flush: async () => {
        const end = await nextTurn();
        try {
          await held();
          resume();
        } finally {
          end();
        }
      },
      revise: async (base, changes, live) => {
        const end = await nextTurn();
        try {
          // Turned off while it waited its turn: nothing changes.
          if (!live()) throw new PluginRefusal('unloaded', 'The plugin was turned off');
          // The editor's page it reads: one drawn afresh meanwhile never got its text.
          const drawnAt = renderer.current;
          const editing = await held().catch((error: unknown) => {
            // Its read cut short by the page going: the draft is to be read again.
            throw renderer.current !== drawnAt ? changedSince() : error;
          });
          // Drawn afresh while it read, its new page still opening: read again.
          if (renderer.current !== drawnAt) {
            resume();
            throw changedSince();
          }
          try {
            if (editing.onDevice)
              throw new PluginRefusal(
                'unsupported',
                'This draft has changes saved on this device only. Try again once they are sent.',
              );
            const saved = editing.savedVersion();
            if (!saved) throw notSaved(editing);
            if (saved.revisionId !== base) throw changedSince();
            const from = lastRead.current;
            if (from === null) throw notSaved(editing);
            // One too large is refused before the editor's page shows it.
            editing.fits(changes);
            // Turned off while what was typed saved: nothing changes.
            if (!live()) throw new PluginRefusal('unloaded', 'The plugin was turned off');
            // Drawn afresh meanwhile, as after its WebView went: what was read is gone.
            if (renderer.current !== drawnAt || !readied.current) throw changedSince();
            // The editor's page takes it only while its text is what was
            // read, with no paste still being checked, and says so: its
            // answer decides, or the page going (`redraw`), never a timer.
            const id = Date.now() + revisions.current.size;
            const took = await new Promise<boolean>((resolve) => {
              revisions.current.set(id, resolve);
              post({
                type: 'revise',
                id,
                from,
                ...(changes.title !== undefined && { title: changes.title }),
                ...(changes.markdown !== undefined && { markdown: changes.markdown }),
              });
            });
            if (!took || editing.closed || session.current !== editing) throw changedSince();
            if (changes.title !== undefined) titled.current = true;
            await editing.revise(changes);
            const now = editing.savedVersion();
            if (!now) throw notSaved(editing);
            return now.revisionId;
          } finally {
            resume();
          }
        } finally {
          end();
        }
      },
    });
    return () => {
      closeDraft();
      // Closed with a change asked of its page: not taken.
      for (const took of revisions.current.values()) took(false);
      revisions.current.clear();
    };
  }, [draftRef, settle, resume, post]);

  // Whether the editor said its text when last asked.
  const answered = useRef(true);
  useEffect(
    () =>
      editorOpened(
        (registered.current = {
          settle: async () => {
            answered.current = await settle({ hurry: true });
          },
          // A merge open is the person's choices, not saved anywhere yet.
          unsaved: () =>
            !answered.current || !(session.current?.done ?? true) || mergePhase.current === 'open',
          close: () => session.current?.close(),
          resume,
          capture: async () => {
            post({ type: 'hold', on: true });
            const editing = session.current;
            if (!editing) return null;
            const held = editing.unsaved();
            const heldTitle = editing.title;
            // Nothing more saved meanwhile: what it holds is what is kept.
            editing.close();
            // A long paste still being checked goes in first, and the title as
            // typed, and what was typed in a merge left open, which only the
            // editor's page holds (#1395, #1290). Read at once too, for a
            // paste whose check outlasts the read: what the page holds now,
            // not what was last said.
            const [settledRead, nowRead] = await Promise.all([readAll('pastes'), readAll()]);
            const said = settledRead ?? nowRead;
            return keptOf(
              {
                text: said?.markdown ?? held ?? editing.saved,
                title: said?.title ?? heldTitle,
                places: said?.places ?? [],
              },
              { text: editing.saved, title: editing.savedTitle },
            );
          },
          pageId,
        }),
      ),
    [settle, resume, post, readAll, pageId],
  );

  // Leaving saves what the editor holds; what still isn't saved is asked about.
  // Taken away, it stays until what it held is copied or discarded
  // (`released`, then `free`), as the recovery asks.
  const guarding = prepared?.kind === 'draft' && !free;
  // One at a time: Back pressed again while it saves or asks asks nothing more.
  const leavingNow = useRef(false);
  const askToDrop = useAskToDrop();
  usePreventRemove(guarding, ({ data }) => {
    if (withdrawn || leavingNow.current) return;
    leavingNow.current = true;
    void (async () => {
      const spoke = await settle();
      // Taken away, or signed out, meanwhile: the recovery decides.
      const decided = () =>
        latched.current || (registered.current !== null && beingKept(registered.current));
      if (decided()) return;
      // A merge open is the person's choices, not saved anywhere yet.
      const saved = spoke && (session.current?.done ?? true) && mergePhase.current !== 'open';
      if (!saved) {
        const drop = await askToDrop(words, words.edit.leaveUnsaved);
        if (decided()) return;
        if (!drop) return resume();
        session.current?.close();
      }
      navigation.dispatch(data.action);
    })().finally(() => {
      leavingNow.current = false;
    });
  });
  // What was saved shows on the page once it is back. A page load still
  // running from before is given up first: one asked as Edit turned the
  // page to its draft has no data yet, which an invalidation alone would
  // reuse, and it may hold the draft from before these saves.
  useEffect(
    () => () => {
      void queries
        .cancelQueries({ queryKey: ['page'] })
        .then(() => queries.invalidateQueries({ queryKey: ['page'] }));
      // A title typed shows in the space's tree, which lists the draft's:
      // loaded again once any was, even typed back, as a save between may
      // have shown another meanwhile.
      if (titled.current) void treeChanged(queries, spaceId);
    },
    [queries, spaceId],
  );

  // iOS's own buttons (#1518), once the editor has opened on the draft.
  useNativeHeader(navigation, {
    right:
      openedIn === drawn
        ? [
            ...(merging === null
              ? [
                  {
                    kind: 'button' as const,
                    key: 'cover',
                    label: `${words.looks.icon}, ${words.looks.banner}`,
                    symbol: 'photo' as const,
                    run: () => setCoverOpen(true),
                  },
                ]
              : []),
            {
              kind: 'button',
              key: 'find',
              label: words.reader.find,
              symbol: 'magnifyingglass',
              run: () => post({ type: 'find' }),
            },
          ]
        : [],
  });
  useEffect(() => {
    navigation.setOptions({
      title: words.edit.edit,
      // Find on page, with replace, as the web's editor has it (`FindBar`):
      // once the editor has opened on the draft and can take it.
      headerRight: () =>
        !NATIVE_HEADER &&
        openedIn === drawn && (
          <View style={styles.headerButtons}>
            {/* The page's emoji and banner, as the web's draft view changes them (#1244):
                not during a merge, whose save decides what the draft is. */}
            {merging === null && (
              <Pressable
                testID="edit-cover"
                accessibilityRole="button"
                accessibilityLabel={`${words.looks.icon}, ${words.looks.banner}`}
                onPress={() => setCoverOpen(true)}
                hitSlop={12}
              >
                <Ionicons name="image-outline" size={22} color={colors.primary} />
              </Pressable>
            )}
            <Pressable
              testID="edit-find"
              accessibilityRole="button"
              accessibilityLabel={words.reader.find}
              onPress={() => post({ type: 'find' })}
              hitSlop={12}
            >
              <Ionicons name="search-outline" size={22} color={colors.primary} />
            </Pressable>
          </View>
        ),
    });
  }, [navigation, words, post, openedIn, drawn, colors.primary, merging]);

  // A change of the cover, into the draft with the next save, as the web's
  // pickers revise it (`useCoverEditor`): not while saving has stopped, as
  // at a conflict, nor while a merge opens or shows, where the merge decides
  // what the draft is.
  const changeCover = (changes: CoverChanges) => {
    const editing = session.current;
    if (!editing || editing.status === 'conflict' || stoppedByRefusal.current) return;
    if (mergePhase.current) return;
    try {
      editing.setCover(changes);
    } catch {
      // Not valid, as an emoji this app doesn't take: nothing changed.
      return;
    }
    if ('banner' in changes) coverChoices.current.banner += 1;
    // Removing the emoji alone keeps the image, as on the web.
    if (changes.emoji || 'icon' in changes || 'symbol' in changes) coverChoices.current.icon += 1;
    noteActivity();
    // The page's emoji and icon show in the space's tree, which lists the draft's,
    // and its image hides its icon there.
    if ('emoji' in changes || 'symbol' in changes || 'icon' in changes) titled.current = true;
    // The editor's Attachments panel leaves out what the cover shows, and only that.
    post({ type: 'cover', cover: editing.extensions['wikistow.cover'] ?? null });
    setCoverShown(editing.cover);
  };

  // An image for the cover's banner or icon (#1363), from the tap on
  // Upload on: picked from the phone's photos, made ready on the phone
  // (`image-prep.ts`), sealed and uploaded for the draft, as the editor's
  // files are, then shown, as the web's `useCoverEditor` does. It is the
  // latest choice of its kind from the tap: a later banner or icon choice
  // overtakes it, and it then adds nothing, as where saving stopped, a
  // merge began, the editor went, or the picker that asked is gone
  // (`wanted`). Leaving waits for it once it has its image. While the
  // phone's picker is up, a lock goes ahead: a pick that lands after it is
  // kept, and goes on once the vault opens again (`picks`, #1378), with
  // `picked`. True once shown; false for none picked or overtaken. Rejects
  // with a message to show.
  const uploadCover = (
    kind: 'banner' | 'icon',
    wanted: () => boolean = () => true,
    // An icon already in the space (#1412), its bytes kept as they are.
    chosen?: ReadyImage<IconMediaType>,
    // A photo picked before a lock, going on now (#1378).
    picked?: PickedPicture,
  ): Promise<boolean> => {
    const editing = session.current;
    coverChoices.current[kind] += 1;
    const choices = coverChoices.current[kind];
    // Saving stopped (someone else's save, a refusal), a merge, the session
    // closed (as by Lock), or the editor gone.
    const stopped = () =>
      !editing ||
      session.current !== editing ||
      !editing.canAttach() ||
      editing.status === 'conflict' ||
      stoppedByRefusal.current ||
      mergePhase.current !== null;
    const overtaken = () => coverChoices.current[kind] !== choices || !wanted();
    // One of the editor's uploads once it has its image, as its files are:
    // leaving and a merge wait for it, and Lock and Sign out count it as
    // not saved. Not while the picker is up.
    let finish = () => {};
    const tracked = new Promise<void>((resolve) => (finish = resolve));
    let counted = false;
    const count = () => {
      if (counted) return;
      counted = true;
      uploads.current.add(tracked);
      stir();
    };
    const work = (async (): Promise<boolean> => {
      let picture: PickedPicture | null = picked ?? null;
      if (prepared?.kind !== 'draft' || !editing || stopped() || !editing.canAttach()) {
        picture?.release();
        throw new Error(words.edit.fileNotAdded);
      }
      try {
        let ready: ReadyImage;
        if (chosen && kind === 'icon') {
          count();
          ready = chosen;
        } else {
          if (!picture) {
            // Kept for after the unlock if the vault locks meanwhile: none here, then.
            picture = await picks.pick(
              {
                kind: 'cover',
                spaceId,
                pageId,
                cover: kind,
                was: coverMark(editing.cover),
              },
              pickPicture,
              (kept) => kept.release(),
            );
          }
          if (!picture || overtaken()) return false;
          count();
          ready = kind === 'banner' ? await bannerImage(picture) : await iconImage(picture);
        }
        const writer = drafts.current;
        if (overtaken()) return false;
        if (!writer || stopped()) throw new Error(words.edit.fileNotAdded);
        // As the draft saves: to the server, or kept in this phone's queue
        // until its change is sent.
        const ref = await writer.attach(ready);
        if (stopped() || overtaken() || !editing.canAttach(ref)) {
          // Kept in the queue if it went there: let go of, as the server sweeps one.
          void current.current.ctx.keptContent?.queue.sent([ref]).catch(() => {});
          if (overtaken()) return false;
          throw new Error(words.edit.fileNotAdded);
        }
        editing.setCover(
          kind === 'banner'
            ? { banner: { kind: 'image', attachmentId: ref.id, focal: 50 } }
            : { icon: { attachmentId: ref.id }, symbol: null },
          ref,
        );
        files.current = [...files.current, ref];
        noteActivity();
        // The page's image shows in the space's tree, which lists the draft's.
        if (kind === 'icon') titled.current = true;
        post({ type: 'cover', cover: editing.extensions['wikistow.cover'] ?? null, added: [ref] });
        setCoverShown(editing.cover);
        return true;
      } catch (error) {
        if (error instanceof ApiError && error.code === 'unauthenticated') {
          current.current.signedOut();
          throw new Error(words.edit.fileNotAdded);
        }
        throw new Error(refusalText(words, error) ?? fileProblem(words, error));
      } finally {
        picture?.release();
      }
    })();
    void work.then(finish, finish);
    void tracked.then(() => {
      if (!counted) return;
      uploads.current.delete(tracked);
      stir();
    });
    return work;
  };

  // A photo picked for the banner or icon before the vault locked (#1378),
  // going on once the draft is open in the editor; let go of if it never is.
  // What stops it is said only while the editor is still there.
  const shownHere = useRef(true);
  useEffect(
    () => () => {
      shownHere.current = false;
    },
    [],
  );
  // Files for the page that can't be added now are said: the person was told they were kept.
  const letGoOf = (place: PickPlace | null) => {
    if (place?.kind === 'files') Alert.alert(words.edit.fileNotAdded);
  };
  // A page this editor can't edit, as one in a newer format: the photo goes.
  const resumedId = route.params.resumed;
  useEffect(() => {
    if (resumedId && prepared && prepared.kind !== 'draft') letGoOf(picks.drop(resumedId));
  }, [resumedId, prepared]);
  /**
   * Files chosen in the app's picker, to the editor's page, which adds them
   * as those of its own: where its control `asked` puts them, or, chosen
   * before a lock, at the end. Being added from now on, which leaving and
   * the locks go by; the page says when they no longer are (`adding`).
   */
  const giveFiles = (chosen: PickedFiles, asked: { id: number; renderer: number } | null) => {
    const there =
      shownHere.current &&
      readied.current &&
      !latched.current &&
      (asked === null || asked.renderer === renderer.current);
    if (!there) {
      chosen.release();
      Alert.alert(words.edit.fileNotAdded);
      return;
    }
    adding.current.count += 1;
    stir();
    noteActivity();
    post({ type: 'chosen', id: asked?.id ?? null, keys: given.current.give(chosen.files) });
  };
  // The editor's page asked for files (`appPicker`). Kept for after the
  // unlock if the vault locks meanwhile: this editor is gone then.
  const choosing = useRef(false);
  const chooseFiles = async (id: number) => {
    // One picker at a time: a second tap's would leave the first's choice unheard.
    if (prepared?.kind !== 'draft' || choosing.current) return;
    choosing.current = true;
    const asked = { id, renderer: renderer.current };
    const chosen = await picks
      .pick({ kind: 'files', ...prepared.ref }, pickFiles, (kept) => kept.release())
      .finally(() => (choosing.current = false));
    if (chosen) giveFiles(chosen, asked);
    else if (asked.renderer === renderer.current) post({ type: 'chosen', id, keys: [] });
  };
  useResumedPick<PickedPicture | PickedFiles>(
    route.params.resumed,
    RESUMED,
    prepared?.kind === 'draft' && ready,
    ({ place, value }) => {
      if ('files' in value) return giveFiles(value, null);
      if (place.kind !== 'cover') return value.release();
      // Someone changed the cover since the photo was picked: theirs stays, as the editor's would.
      if (!session.current || coverMark(session.current.cover) !== place.was) {
        value.release();
        Alert.alert(words.picks.coverChanged);
        return;
      }
      uploadCover(place.cover, () => shownHere.current, undefined, value).catch(
        (error: unknown) => {
          if (shownHere.current && error instanceof Error) Alert.alert(error.message);
        },
      );
    },
    // Gone since, as for a later pick: said, as the locked screen told of it.
    () => Alert.alert(words.edit.fileNotAdded),
    letGoOf,
  );

  // A file the person chose in the editor: sealed and uploaded for the
  // draft, then listed in its next save (`EditSession.attach`).
  const add = async (file: FileToAdd | null, asking: number): Promise<AttachmentRef | null> => {
    const editing = session.current;
    if (prepared?.kind !== 'draft' || !editing) return null;
    try {
      // None while saving has stopped (someone else's save, a refusal), past
      // a version's count, or too large: refused before it is decoded.
      const stopped = () => editing.status === 'conflict' || stoppedByRefusal.current;
      if (!file || stopped() || !editing.canAttach()) {
        file?.release?.();
        throw new Error('Not taken');
      }
      const input = await file.read(FILE_LIMIT).finally(() => file.release?.());
      const writer = drafts.current;
      // Reading one chosen in the app's picker takes a while: asked again.
      if (!writer || stopped() || !editing.canAttach()) throw new Error('Not taken');
      // As the draft saves: to the server, or kept in this phone's queue
      // until its change is sent.
      const ref = await writer.attach(input);
      // Listed only if the draft can still be saved with it; else it is let
      // go, and the server sweeps a file no version lists.
      // Saving may have stopped meanwhile, or the editor that asked ended,
      // and with it the link it would put in.
      if (stopped() || asking !== renderer.current || !editing.canAttach(ref)) {
        // Kept in the queue if it went there: let go of, as the server sweeps one.
        void current.current.ctx.keptContent?.queue.sent([ref]).catch(() => {});
        throw new Error('Not taken');
      }
      files.current = [...files.current, ref];
      editing.attach(ref);
      return ref;
    } catch (error) {
      if (error instanceof ApiError && error.code === 'unauthenticated') {
        current.current.signedOut();
      } else {
        Alert.alert(fileProblem(words, error));
      }
      return null;
    }
  };

  // What links may name now, and the table the next save starts from, as the editor shows them.
  const linksNow = () => {
    const { pages, targets } = linking.current;
    const table =
      session.current?.links(targets) ?? new Map(prepared?.kind === 'draft' ? prepared.table : []);
    // Online only: a page is made on the server (`createPage`).
    const canCreate =
      prepared?.kind === 'draft' &&
      live(current.current) &&
      madeIn(linking.current.tree, prepared.ref.pageId) !== null;
    // The page's folder as the tree has it, whose pages' keys Add property suggests.
    const entry = linking.current.tree?.pages.find((page) => page.id === pageId);
    return {
      pages,
      targets: targets ? [...targets] : null,
      table: [...table],
      canCreate,
      ...(entry && { parentId: entry.parentId }),
    };
  };
  // Given to the editor when it changed: a page made, a pick, or a save whose
  // table dropped a link's entry, its link gone from the text.
  const sendLinks = () => {
    const now = linksNow();
    const text = JSON.stringify(now);
    if (text === lastLinks.current) return;
    lastLinks.current = text;
    post({ type: 'links', ...now });
  };
  // This page's change waiting on this phone, as the queue sends it: what
  // landed is what the next save goes on top of, and one that stopped
  // asks the person (`failure`). Heard from the moment the screen opens,
  // before the draft is read: what comes while it loads waits for the
  // editor (`heardEarly`), so none of it is missed.
  const lookAtQueue = () => {
    const queue = current.current.ctx.keptContent?.queue;
    if (!queue) return;
    void queue
      .entryNow(pageId)
      .then((entry) => {
        const editing = session.current;
        if (!editing || editing.closed) return;
        setFailure(entry?.failure ?? null);
        // The session too, which the status follows after each save.
        editing.onDevice = entry !== null;
        setOnDevice(entry !== null);
      })
      .catch(() => {});
  };
  const hearQueue = (event: queueOperations.QueueEvent) => {
    if (event.kind === 'landed') {
      if (event.pageId !== pageId) return;
      const shown = (drafts.current?.showed(event) ?? 'held') === 'held';
      session.current?.landed(event.revisionId, { shown });
      lookAtQueue();
    } else if (event.kind === 'saved') {
      if (event.entry.id === pageId) setFailure(event.entry.failure);
    } else if (event.kind === 'discarded' && event.pageId === pageId) {
      // Dropped elsewhere (under You): what this editor holds went with it,
      // save what it couldn't save into it (as when the phone's storage
      // refused), which is kept to copy, as text the server wouldn't take
      // is (`rescueEdits`). It opens again on the draft as the server has it.
      if (!dropping.current) void rescueEdits(registered.current ?? undefined).finally(reopenFresh);
    } else {
      lookAtQueue();
    }
    // A change waiting here for the space, made, moved, renamed or deleted
    // here, or one that went or stopped: links follow the tree as it is now,
    // with what waits applied (#1315), whether the Pages tab's tree loads
    // again or not.
    if ((event.kind === 'changed' || event.kind === 'sent') && event.spaceId) {
      reloadLinksNow.current(event.spaceId);
    }
  };
  // Opened again from the start, on the draft as it is now, this editor's
  // session closed first so nothing it holds is saved or asked about.
  const reopenFresh = () => {
    session.current?.close();
    setFree(true);
    setReopening(true);
  };
  useEffect(() => {
    const queue = current.current.ctx.keptContent?.queue;
    if (!queue) return;
    return queue.subscribe((event) => {
      if (!session.current) heardEarly.current.push(event);
      else hearQueue(event);
    });
    // Once, for the screen: what it calls reads only refs and setters.
  }, []);

  // Going offline or back: Create page is offered only online (`canCreate`),
  // as this render says it, not the first's.
  const sendLinksNow = useRef(sendLinks);
  sendLinksNow.current = sendLinks;
  useEffect(
    () =>
      current.current.connection.subscribe(() => {
        if (readied.current) sendLinksNow.current();
      }),
    [],
  );

  // After each save: its table keeps only the entries its links use.
  useEffect(() => {
    if (status === 'saved' && readied.current) sendLinks();
  }, [status]);
  // The space's tree loaded again for the Pages tab, as when the person
  // comes back, it changed elsewhere, or something was made here: links
  // here follow it, read again as `reloadLinks` reads it, never taken from
  // the tab's data, which may be a kept tree missing pages.
  useEffect(() => {
    if (prepared?.kind !== 'draft') return;
    const { spaceId } = prepared.ref;
    return queries.getQueryCache().subscribe((event) => {
      const [kind, space] = event.query.queryKey as unknown[];
      if (event.type !== 'updated' || event.action.type !== 'success') return;
      if (kind === 'tree' && space === spaceId) void reloadLinks();
    });
  }, [prepared, queries]);

  // The space's tree loaded again, from the server or offline as kept, with
  // what waits on this phone: what links may name now,
  // and the tree saves work links out from, as the web's take its newest.
  // The latest asked for stands: one asked before it waits for it, so an
  // older answer can't put an older tree back. Pages made here that it
  // lists are made: the links written for them mean them.
  // For what the queue tells, heard by the listener set once for the
  // screen: the latest render's, for the space it is editing in.
  // A queue's events come in runs (`changed` then `sent`): one reload for each run.
  const reloadQueued = useRef(false);
  const reloadLinksNow = useRef((spaceId: string) => {
    void spaceId;
  });
  const reloadLatest = useRef((): Promise<void> => Promise.resolve());
  reloadLinksNow.current = (spaceId: string) => {
    if (prepared?.kind !== 'draft' || prepared.ref.spaceId !== spaceId) return;
    if (reloadQueued.current) return;
    reloadQueued.current = true;
    queueMicrotask(() => {
      reloadQueued.current = false;
      void reloadLatest.current();
    });
  };
  /** What links may name goes by `fresh`, the space's tree as it is now. */
  const takeTree = (fresh: SpaceTree) => {
    const editing = session.current;
    if (prepared?.kind !== 'draft' || !editing || editing.closed) return;
    const { library } = current.current;
    linking.current = {
      tree: fresh,
      pages: library.reader.linkablePages(fresh),
      targets: library.draftLinkTargets(fresh, { id: prepared.ref.pageId }, prepared.title),
    };
    setLinkPages(linking.current.pages);
    // A query's folders as this tree names them, folders renamed since included.
    parts.treeChanged();
    for (const [key, made] of making.current) {
      if (!fresh.pages.some((page) => page.id === made.pageId)) continue;
      making.current.delete(key);
      // Even where another page this draft can't name has its title, as on the web.
      if (linking.current.targets?.has(made.pageId)) editing.chooseLink(key, made.pageId);
    }
    sendLinks();
  };
  // A tree read while what waits on this phone couldn't be listed gets it once it can (#1650).
  const takeLatest = useRef(takeTree);
  takeLatest.current = takeTree;
  useEffect(() => {
    if (prepared?.kind !== 'draft') return;
    return followUnreadTree(
      () => current.current,
      prepared.ref.spaceId,
      () => linking.current,
      (tree) => takeLatest.current(tree),
    );
  }, [prepared]);
  const reloadLinks = (): Promise<void> => {
    const editing = session.current;
    if (prepared?.kind !== 'draft' || !editing) return Promise.resolve();
    const asked = (refreshes.current += 1);
    linking.current = { ...linking.current };
    const reload = (async () => {
      let fresh: SpaceTree;
      try {
        // From the server once confirmed online, else what's kept, each
        // with what waits on this phone, as a page made offline since.
        fresh = await linkTree(current.current, prepared.ref.spaceId, live(current.current));
      } catch (error) {
        if (error instanceof ApiError && error.code === 'unauthenticated') {
          current.current.signedOut();
        }
        // The tree it had stays; a page made here keeps its IDs.
        return;
      }
      if (asked !== refreshes.current) return;
      if (session.current !== editing) return;
      takeTree(fresh);
    })();
    latestReload.current = reload;
    // Done once the latest asked for is, whichever that is by then.
    return (async () => {
      let waiting = reload;
      await waiting;
      while (latestReload.current !== waiting) {
        waiting = latestReload.current;
        await waiting;
      }
    })();
  };
  reloadLatest.current = reloadLinks;

  // A page made for a link to one that doesn't exist, next to this one, as
  // the web's editor makes it; the link then means it, where it may.
  const create = async (title: string) => {
    const editing = session.current;
    const { tree, pages } = linking.current;
    if (prepared?.kind !== 'draft' || !editing || !tree) return;
    // Made on the server: offline, not made, and the editor told it can't be.
    if (!live(current.current)) {
      Alert.alert(filled(words.edit.pageNotMade, { title: isolated(title) }));
      lastLinks.current = '';
      sendLinks();
      return;
    }
    // In the page's folder as the tree has it now: moved since it opened, there.
    const place = madeIn(tree, prepared.ref.pageId);
    if (!place) return;
    const { library, ctx } = current.current;
    const key = library.reader.linkKey({ target: title });
    // As the editor offers it: a title a link can be written with, that no
    // page a link here may name has.
    const taken = (pages ?? []).some(
      (page) =>
        linking.current.targets?.has(page.id as PageId) &&
        page.title !== null &&
        library.reader.linkKey({ target: page.title }) === key,
    );
    if (!library.writableInLink(title) || title.includes('/') || taken) return;
    const { spaceId } = prepared.ref;
    // A page made here whose tree didn't list it since is made again under
    // its IDs and title, which counts as made, however the title is typed now.
    const made = making.current.get(key) ?? {
      title,
      pageId: library.newPageId(),
      revisionId: library.editing.newRevisionId(),
    };
    making.current.set(key, made);
    try {
      await library
        .createPage(ctx, {
          spaceId,
          parentId: place.parentId,
          title: made.title,
          tree,
          pageId: made.pageId,
          revisionId: made.revisionId,
        })
        .catch((error: unknown) => {
          // Made before, its answer lost: made all the same.
          if (!(error instanceof ApiError && error.code === 'duplicate')) throw error;
        });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'unauthenticated') {
        current.current.signedOut();
      } else if (session.current === editing && !editing.closed) {
        // Not once the editor closed, as for Lock, which stopped it: the
        // title isn't shown over a locked vault.
        Alert.alert(filled(words.edit.pageNotMade, { title: isolated(made.title) }));
      }
      return;
    }
    void queries.invalidateQueries({ queryKey: ['tree', spaceId] });
    await reloadLinks();
  };

  const image = async (id: string): Promise<string | null> => {
    if (prepared?.kind !== 'draft') return null;
    const attachment = [...files.current, ...mergeFiles.current].find((each) => each.id === id);
    const given = images.current;
    if (!attachment || attachment.size > IMAGE_LIMIT) return null;
    while (given.reading >= IMAGES_AT_ONCE && !given.closed) {
      await new Promise<void>((resolve) => given.waiting.push(resolve));
    }
    // What it lists is set aside before it is read, so reads under way
    // count against the whole as much as those done.
    if (given.closed || given.taken + attachment.size > IMAGES_LIMIT) {
      // Its turn goes to the next waiting, which may fit.
      given.waiting.shift()?.();
      return null;
    }
    given.taken += attachment.size;
    given.reading += 1;
    let kept = 0;
    try {
      const { library, ctx } = current.current;
      const bytes = await library.readAttachment(ctx, prepared.ref, 'draft', attachment);
      if (given.closed || bytes.length > attachment.size) return null;
      kept = bytes.length;
      return `data:${attachment.mediaType};base64,${base64(bytes)}`;
    } catch (error) {
      // The session ended: signed out, as a save's would.
      if (error instanceof ApiError && error.code === 'unauthenticated') {
        // Through the account's own guard: so even after this screen is gone.
        current.current.signedOut();
      }
      return null;
    } finally {
      // Only what was given stays counted.
      given.taken -= attachment.size - kept;
      given.reading -= 1;
      given.waiting.shift()?.();
    }
  };

  const take = (event: WebViewMessageEvent) => {
    if (prepared?.kind !== 'draft') return;
    // The editor's page alone: nothing else ever loads here, but if it did it isn't heard.
    const { url } = event.nativeEvent;
    if (url !== EDITOR_BASE.slice(0, -1) && !url.startsWith(EDITOR_BASE)) return;
    scripts.heard(event);
    const message = messageOf(event.nativeEvent.data);
    if (!message) return;
    // Taken away: only the text asked for, to keep what wasn't saved, and
    // files' adding ending, which leaving may be waiting for.
    if (withdrawn && message.type !== 'text' && message.type !== 'adding') return;
    if (message.type === 'ready') {
      // Once for the page loaded: the draft goes to it alone.
      if (readied.current) return;
      readied.current = true;
      setReady(true);
      const links = linksNow();
      lastLinks.current = JSON.stringify(links);
      post({
        type: 'open',
        opening: {
          page: prepared.ref,
          // As typed, saved or not, as the text is.
          title: session.current?.title ?? prepared.title,
          // As last said, saved or not: drawn afresh, it carries on.
          markdown:
            session.current?.unsaved() ?? session.current?.saved ?? prepared.base.payload.markdown,
          attachments: files.current,
          cover:
            (session.current?.extensions ?? prepared.base.payload.extensions)['wikistow.cover'] ??
            null,
          ...links,
          language: look.current.language,
          palette: look.current.palette,
          theme: look.current.theme,
          // The draft opened, which plugins are told is shown (#1270).
          revision: session.current?.base ?? prepared.base.revisionId,
        },
      });
      parts.text(
        session.current?.unsaved() ?? session.current?.saved ?? prepared.base.payload.markdown,
      );
      setOpenedIn(drawn);
    } else if (message.type === 'changed') {
      // Typing in the editor makes no touch: it is someone using the app all
      // the same. A plugin's change said back (#1270) isn't.
      if (!message.plugin) noteActivity();
      session.current?.edit(message.markdown);
      parts.text(message.markdown);
    } else if (message.type === 'title') {
      if (!message.plugin) noteActivity();
      titled.current = true;
      session.current?.setTitle(message.title);
    } else if (message.type === 'remove') {
      // Out of the list the next save sends, and no longer shown in the editor.
      session.current?.removeAttachment(message.id);
      files.current = files.current.filter((ref) => ref.id !== message.id);
    } else if (message.type === 'wantIndex') {
      parts.want();
    } else if (message.type === 'wantHeadings') {
      parts.wantHeadings(message.pageId);
    } else if (message.type === 'diagram') {
      parts.draw(message);
    } else if (message.type === 'attachment') {
      // To the renderer that asked: one drawn afresh since asks again.
      const asking = renderer.current;
      void image(message.id).then((url) => {
        if (asking === renderer.current) post({ type: 'attachment', id: message.id, url });
      });
    } else if (message.type === 'upload') {
      // Answered to the renderer that asked: one drawn afresh since asks again.
      const asking = renderer.current;
      const file = 'key' in message ? given.current.take(message.key) : sentFile(message);
      const work = add(file, asking).then((ref) => {
        if (asking === renderer.current) post({ type: 'uploaded', id: message.id, ref });
      });
      // Leaving, Lock and Sign out wait for it, and the link the editor puts in.
      uploads.current.add(work);
      stir();
      void work.finally(() => {
        uploads.current.delete(work);
        stir();
      });
    } else if (message.type === 'choose') {
      void chooseFiles(message.id).catch(() => Alert.alert(words.edit.fileNotAdded));
    } else if (message.type === 'adding') {
      const now = adding.current;
      now.count = Math.max(0, now.count + (message.on ? 1 : -1));
      // Those the page never asked for, as where a merge refused them, which said so.
      if (now.count === 0) given.current.gone();
      stir();
    } else if (message.type === 'pick') {
      const editing = session.current;
      const pageId = message.pageId as PageId;
      const { pages, targets } = linking.current;
      const { library } = current.current;
      // Only a page a link here may name, and one a link written so could
      // mean: one of the pages of its title (`candidatesFor`).
      const [found] = library.resolveWikilinks(
        [
          {
            source: `[[${message.key}]]`,
            target: message.key,
            heading: null,
            shown: null,
            embed: false,
          },
        ],
        { pages: pages ?? [], selfId: prepared.ref.pageId },
      );
      const candidate =
        found?.targets.includes(pageId) &&
        library.reader.linkKey({ target: message.key }) === message.key;
      if (editing && targets?.has(pageId) && candidate) editing.chooseLink(message.key, pageId);
      // What it holds now, the pick refused too.
      lastLinks.current = '';
      sendLinks();
    } else if (message.type === 'create') {
      // Leaving waits for it, and for the link it picks.
      const work = create(message.title);
      uploads.current.add(work);
      stir();
      void work.finally(() => {
        uploads.current.delete(work);
        stir();
      });
    } else if (message.type === 'fileRefused') {
      Alert.alert(message.tooLarge ? words.edit.fileOverPhoneLimit : words.edit.fileNotAdded);
    } else if (message.type === 'merged') {
      saveMerge(message.payload);
    } else if (message.type === 'mergeCancelled') {
      if (!mergeOver.current) return;
      mergeOver.current = null;
      setMerging(null);
      if (message.why) setMergeProblem(words.merge[message.why]);
    } else if (message.type === 'mergeRefused') {
      // Still open, to copy from or cancel: why it can't be saved shows above it.
      if (mergeOver.current) setMergeProblem(words.merge.changed);
    } else if (message.type === 'comment') {
      commentOn(message);
    } else if (message.type === 'plugin') {
      pluginHeard(message);
    } else if (message.type === 'revised') {
      const took = revisions.current.get(message.id);
      revisions.current.delete(message.id);
      took?.(message.ok);
    } else {
      const resolve = reads.current.get(message.id);
      if (reads.current.delete(message.id)) resolve?.(message);
    }
  };

  // Comment in the editor's toolbar (#1259), as the web's draft view has
  // it: for an editor online, once no change of the page waits on this
  // phone, as the draft a quote names must hold its text.
  const online = useSyncExternalStore(tools.connection.subscribe, () => live(current.current));
  const commentable = online && !onDevice && prepared?.kind === 'draft';
  useEffect(() => {
    if (openedIn === drawn) post({ type: 'commentable', on: commentable });
  }, [commentable, openedIn, drawn, post]);
  // The sheet over the editor: the page as the server said when it opened
  // (published, and whether this person owns its space), and its passage.
  const [commenting, setCommenting] = useState<{
    page: CommentsPage;
    quote: boolean;
    owner: boolean;
  } | null>(null);
  // The pages the comments' wikilinks name: the space's, as the editor's links have them now.
  const [linkPages, setLinkPages] = useState<readonly LinkablePage[] | null>(null);
  /**
   * The draft is saved first, so the version the quote names holds its
   * text, as the web's `commentOn`; then the page's comments open with it.
   */
  const commentOn = ({ id, quote }: { id: number; quote: QuoteText }) => {
    const asking = renderer.current;
    void (async () => {
      const said = current.current.words.comments;
      if (!live(current.current) || prepared?.kind !== 'draft') {
        Alert.alert(said.comment, said.needsConnection);
        return;
      }
      // Files going into the editor as it asked, or since: their links may
      // take the place of the passage before the draft is saved.
      const filesNow = () => adding.current.count > 0 || uploads.current.size > 0;
      const filesAsked = filesNow();
      const filesMoved = adding.current.moved;
      // The editor and the renderer that asked: one gone or drawn afresh
      // meanwhile is no longer what the quote was chosen in.
      const editing = session.current;
      let spoke = false;
      try {
        spoke = await settle();
      } finally {
        resume();
      }
      if (!editing || editing.closed || session.current !== editing) return;
      if (renderer.current !== asking) return;
      if (filesAsked || filesNow() || adding.current.moved !== filesMoved) {
        Alert.alert(said.comment, said.errorStaleHead);
        return;
      }
      // Only once the editor said its text, and all of it is saved: else the
      // version named may not hold the passage.
      const saved = spoke ? editing.savedVersion() : null;
      if (!saved) {
        Alert.alert(said.comment, said.errorGeneric);
        return;
      }
      // Published as the server says now, not as when the editor opened:
      // readers' threads take replies only while it is.
      const { library: lib, ctx: client } = current.current;
      const info = await lib.loadPage(client, pageId);
      const published = info.heads.publishedHead !== null;
      // A reader now, as the server just said: this person's editor goes,
      // as it does when that reaches the screen; no comments open from it.
      if (info.role === 'reader') return;
      // Left, or drawn afresh, while that was asked: nothing of it is kept.
      if (renderer.current !== asking || client !== current.current.ctx) return;
      if (editing.closed || session.current !== editing) return;
      const region =
        saved.region ??
        linking.current.tree?.pages.find((page) => page.id === pageId)?.region ??
        null;
      const page: CommentsPage = {
        spaceId: prepared.ref.spaceId,
        pageId,
        view: 'draft',
        region,
        version: { revisionId: saved.revisionId, audience: 'draft' },
        editor: true,
        published,
      };
      // Kept with the box's unsent text, for the page's draft view (`unsentQuotes`).
      unsentQuotes.set(
        current.current.ctx,
        unsentKey(page, 'new'),
        quoteIn(saved.revisionId, quote),
      );
      setCommenting({ page, quote: true, owner: info.role === 'owner' });
    })()
      .catch(() =>
        Alert.alert(
          current.current.words.comments.comment,
          current.current.words.comments.errorGeneric,
        ),
      )
      .finally(() => {
        // To the renderer that asked: one drawn afresh since asked nothing.
        if (renderer.current === asking) post({ type: 'commented', id });
      });
  };

  const inBrowser = () =>
    void current.current
      .openInBrowser(pageAddress(current.current.server, route.params.spaceId, pageId))
      .catch(() => {});
  // The change waiting on this phone stopped: tried again (refused for
  // another reason), or dropped, with what this editor holds, after asking.
  const retryWaiting = () => {
    if (prepared?.kind !== 'draft') return;
    const queue = current.current.ctx.keptContent?.queue;
    void queue?.retry({ kind: 'page', id: prepared.ref.pageId }).catch(() => {});
  };
  const discardWaiting = () => {
    if (prepared?.kind !== 'draft') return;
    const queue = current.current.ctx.keptContent?.queue;
    const { pageId: id } = prepared.ref;
    Alert.alert(words.edit.discard, failureText(words, failure), [
      { text: words.edit.cancel, style: 'cancel' },
      {
        text: words.edit.discard,
        style: 'destructive',
        onPress: () =>
          void (async () => {
            // Nothing more saved into it, and a save under way done first,
            // so none makes the change again after it is dropped.
            const editing = session.current;
            dropping.current = true;
            editing?.close();
            await editing?.flush().catch(() => {});
            try {
              await queue?.discard({ kind: 'page', id });
            } catch {
              // Kept, and this editor's session closed: opened again on it.
              Alert.alert(words.edit.notSaved);
              reopenFresh();
              return;
            }
            // Not asked about on the way out: dropped as the person chose.
            setFree(true);
            setDropped(true);
          })(),
      },
    ]);
  };

  // The change waiting here, its page gone or out of reach, kept as a page
  // of its own in the home space, as under You; the editor then goes, as
  // after Discard. Everything the editor holds is saved into the change
  // first, held while the person chooses (`settle`), so the new page has
  // it; not saved, or the person stays, and the editor goes on.
  const saveWaitingAsNew = () =>
    void oneRecovery(async () => {
      const queue = current.current.ctx.keptContent?.queue;
      const spoke = await settle();
      const editing = session.current;
      const entry = await queue?.entryNow(pageId).catch(() => null);
      if (!editing || editing.closed) return;
      if (!spoke || !editing.done || !entry) {
        if (!spoke || !editing.done) Alert.alert(words.edit.notSaved);
        resume();
        return;
      }
      const saved = await saveAsNew(current.current, entry, ask, () => {
        dropping.current = true;
        editing.close();
      });
      if (saved) {
        setFree(true);
        setDropped(true);
      } else if (dropping.current) {
        // Not saved after all, and this editor's session closed: opened again on the change.
        dropping.current = false;
        reopenFresh();
      } else {
        resume();
      }
    });

  // Merge… (ADR 0013, decision 2), as the web's conflict prompt offers it:
  // the draft someone else saved, merged with the person's own from the
  // draft it is based on, in the editor's page, which hands back what the
  // person reviewed. Nothing is held while the versions are read: typing
  // goes on, and the editor's page takes its text as it is once it shows
  // the merge, which covers the editor until it is saved or cancelled.
  const startMerge = () =>
    void (async () => {
      const editing = session.current;
      // Only once the editor is there to show the merge.
      if (prepared?.kind !== 'draft' || !editing || mergePhase.current || !readied.current) return;
      const mine = (mergeOpening.current += 1);
      const drawnAt = renderer.current;
      const still = () =>
        mine === mergeOpening.current &&
        session.current === editing &&
        !editing.closed &&
        renderer.current === drawnAt &&
        readied.current;
      setMergeProblem(null);
      setMerging('opening');
      const fail = (problem: string) => {
        if (!still()) return;
        setMerging(null);
        setMergeProblem(problem);
      };
      // A file still being added goes in first, so the merge has it.
      if ((await filesIn(false)) || !still()) return fail(words.merge.failed);
      const { library, ctx } = current.current;
      const from = editing.mergeVersions().base;
      let over: EditBase;
      let basePayload;
      let who: { kind: 'self' } | { kind: 'unknown' };
      try {
        // A page made here has its first draft's ID from the start: made with
        // a tick this editor never showed, it isn't what this text grew from (#1817).
        const lacks = (await drafts.current?.lacksFirst(from.revisionId)) === true;
        // The base as saved, kept on this phone first, as the web's revision
        // cache opens it: a change waiting here holds the person's text, not its base's.
        const base = await library.openRevisionOf(ctx, prepared.ref, 'draft', from.revisionId);
        if (base.opened.kind !== 'current') return fail(words.merge.newer);
        basePayload = lacks ? from.payload : base.opened.payload;
        // The draft as the server has it now: never one kept on this phone.
        const head = (await library.loadPage(ctx, prepared.ref.pageId)).heads
          .draftHead as RevisionId | null;
        if (!head || (head === from.revisionId && !lacks)) return fail(words.merge.nothing);
        const theirs = await library.openRevisionOf(ctx, prepared.ref, 'draft', head, {
          fresh: true,
        });
        if (theirs.opened.kind !== 'current') return fail(words.merge.newer);
        over = { revisionId: head, region: theirs.region, payload: theirs.opened.payload };
        who =
          theirs.record.authorId === ctx.identity.public.id
            ? { kind: 'self' }
            : { kind: 'unknown' };
      } catch (error) {
        if (error instanceof ApiError && error.code === 'unauthenticated') {
          current.current.signedOut();
        }
        return fail(words.merge.failed);
      }
      if (!still()) return;
      // The person's own as it is now, built on the same base as asked: its
      // text the editor's page puts in as it shows the merge.
      const now = editing.mergeVersions();
      if (now.base.revisionId !== from.revisionId) return fail(words.merge.failed);
      // Files still being added would go into the editor under the merge, and its save over them.
      if (uploads.current.size > 0 || adding.current.count > 0) return fail(words.merge.changed);
      const links = library.editing.linksChosen(basePayload, over.payload);
      mergeOver.current = { over, links };
      mergeFiles.current = over.payload.attachments;
      setMerging('open');
      post({
        type: 'merge',
        base: basePayload,
        yours: now.yours,
        theirs: over.payload,
        who,
      });
    })();

  // The merge the person reviewed in the editor's page: saved whole on top
  // of theirs (ADR 0013, decision 7), into this phone's queue too, where
  // the page's change waits (`onTopOf`). Someone saving again meanwhile
  // stops it at the conflict as usual, with theirs the base.
  const saveMerge = (json: unknown) => {
    const editing = session.current;
    if (!editing || !mergeOver.current || editing.closed) return;
    const { over, links } = mergeOver.current;
    // The editor's page shows it already, so it is saved however else
    // this phone is busy: a file can't be going into the editor beneath the
    // merge (its page cancels a merge while one is, and takes none while one
    // shows), and a page still being made for a link only chooses the link.
    mergeOver.current = null;
    setMerging(null);
    let payload;
    try {
      const { editing: library } = current.current.library;
      const opened = library.parsePayload(json);
      if (opened.kind !== 'current') throw new Error('Not a payload this app writes');
      payload = opened.payload;
    } catch {
      // Never from this app's own editor: the text it shows stays to save.
      setMergeProblem(words.merge.failed);
      return;
    }
    setMergeProblem(null);
    files.current = payload.attachments;
    drafts.current?.onTopOf(over.revisionId);
    void editing.saveMerged(over, payload, links);
  };

  // The text not saved, to keep elsewhere before choosing in the browser.
  const copyText = () =>
    void readAll().then((read) => {
      // As the editor says it, or, not answering, as last said or saved.
      const text = read?.markdown ?? session.current?.unsaved() ?? session.current?.saved;
      if (text) void Share.share({ message: text }).catch(() => {});
    });

  if (failed) {
    return (
      <ScrollView contentContainerStyle={styles.middle}>
        <Problem>{words.edit.error}</Problem>
        <Button label={words.unlock.retry} onPress={open} />
      </ScrollView>
    );
  }
  if (
    !html ||
    !prepared ||
    prepared.kind === 'readOnly' ||
    released ||
    (withdrawn && !session.current)
  ) {
    return (
      <View style={styles.middle}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }
  if (prepared.kind === 'newer') {
    return (
      <ScrollView contentContainerStyle={styles.middle}>
        <Text style={styles.hint}>{words.pages.newerFormat}</Text>
        <Button label={words.unlock.openBrowser} onPress={inBrowser} />
      </ScrollView>
    );
  }
  const stopped = status === 'conflict' || status === 'error' || status === 'too-large';
  const said =
    status === 'conflict'
      ? words.edit.conflictMine
      : status === 'too-large'
        ? words.edit.tooLarge
        : addingFiles && status !== 'error'
          ? words.edit.saving
          : status === 'saved' && onDevice
            ? words.edit.onDevice
            : words.edit[status];
  return (
    // Above the keyboard: the editor's page shrinks to what shows, so its
    // format toolbar, fixed to the bottom while typing, rides the keyboard.
    <KeyboardAvoidingView
      style={styles.grow}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={headerHeight}
    >
      {confirm}
      {commenting && (
        <CommentsSheet
          tools={tools}
          page={commenting.page}
          live={() => live(current.current)}
          owner={commenting.owner}
          open
          close={() => setCommenting(null)}
          quote={
            commenting.quote
              ? unsentQuotes.get(current.current.ctx, unsentKey(commenting.page, 'new'))
              : null
          }
          dropQuote={(sent) => {
            const key = unsentKey(commenting.page, 'new');
            // After a send, only the passage that went: one chosen since stays.
            if (sent && unsentQuotes.get(current.current.ctx, key) !== sent) return;
            unsentQuotes.set(current.current.ctx, key, null);
            setCommenting((now) => now && { ...now, quote: false });
          }}
          showing={null}
          // None from over the editor: another page's editor could open above this one.
          onNewComments={null}
          pages={linkPages}
          onLink={(to) => {
            if (to.kind === 'outside') {
              void current.current.openInBrowser(to.url).catch(() => {});
              return;
            }
            // In the editor's place, as a plugin's page opens, so leaving
            // saves and asks as it does (`usePreventRemove`); never a page
            // above it, from which another editor could open.
            setCommenting(null);
            // This page itself, at its top: only the sheet goes.
            if (to.spaceId === spaceId && to.pageId === pageId && !to.heading) return;
            navigation.replace('Page', {
              spaceId: to.spaceId as SpaceId,
              pageId: to.pageId as PageId,
              title: '',
              emoji: null,
              // A heading of this page is the draft's: the publication may not have it.
              ...(to.spaceId === spaceId && to.pageId === pageId && { view: 'draft' as const }),
              ...(to.heading && { heading: to.heading }),
            });
          }}
        />
      )}
      {coverOpen && merging === null && session.current && (
        <CoverSheet
          words={words}
          cover={session.current.cover}
          change={changeCover}
          upload={uploadCover}
          // The banner chosen already, chosen again: a later choice all the same.
          choseAgain={(kind) => {
            coverChoices.current[kind] += 1;
          }}
          imageOf={image}
          inSpace={{ tools, spaceId }}
          onClose={() => setCoverOpen(false)}
        />
      )}
      <View style={[styles.status, stopped && styles.stopped]} testID="edit-status">
        <Text style={[styles.statusText, stopped && styles.stoppedText]}>{said}</Text>
        {status === 'error' && !refusal && (
          <Button label={words.unlock.retry} quiet onPress={() => void session.current?.retry()} />
        )}
        {status === 'conflict' && !refusal && !failure && merging !== 'open' && (
          <Button
            label={merging === 'opening' ? words.merge.merging : words.merge.merge}
            quiet
            disabled={!ready}
            onPress={startMerge}
          />
        )}
        {(status === 'conflict' || refusal) && (
          <>
            {/* Not while a merge shows: it copies the editor's text beneath, not the merge's. */}
            {merging !== 'open' && <Button label={words.edit.copyText} quiet onPress={copyText} />}
            <Button label={words.unlock.openBrowser} quiet onPress={inBrowser} />
          </>
        )}
        {mergeProblem && (status === 'conflict' || failure?.kind === 'conflict') && (
          <Text style={[styles.statusText, styles.stoppedText]}>{mergeProblem}</Text>
        )}
      </View>
      {failure && (
        // The change kept on this phone couldn't be sent: this phone alone
        // holds it, so the choice is made here, as the web's offline note offers.
        <View style={[styles.status, styles.stopped]} testID="edit-not-sent">
          <Text style={[styles.statusText, styles.stoppedText]}>{failureText(words, failure)}</Text>
          {(failure.kind === 'refused' || failure.kind === 'gone') && (
            <Button label={words.edit.tryAgain} quiet onPress={retryWaiting} />
          )}
          {failure.kind === 'gone' && (
            <Button label={words.edit.saveAsNew} quiet onPress={saveWaitingAsNew} />
          )}
          {failure.kind === 'conflict' && merging !== 'open' && (
            <Button
              label={merging === 'opening' ? words.merge.merging : words.merge.merge}
              quiet
              disabled={!ready}
              onPress={startMerge}
            />
          )}
          {merging !== 'open' && <Button label={words.edit.copyText} quiet onPress={copyText} />}
          {/* Someone else's save first, as the online conflict offers it (#1318). */}
          {failure.kind === 'conflict' && (
            <Button label={words.unlock.openBrowser} quiet onPress={inBrowser} />
          )}
          <Button label={words.edit.discard} quiet onPress={discardWaiting} />
        </View>
      )}
      <WebView
        key={drawn}
        ref={view}
        testID="page-editor"
        style={styles.grow}
        source={{ html, baseUrl: EDITOR_BASE }}
        // Every address reaches `onShouldStartLoadWithRequest`: the
        // WebView opens one outside this list itself, before asking.
        originWhitelist={['*']}
        // The editor's own page, and nothing after it: a link in the
        // draft, followed, goes nowhere.
        // A plugin's frame loads its own document there, and nothing else
        // (#1270): iOS asks for it; Android doesn't.
        onShouldStartLoadWithRequest={({ url, isTopFrame }) =>
          isTopFrame === false
            ? url === 'about:srcdoc' || url === 'about:blank'
            : !loaded.current && (url === EDITOR_BASE || url === 'about:blank')
        }
        onLoadEnd={() => {
          loaded.current = true;
        }}
        // The system ended its renderer, as for memory: drawn afresh, with
        // the text the editor last said.
        {...(Platform.OS === 'android'
          ? { onRenderProcessGone: redraw }
          : { onContentProcessDidTerminate: redraw })}
        onMessage={take}
        setSupportMultipleWindows={false}
        // iOS's own: Android's renderer refuses props it doesn't have.
        {...(Platform.OS === 'ios' && {
          allowsLinkPreview: false,
          dataDetectorTypes: 'none' as const,
        })}
      />
      {withdrawn && (
        // Taken away: covered while its text is read, then gone.
        <View style={[StyleSheet.absoluteFill, styles.middle, styles.cover]}>
          <ActivityIndicator color={colors.primary} />
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

const useStyles = themed((colors) => ({
  grow: { flex: 1, backgroundColor: colors.background },
  headerButtons,
  middle: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.edge,
    gap: space.medium,
  },
  hint: { color: colors.muted, fontSize: 15, textAlign: 'center' },
  status: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: space.small,
    paddingHorizontal: space.medium,
    paddingVertical: 6,
  },
  stopped: { backgroundColor: colors.card },
  statusText: { flex: 1, minWidth: 160, color: colors.muted, fontSize: 13 },
  stoppedText: { color: colors.foreground },
  cover: { backgroundColor: colors.background },
}));
