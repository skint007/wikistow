import { Ionicons } from '@expo/vector-icons';
import { usePreventRemove } from '@react-navigation/native';
import { useHeaderHeight } from '@react-navigation/elements';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQueryClient } from '@tanstack/react-query';
import type {
  AttachmentRef,
  DraftWriter,
  LinkablePage,
  PagePayload,
  queueOperations,
  Region,
  RevisionId,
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
  AppState,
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
import { phoneLanguage } from '../device';
import { EditSession, type EditBase } from '../editing';
import { EditorHolds, goOnFrom, handedText, handOverOf, type HandOver } from '../hand-over';
import { namesOf, PhoneLive, type LiveLibrary, type LiveOver } from '../live';
import type { CaughtUp, LiveParticipant, ParticipantStatus } from '@wikistow/client/live';
import { isolated, pageAddress, type Tree } from '../pages';
import { colors, space } from '../theme';
import { editorOpened, rescueEdits, type OpenEditor } from '../unsaved';
import { onWithdrawn, takenAway, withdrawnCount } from '../withdrawals';
import { catalogFor, filled } from '../words';
import { Button, Problem } from './parts';
import { failureText, oneRecovery, saveAsNew, useConfirm } from './WaitingChanges';
import { useEditorParts } from './editor-parts';
import { live, spaceTree, type PageInfoOf, type PagesParams, type PagesTools } from './PagesTab';
import { noteActivity } from '../activity';

/** The editor page, built by `apps/mobile-editor` into one file. */
const EDITOR = require('../../assets/editor/index.html') as number;

/**
 * Where the editor page says it is: an address no request can reach (the
 * page's CSP allows none), but not an opaque one, so its Markdown worker
 * can start from a `blob:`.
 */
const EDITOR_BASE = 'https://editor.wikistow.invalid/';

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

/** The bytes of `data`, base64. */
const fromBase64 = (data: string): Uint8Array => {
  const text = atob(data);
  const bytes = new Uint8Array(text.length);
  for (let at = 0; at < text.length; at += 1) bytes[at] = text.charCodeAt(at);
  return bytes;
};

/** The largest image the editor is given, as the reader's (`PagesTab.tsx`). */
const IMAGE_LIMIT = 8 * 1024 * 1024;
/** All the images it is given together, and how many are read at once, as the reader's. */
const IMAGES_LIMIT = 24 * 1024 * 1024;
const IMAGES_AT_ONCE = 4;

/** How long the editor may take to say its text before leaving goes on without it. */
const READ_MS = 2_000;
/**
 * How long going on outside a live session waits for the editor's text,
 * a long paste still being checked in first, before it goes on with what
 * the app can tell (`handedText`). The editor is held meanwhile.
 */
const HAND_OVER_READ_MS = 15_000;

/** Leaving, Lock and Sign out holding the editor while they save (`resume` lets go). */
const LEAVING = Symbol('leaving');

let editorHtml: Promise<string> | null = null;
function loadEditor(): Promise<string> {
  editorHtml ??= (async () => {
    const asset = Asset.fromModule(EDITOR);
    await asset.downloadAsync();
    if (!asset.localUri) throw new Error('The editor is missing');
    return new File(asset.localUri).text();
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
      /** Whether the server answered for it, so the draft opened is its newest. */
      served: boolean;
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
       * version, as the queue counts saves into it, the pages picked for its
       * links, and why it stopped, if it did. Null if none waits.
       */
      waiting: {
        version: number;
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
): Promise<Prepared> {
  const { ctx, library } = tools;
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
    served,
    ref,
    base,
    attachments: payload.attachments,
    pages: tree ? reader.linkablePages(tree) : null,
    table: [...table],
    tree,
    title: payload.title,
    waiting: waiting && {
      version: waiting.version,
      picks: Object.entries(waiting.picks),
      failure: waiting.failure,
    },
  };
}

/** How long opening the editor waits to join the page's live session before it opens outside one. */
const JOIN_MS = 15_000;

/**
 * Join the page's live session (ADR 0015), as the web's draft view does,
 * where the phone may: online as the server just answered, nothing of the
 * page's waiting in this phone's queue (which stays outside any session,
 * as before), and not an agent. Null where it opens outside one: refused,
 * not joined in time, or failed. A session that ended and was caught up
 * says the draft head it saved (`caught-up`), which the editor opens on.
 */
async function joinAtOpen(
  tools: PagesTools,
  draft: Extract<Prepared, { kind: 'draft' }>,
  ports: {
    editor: () => 'source' | 'visual';
    region: () => Region | null;
    /** What catching up from an ended session came to, as joining found one. */
    caughtUp: (caught: CaughtUp) => void;
  },
): Promise<
  | { kind: 'live'; library: LiveLibrary; participant: LiveParticipant }
  | { kind: 'caught-up'; base: EditBase }
  /** The session is of a newer format: the editor goes on outside it, saying so, as the web's. */
  | { kind: 'update-app' }
  | null
> {
  const { ctx } = tools;
  if (!draft.served || draft.waiting || !live(tools) || ctx.agent || !draft.base.region) {
    return null;
  }
  const opened = draft.base.region;
  try {
    const library = await tools.library.live();
    const participantPorts = library.participantPorts(
      ctx,
      draft.ref,
      () => ports.region() ?? opened,
      {
        visible: () => AppState.currentState === 'active',
        editor: ports.editor,
        caughtUp: ports.caughtUp,
        // The stream and the leaving go to the server, signed in, as the tree stream does.
        live: { baseUrl: tools.server, ...(tools.streamFetch && { fetch: tools.streamFetch }) },
      },
    );
    const joining = library.joinLive(participantPorts, {
      revisionId: draft.base.revisionId,
      payload: draft.base.payload,
      region: opened,
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), JOIN_MS);
    });
    const joined = await Promise.race([joining, late]);
    clearTimeout(timer);
    if (joined === 'late') {
      // Joined after the editor opened outside the session: left at once, never started.
      void joining.then((later) => ('start' in later ? later.close() : undefined)).catch(() => {});
      return null;
    }
    if ('start' in joined) return { kind: 'live', library, participant: joined };
    if (joined.kind === 'caught-up') {
      return {
        kind: 'caught-up',
        base: { revisionId: joined.revisionId, region: null, payload: joined.payload },
      };
    }
    if (joined.kind === 'update-app') return { kind: 'update-app' };
    return null;
  } catch {
    return null;
  }
}

/**
 * The space's tree that links are worked out from: the server's, or what's
 * kept, with the changes waiting on this phone (`withQueued`), as the web's
 * draft view takes the tree it shows, so a page made offline can be linked.
 */
const linkTree = (tools: PagesTools, spaceId: SpaceId, fromServer: boolean): Promise<Tree> =>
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

/** What catching up from an ended session came to, in the phone's words; null for nothing to say. */
function caughtUpNotice(
  caught: CaughtUp,
  words: {
    caughtUpSaved: string;
    caughtUpOverlappedOne: string;
    caughtUpOverlapped: string;
    caughtUpCant: string;
    caughtUpLost: string;
  },
): string | null {
  switch (caught.kind) {
    case 'saved':
      // Some languages write the one's count too (Russian's «{{count}} часть»).
      return caught.overlapped === 0
        ? words.caughtUpSaved
        : filled(caught.overlapped === 1 ? words.caughtUpOverlappedOne : words.caughtUpOverlapped, {
            count: String(caught.overlapped),
          });
    case 'cant':
      return filled(words.caughtUpCant, { why: caught.why });
    case 'lost':
      return words.caughtUpLost;
    default:
      return null;
  }
}

const base64 = (bytes: Uint8Array): string => {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
};

type Message =
  | { type: 'ready' }
  | { type: 'changed'; markdown: string; ended?: boolean }
  | { type: 'attachment'; id: string }
  | { type: 'text'; id: number; markdown: string }
  | { type: 'upload'; id: number; name: string; mediaType: string; data: string }
  | { type: 'fileRefused'; name: string }
  | { type: 'pick'; key: string; pageId: string }
  | { type: 'create'; title: string }
  | { type: 'adding'; on: boolean }
  | { type: 'diagram'; id: number; source: string; look: unknown }
  | { type: 'merged'; payload: unknown }
  | { type: 'liveEdit'; update: string; applied?: number[] }
  | {
      type: 'liveCursor';
      editor: 'source' | 'visual';
      cursor: { anchor: string; head: string } | null;
    }
  | { type: 'mergeCancelled'; why: 'failed' | 'changed' | null }
  | { type: 'mergeRefused'; why: 'changed' | 'tooMany' };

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
        ? {
            type: 'changed',
            markdown: message['markdown'],
            ...(message['ended'] === true && { ended: true }),
          }
        : null;
    case 'attachment':
      return typeof message['id'] === 'string' ? { type: 'attachment', id: message['id'] } : null;
    case 'text':
      return typeof message['id'] === 'number' && typeof message['markdown'] === 'string'
        ? { type: 'text', id: message['id'], markdown: message['markdown'] }
        : null;
    case 'upload': {
      const { id, name, mediaType, data } = message;
      return typeof id === 'number' &&
        typeof name === 'string' &&
        typeof mediaType === 'string' &&
        typeof data === 'string'
        ? { type: 'upload', id, name, mediaType, data }
        : null;
    }
    case 'fileRefused':
      return typeof message['name'] === 'string'
        ? { type: 'fileRefused', name: message['name'] }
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
    case 'liveEdit': {
      const { update, applied } = message as { update: unknown; applied: unknown };
      if (typeof update !== 'string') return null;
      if (applied === undefined) return { type: 'liveEdit', update };
      return Array.isArray(applied) && applied.every((id) => typeof id === 'number')
        ? { type: 'liveEdit', update, applied: applied as number[] }
        : null;
    }
    case 'liveCursor': {
      const { editor, cursor } = message as { editor: unknown; cursor: unknown };
      if (editor !== 'source' && editor !== 'visual') return null;
      if (cursor === null) return { type: 'liveCursor', editor, cursor: null };
      const { anchor, head } = (cursor ?? {}) as { anchor?: unknown; head?: unknown };
      return typeof anchor === 'string' && typeof head === 'string'
        ? { type: 'liveCursor', editor, cursor: { anchor, head } }
        : null;
    }
    // Read as a payload where it is taken (`parsePayload`).
    case 'merged':
      return typeof message['payload'] === 'object' && message['payload'] !== null
        ? { type: 'merged', payload: message['payload'] }
        : null;
    case 'mergeCancelled': {
      const why = message['why'];
      return { type: 'mergeCancelled', why: why === 'failed' || why === 'changed' ? why : null };
    }
    case 'mergeRefused': {
      const why = message['why'];
      return why === 'changed' || why === 'tooMany' ? { type: 'mergeRefused', why } : null;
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
  // The page's live session, while the phone is in it (ADR 0015, #1253):
  // the participant saves then, and the editing session waits, to go on
  // outside it once it's over for the phone.
  const liveNow = useRef<PhoneLive | null>(null);
  // Going on outside the session: the editing session moves to the draft the
  // participant says, and the editor's text goes in after.
  const goingOut = useRef<Promise<void> | null>(null);
  // The editor's text as it last said it while in the session.
  const liveText = useRef<string | null>(null);
  // The page's region as the tree has it now, which a move changes.
  const liveRegion = useRef<Region | null>(null);
  // The draft the session was joined from, which a document that may hold
  // text nobody typed goes on from outside it, meeting the conflict.
  const liveBefore = useRef<EditBase | null>(null);
  // The live library the session was joined with, for what its stops say.
  const liveLibrary = useRef<LiveLibrary | null>(null);
  const [liveStatus, setLiveStatus] = useState<ParticipantStatus | null>(null);
  // Said once the session is over for the phone, otherwise than by leaving.
  const [liveOver, setLiveOver] = useState(false);
  // What joining said, once: a session of a newer format, or what catching
  // up from one that ended came to, as the web's draft view says it.
  const [liveNotice, setLiveNotice] = useState<string | null>(null);
  const [liveNames, setLiveNames] = useState<ReadonlyMap<string, string>>(new Map());
  // The draft's files, with those added here since it opened.
  const files = useRef<AttachmentRef[]>([]);
  // What a link in the draft may name, and the tree a page made for one
  // goes in: as opened, then as loaded again once one is made.
  const linking = useRef<{
    tree: Tree | null;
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
    // A session joined for an editor that never opens, as when its page
    // failed to load: left at once, its key wiped, whenever the join ends.
    let abandoned = false;
    let joinedHere: LiveParticipant | null = null;
    const giveUp = () => {
      abandoned = true;
      joinedHere?.close();
    };
    void Promise.all([
      loadEditor(),
      prepare(current.current, pageInfo, spaceId, pageId).then(async (draft) => {
        const joined =
          draft.kind === 'draft'
            ? await joinAtOpen(current.current, draft, {
                editor: () => liveNow.current?.editor ?? 'source',
                region: () => liveRegion.current,
                caughtUp: (caught) => {
                  const notice = caughtUpNotice(caught, words.live);
                  if (notice) setLiveNotice(notice);
                },
              })
            : null;
        if (joined?.kind === 'live') {
          joinedHere = joined.participant;
          if (abandoned) joined.participant.close();
        }
        return { draft, joined };
      }),
    ]).then(
      ([page, { draft: asRead, joined }]) => {
        // A session ended and caught up: the editor opens on the draft it saved.
        const draft =
          asRead.kind === 'draft' && joined?.kind === 'caught-up'
            ? {
                ...asRead,
                base: joined.base,
                attachments: joined.base.payload.attachments,
                title: joined.base.payload.title,
                table: [
                  ...current.current.library.reader.linkTableOf({
                    extensions: joined.base.payload.extensions as never,
                  }),
                ],
              }
            : asRead;
        if (mine !== loads.current) {
          giveUp();
          return;
        }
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
          giveUp();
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
          // Saves go as the web's do (`createPageWriter`): to the server, or
          // into this phone's queue offline, with no answer, or while the
          // page has a change waiting, which this opened on.
          // Online as reads go (`live`): a session opened offline and not yet
          // confirmed saves into the queue, as it may be about to lock.
          const writer = current.current.library
            .pageWriter(current.current.ctx, () => live(current.current))
            .draft(draft.ref, { seen: draft.waiting?.version ?? null });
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
              // The session ended by the server: signed out, as anywhere.
              if (error instanceof ApiError && error.code === 'unauthenticated') {
                expiredNow.current = true;
                setExpired(true);
              }
              // Refused, as after a move or a share changed: saving stops
              // and the text stays, to copy or take to the browser. Only
              // what the page's screen confirms closes the editor.
              if (now === 'error' && refused(error)) {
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
          if (joined?.kind === 'live') startLive(joined.library, joined.participant, draft.base);
          else if (joined?.kind === 'update-app') setLiveNotice(words.live.updateApp);
        }
        setHtml(page);
        setPrepared(draft);
        // A reader now, as the server just said (`pageInfo` noted it): the page's screen shows the publication.
        if (draft.kind === 'readOnly') setLost(true);
        // Elsewhere now: edited there.
        if (draft.kind === 'moved') {
          navigation.replace('Edit', { spaceId: draft.spaceId, pageId: draft.pageId });
        }
      },
      (error: unknown) => {
        giveUp();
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
      // Gone without leaving, as when signed out: the session's key is wiped.
      liveNow.current?.close();
      session.current?.close();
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
  // The server ended the session: the phone signs out (`signedOut`), as
  // every screen does, which offers what wasn't saved to copy first.
  const [expired, setExpired] = useState(false);
  const expiredNow = useRef(false);
  useEffect(() => {
    if (expired) current.current.signedOut();
  }, [expired]);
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

  // Back online, what failed is saved again.
  useEffect(
    () =>
      tools.connection.subscribe(() => {
        if (
          tools.connection.get().online &&
          session.current?.status === 'error' &&
          !stoppedByRefusal.current
        ) {
          void session.current.retry();
        }
      }),
    [tools.connection],
  );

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
  // The draft the merge open reads as theirs, which its save goes on top of.
  const mergeOver = useRef<EditBase | null>(null);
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
    readied.current = false;
    setReady(false);
    // Reads it was asked go unanswered: said so now, so what waits on them
    // (a hand-over out of a session) goes on with what the app can tell.
    for (const [id, resolve] of [...reads.current]) {
      reads.current.delete(id);
      resolve(null);
    }
    loaded.current = false;
    // The images the renderer that ended was given went with it.
    const before = images.current;
    before.closed = true;
    for (const wake of before.waiting.splice(0)) wake();
    images.current = { taken: 0, reading: 0, closed: false, waiting: [] };
    // What it was adding went with it, and a merge it showed.
    adding.current.count = 0;
    stir();
    mergeOpening.current += 1;
    mergeOver.current = null;
    setMerging(null);
    setDrawn((count) => count + 1);
  };
  const post = useCallback((message: unknown) => {
    const text = JSON.stringify(JSON.stringify(message));
    view.current?.injectJavaScript(`window.wikistowReceive(${text}); true;`);
  }, []);
  // Its diagrams, query tables and references to other pages (`useEditorParts`).
  const [openedIn, setOpenedIn] = useState(-1);
  const parts = useEditorParts(tools, {
    post,
    spaceId: prepared?.kind === 'draft' ? prepared.ref.spaceId : null,
    ready: openedIn === drawn,
    drawn,
    tree: () => linking.current.tree,
  });
  const partsNow = useRef(parts);
  partsNow.current = parts;
  // Who holds the editor now (`hold`): leaving, Lock and Sign out
  // (`LEAVING`), and each hand-over out of a live session. Held while any
  // does, an editor drawn afresh too; let go once none does.
  const [holds] = useState(() => new EditorHolds((on) => post({ type: 'hold', on })));
  // The hand-over out of a live session under way, if one is (`handOver`).
  const handingOver = useRef<HandOver | null>(null);

  // What follows the session while the phone is in it.
  const liveStops = useRef<(() => void)[]>([]);
  /**
   * Take part in the page's live session the editor opened in: the
   * participant started, told of everything that may change its access to
   * the page, as the web's draft view tells it (`livePorts.watch`): going
   * offline, marks, keys or owners changing, and the page's region as the
   * tree has it after a move. Only refs and stable calls: it runs from `open`.
   */
  const startLive = (library: LiveLibrary, participant: LiveParticipant, before: EditBase) => {
    liveBefore.current = before;
    liveLibrary.current = library;
    const phone: PhoneLive = new PhoneLive(library, participant, {
      post: (message) => post(message),
      over: (why) => handOver(phone, why),
      status: (status) => {
        setLiveStatus(status);
        // A new head, or its payload once opened, may hold another table with
        // the same choices: said again only when it differs (`sendLinks`).
        if (readied.current) sendLinksNow.current();
      },
      // A link chosen, by the person in the copy or by someone else: the
      // table the editor shows follows the document.
      links: () => {
        // This render's closure would be the opening's, before the draft was there.
        if (readied.current) sendLinksNow.current();
      },
    });
    liveNow.current = phone;
    setLiveStatus(participant.status());
    participant.start();
    const { ctx, connection } = current.current;
    const stops = liveStops.current;
    // Offline: a stream may hang rather than break, so it is taken as broken at once.
    let online = connection.get().online;
    if (!online) participant.offline();
    stops.push(
      connection.subscribe(() => {
        const now = connection.get().online;
        if (online && !now) participant.offline();
        online = now;
      }),
    );
    // Marks, keys and owners changed, here or in another session of this app.
    if (ctx.kept) stops.push(ctx.kept.onChange(() => void participant.recheck()));
    // Who saves: an app in front first.
    const shown = AppState.addEventListener('change', () => participant.presenceChanged());
    stops.push(() => shown.remove());
    // Someone else's change, as a query they put in: its tables want the
    // index too, as the editor's own edits say (`parts.text`).
    stops.push(
      participant.onChange(() => partsNow.current.text(participant.document.text('body').toJSON())),
    );
    // The page's region, read again from the tree when it loads, as after a move.
    let timer: ReturnType<typeof setTimeout> | null = null;
    stops.push(
      queries.getQueryCache().subscribe((event) => {
        if (event.type !== 'updated' || event.action.type !== 'success') return;
        const key: readonly unknown[] = event.query.queryKey;
        if (key.length !== 2 || key[0] !== 'tree' || key[1] !== spaceId) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          void library
            .pageRegionNow(current.current.ctx, { spaceId, pageId })
            .then((region) => {
              if (liveNow.current !== phone) return;
              liveRegion.current = region;
              participant.regionIs(region);
            })
            .catch(() => {});
        }, 500);
      }),
    );
    stops.push(() => {
      if (timer) clearTimeout(timer);
    });
  };

  /**
   * The session is over for the phone: the editor goes on outside it, as
   * the web's draft view does, by the client library's rules
   * (`goOnOutside`, ADR 0015 decision 12): back to the draft it opened if
   * nothing of the person's is in it, the person's typing put back by block
   * onto the head, held for **Merge…**, or on from the draft the session
   * saved, saved there unless the head holds it.
   *
   * One snapshot decides it (`HandOver`): the document as the session was
   * over for the phone, which stays so (`PhoneLive` closes the participant
   * at a clash), and the editor's text read once, held. Everything after it
   * reads the snapshot: going on, a recovery meanwhile, an editor drawn
   * afresh. The editor stays held until the editing session has gone on.
   */
  const handOver = (phone: PhoneLive, why: LiveOver) => {
    if (liveNow.current !== phone) return;
    liveNow.current = null;
    for (const stop of liveStops.current.splice(0)) stop();
    setLiveStatus(null);
    // Said when it wasn't the phone's own leaving.
    if (why.kind === 'clash' || why.state.kind !== 'left') setLiveOver(true);
    // Stopped at something of a newer format: said as the web says it.
    if (
      why.kind === 'state' &&
      why.state.kind === 'stopped' &&
      why.state.why === liveLibrary.current?.updateAppWhy
    ) {
      setLiveNotice(words.live.updateApp);
    }
    const holder = Symbol('hand-over');
    holds.by(holder);
    const over = handOverOf(phone, why);
    handingOver.current = over;
    const { editing: library, goingOn } = current.current.library;
    const work: Promise<void> = goOnFrom(over, {
      editing: () => session.current,
      read: () => readText({ settle: true }),
      said: () => liveText.current,
      going: {
        library: {
          ...goingOn,
          revisePayload: (...args: Parameters<typeof library.revisePayload>) =>
            library.revisePayload(...args),
        },
        before: liveBefore.current,
        replace: (markdown: string, attachments: readonly AttachmentRef[]) => {
          // With the files it lists, as from a head someone else saved, so
          // their pictures load; only over the text it was decided on.
          post({ type: 'replace', markdown, attachments, from: over.text ?? undefined });
          partsNow.current.text(markdown);
        },
        picks: (base: PagePayload | null) =>
          phone.unsavedChoices(base ? library.linkTableOf(base) : new Map<string, string>()),
      },
    })
      .then(() => {
        const editing = session.current;
        if (!editing || editing.closed) return;
        // Files anyone added in the session, which the next saves list: the
        // editor drawn afresh, or its pictures, find them here.
        // The files the draft gone on from lists, exactly: one taken out in
        // the session stays out, and one added since joins it as it lands.
        const listed = editing.files();
        files.current = listed;
        // What the editor said after its text was read, never put over.
        if (over.late !== null && over.late !== over.text) editing.edit(over.late);
        // The files and table the draft it goes on from holds, the session's gone.
        post({ type: 'files', attachments: listed });
        if (readied.current) sendLinksNow.current();
      })
      .finally(() => {
        if (handingOver.current === over) handingOver.current = null;
        liveText.current = null;
        if (goingOut.current === work) goingOut.current = null;
        holds.release(holder);
      });
    goingOut.current = work;
  };

  // The editor's text as it is now: the visual editor says an edit only once checked.
  const reads = useRef(new Map<number, (markdown: string | null) => void>());
  const readText = useCallback(
    ({ settle = false }: { settle?: boolean } = {}) =>
      new Promise<string | null>((resolve) => {
        if (!readied.current) return resolve(null);
        const id = reads.current.size + Date.now();
        reads.current.set(id, resolve);
        // Settled: a long paste being checked goes in first.
        post({ type: 'read', id, ...(settle && { settle }) });
        setTimeout(
          () => {
            if (reads.current.delete(id)) resolve(null);
          },
          settle ? HAND_OVER_READ_MS : READ_MS,
        );
      }),
    [post],
  );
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
  /**
   * Save what the editor holds now. False if it didn't say, once open:
   * what it holds may not be saved, whatever the session says.
   */
  const settle = useCallback(
    async (hurry = false): Promise<boolean> => {
      const editing = session.current;
      if (!editing) return true;
      // Files being added first: their links then go in before the text is read.
      // Lock and Sign out (`hurry`) don't wait for them, which may take minutes:
      // files still being added count as unsaved, and the person is asked.
      const stalled = await filesIn(hurry);
      const phone = liveNow.current;
      if (phone) {
        // Leaving the session, as the web's draft view leaves on going: what
        // the editor holds goes in first (its edits come before its text),
        // then the participant saves unless the head holds it all.
        holds.by(LEAVING);
        const said = await readText();
        if (said !== null) liveText.current = said;
        await phone.leave();
        // Outside it now, on the draft it says, the text in.
        await goingOut.current;
        await editing.flush();
        return !stalled && (said !== null || !readied.current);
      }
      // Held while it saves, so nothing typed meanwhile is left out; `resume`
      // lets go. Before waiting for a hand-over, so the editor stays held.
      holds.by(LEAVING);
      await goingOut.current;
      const text = await readText();
      if (text !== null) editing.edit(text);
      await editing.flush();
      return !stalled && (text !== null || !readied.current);
    },
    [readText, post, filesIn],
  );
  const resume = useCallback(() => holds.release(LEAVING), [holds]);

  // Whether the editor said its text when last asked.
  const answered = useRef(true);
  // Lock and sign-out ask it first. Kept, so what takes this page alone
  // away keeps this editor's text alone (`rescueEdits`).
  const registered = useRef<OpenEditor | null>(null);
  useEffect(
    () =>
      editorOpened(
        (registered.current = {
          settle: async () => {
            answered.current = await settle(true);
          },
          // A merge open is the person's choices, not saved anywhere yet.
          // In a live session, until it saved; going on outside one, until it has.
          unsaved: () =>
            !answered.current ||
            !(session.current?.done ?? true) ||
            mergePhase.current === 'open' ||
            handingOver.current !== null ||
            (liveNow.current !== null && !liveNow.current.participant.status().saved),
          close: () => {
            liveNow.current?.close();
            session.current?.close();
          },
          resume,
          expired: () => expiredNow.current,
          capture: async () => {
            holds.by(LEAVING);
            const phone = liveNow.current;
            const over = handingOver.current;
            if (phone || over) {
              // What the editor holds first, any edit it hadn't said yet
              // included, then whether the session saved just that. Going on
              // outside it, as the hand-over has it if the editor can't say.
              // Going on outside it: its own read, a long paste being checked
              // included, never one apart that the paste would land after.
              const read = over?.reading ? await over.reading : await readText();
              const text =
                read ?? (over ? handedText(over, liveText.current) : null) ?? liveText.current;
              const { participant } = phone ?? over!.phone;
              const settled = participant.settled();
              session.current?.close();
              phone?.close();
              participant.close();
              const unsaved =
                !settled.saved || (text !== null && text !== settled.payload?.markdown);
              return unsaved ? text : null;
            }
            const editing = session.current;
            const held = editing?.unsaved() ?? null;
            // Nothing more saved meanwhile: what it holds is what is kept.
            editing?.close();
            const text = (await readText()) ?? held;
            return text !== null && text !== editing?.saved ? text : null;
          },
        }),
      ),
    [settle, resume, post, readText],
  );

  // Leaving saves what the editor holds; what still isn't saved is asked about.
  // Taken away, it stays until what it held is copied or discarded
  // (`released`, then `free`), as the recovery asks.
  const guarding = prepared?.kind === 'draft' && !free;
  usePreventRemove(guarding, ({ data }) => {
    if (withdrawn) return;
    void settle().then((spoke) => {
      // Taken away, or signed out, meanwhile: the recovery decides.
      if (latched.current || expiredNow.current) return;
      const leave = () => navigation.dispatch(data.action);
      // A merge open is the person's choices, not saved anywhere yet.
      if (spoke && (session.current?.done ?? true) && mergePhase.current !== 'open') return leave();
      Alert.alert(words.edit.error, words.edit.leaveUnsaved, [
        { text: words.edit.cancel, style: 'cancel', onPress: resume },
        {
          text: words.edit.discard,
          style: 'destructive',
          onPress: () => {
            session.current?.close();
            leave();
          },
        },
      ]);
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
    },
    [queries],
  );

  useEffect(() => {
    navigation.setOptions({
      title: words.edit.edit,
      // Find on page, with replace, as the web's editor has it (`FindBar`):
      // once the editor has opened on the draft and can take it.
      headerRight: () =>
        openedIn === drawn && (
          <Pressable
            testID="edit-find"
            accessibilityRole="button"
            accessibilityLabel={words.reader.find}
            onPress={() => post({ type: 'find' })}
            hitSlop={12}
          >
            <Ionicons name="search-outline" size={22} color={colors.primary} />
          </Pressable>
        ),
    });
  }, [navigation, words, post, openedIn, drawn]);

  // Who else is editing, named as the web names them, once each: their
  // carets in the editor go by those names.
  // Who's editing, and whose saves fail and who saves instead, to be named.
  const peopleIds = [
    ...new Set([
      ...(liveStatus?.people ?? []).map((person) => person.id as string),
      ...(liveStatus?.failing ? [liveStatus.failing.id as string] : []),
      ...(typeof liveStatus?.saver === 'string' && liveStatus.saver !== 'me'
        ? [liveStatus.saver as string]
        : []),
    ]),
  ].join(' ');
  useEffect(() => {
    const ids = peopleIds === '' ? [] : peopleIds.split(' ');
    const phone = liveNow.current;
    if (!phone || ids.length === 0) return;
    let still = true;
    const { library, ctx } = current.current;
    void namesOf(library.naming, ctx, ids, words.live).then((names) => {
      if (!still) return;
      setLiveNames(names);
      phone.names((id) => names.get(id) ?? null);
    });
    return () => {
      still = false;
    };
  }, [peopleIds, words]);

  // A file the person chose in the editor: sealed and uploaded for the
  // draft, then listed in its next save (`EditSession.attach`).
  const add = async (
    file: { name: string; mediaType: string; data: string },
    asking: number,
  ): Promise<AttachmentRef | null> => {
    const editing = session.current;
    if (prepared?.kind !== 'draft' || !editing) return null;
    try {
      // None while saving has stopped (someone else's save, a refusal), past
      // a version's count, or too large: refused before it is decoded.
      const stopped = () => editing.status === 'conflict' || stoppedByRefusal.current;
      if (stopped() || !editing.canAttach() || base64Bytes(file.data) > FILE_LIMIT)
        throw new Error('Not taken');
      const writer = drafts.current;
      if (!writer) throw new Error('Not taken');
      const phone = liveNow.current;
      // As the draft saves: to the server, or kept in this phone's queue
      // until its change is sent. In a live session, to the server, never
      // behind a change waiting here (ADR 0015 decision 1).
      const ref = await writer.attach(
        { name: file.name, mediaType: file.mediaType, bytes: fromBase64(file.data) },
        ...(phone ? [{ server: true }] : []),
      );
      if (phone && liveNow.current === phone) {
        // Its uploader's own save commits the file, as the web's session
        // lists one; only then does it go to the others, and its link in.
        const committed = await phone.participant
          .commitOwn({
            entries: [{ root: 'attachments', key: ref.id, value: JSON.stringify(ref) }],
          })
          // Saved by it, or not added, nothing on this phone waits to send
          // it: kept since it went up (#1048), it is let go of, as the web's.
          .finally(() => void current.current.ctx.keptContent?.queue.sent([ref]).catch(() => {}));
        if (committed === false) throw new Error('Not taken');
        files.current = [...files.current, ref];
        // The session over meanwhile: its link goes in once the editor has
        // gone on outside it, never while that is decided, and the file is
        // listed on the draft it goes on from.
        if (liveNow.current !== phone) {
          await goingOut.current;
          const now = session.current;
          if (now && !now.closed && !now.files().some((held) => held.id === ref.id)) {
            if (now.canAttach(ref)) now.attach(ref);
          }
        }
        // Landed with the session stopped before it was sent, or committed for
        // an editor that is gone: the draft holds the file, and its link isn't
        // in. Said so, as the web's: not to add it again.
        if (committed === 'landed' || asking !== renderer.current) {
          Alert.alert(words.live.fileLinkLost);
          return null;
        }
        return ref;
      }
      // Going on outside the session: listed on the draft it goes on from, once it does.
      await goingOut.current;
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
        Alert.alert(words.edit.fileNotAdded);
      }
      return null;
    }
  };

  // Links written `key` mean `pageId`: in a live session, an entry of its
  // document's link table, as the web's session puts a pick; otherwise sent
  // with the next saves (`chooseLink`).
  const pickLink = (key: string, pageId: PageId) => {
    const phone = liveNow.current;
    if (phone) phone.pick(key, pageId);
    // Going on outside the session: on the draft it goes on from, once it does.
    else if (goingOut.current) {
      void goingOut.current.then(() => session.current?.chooseLink(key, pageId));
    } else session.current?.chooseLink(key, pageId);
  };

  // What links may name now, and the table the next save starts from, as the editor shows them.
  const linksNow = () => {
    const { pages, targets } = linking.current;
    // In a live session, its head's table with the choices its document holds.
    const phone = liveNow.current;
    const table = phone
      ? phone.linkTable((payload) => current.current.library.editing.linkTableOf(payload))
      : (session.current?.links(targets) ??
        new Map(prepared?.kind === 'draft' ? prepared.table : []));
    // Online only: a page is made on the server (`createPage`).
    const canCreate =
      prepared?.kind === 'draft' &&
      live(current.current) &&
      madeIn(linking.current.tree, prepared.ref.pageId) !== null;
    return { pages, targets: targets ? [...targets] : null, table: [...table], canCreate };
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
      session.current?.landed(event.revisionId);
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
  const reloadLinks = (): Promise<void> => {
    const editing = session.current;
    if (prepared?.kind !== 'draft' || !editing) return Promise.resolve();
    const { library } = current.current;
    const asked = (refreshes.current += 1);
    const reload = (async () => {
      let fresh: Tree;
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
      if (session.current !== editing || editing.closed) return;
      linking.current = {
        tree: fresh,
        pages: library.reader.linkablePages(fresh),
        targets: library.draftLinkTargets(fresh, { id: prepared.ref.pageId }, prepared.title),
      };
      // A query's folders as this tree names them, folders renamed since included.
      parts.treeChanged();
      for (const [key, made] of making.current) {
        if (!fresh.pages.some((page) => page.id === made.pageId)) continue;
        making.current.delete(key);
        // Even where another page this draft can't name has its title, as on the web.
        if (linking.current.targets?.has(made.pageId)) pickLink(key, made.pageId);
      }
      sendLinks();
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
    // One someone else added in a live session is the document's.
    const attachment =
      [...files.current, ...mergeFiles.current].find((each) => each.id === id) ??
      liveNow.current?.attachment(id) ??
      undefined;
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
        expiredNow.current = true;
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
      // In the session, both editors bind to a copy of its document, as it is now.
      const phone = liveNow.current;
      const liveOpening = phone?.attach() ?? null;
      // Going on outside a session: the text the hand-over has, or can tell.
      const over = handingOver.current;
      const handed = over ? handedText(over, liveText.current) : null;
      const markdown = liveOpening
        ? phone!.participant.currentPayload().markdown
        : (handed ??
          session.current?.unsaved() ??
          session.current?.saved ??
          prepared.base.payload.markdown);
      post({
        type: 'open',
        opening: {
          page: prepared.ref,
          // As last said, saved or not: drawn afresh, it carries on. In the
          // session, the document's, which the copy holds.
          markdown,
          ...(liveOpening && { live: liveOpening }),
          attachments: files.current,
          ...links,
          language: catalogFor(phoneLanguage()),
        },
      });
      // Drawn again while anything holds the editor: held as the one before was.
      if (holds.held) post({ type: 'hold', on: true });
      parts.text(markdown);
      setOpenedIn(drawn);
    } else if (message.type === 'changed') {
      // Typing in the editor makes no touch: it is someone using the app all the same.
      noteActivity();
      // In the session, its document has it: kept, for going on outside it.
      if (liveNow.current || goingOut.current) {
        liveText.current = message.markdown;
        const over = handingOver.current;
        // Said once its copy was closed: all the copy held, and what's typed since.
        if (over && message.ended) over.saidAfter = message.markdown;
        // Said after the hand-over read it, as a file's link put in: taken in
        // once the editing session has gone on (`late`).
        if (over && over.text !== null) over.late = message.markdown;
      } else session.current?.edit(message.markdown);
      parts.text(message.markdown);
    } else if (message.type === 'diagram') {
      parts.draw(message);
    } else if (message.type === 'liveEdit') {
      // Once the session is over, kept for the editor's text as the app can tell it.
      (liveNow.current ?? handingOver.current?.phone)?.take(message);
    } else if (message.type === 'liveCursor') {
      liveNow.current?.cursor(message.editor, message.cursor);
    } else if (message.type === 'attachment') {
      // To the renderer that asked: one drawn afresh since asks again.
      const asking = renderer.current;
      void image(message.id).then((url) => {
        if (asking === renderer.current) post({ type: 'attachment', id: message.id, url });
      });
    } else if (message.type === 'upload') {
      // Answered to the renderer that asked: one drawn afresh since asks again.
      const asking = renderer.current;
      const work = add(message, asking).then((ref) => {
        if (asking === renderer.current) post({ type: 'uploaded', id: message.id, ref });
      });
      // Leaving, Lock and Sign out wait for it, and the link the editor puts in.
      uploads.current.add(work);
      stir();
      void work.finally(() => {
        uploads.current.delete(work);
        stir();
      });
    } else if (message.type === 'adding') {
      const now = adding.current;
      now.count = Math.max(0, now.count + (message.on ? 1 : -1));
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
      if (editing && targets?.has(pageId) && candidate) pickLink(message.key, pageId);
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
      Alert.alert(words.edit.fileNotAdded);
    } else if (message.type === 'merged') {
      saveMerge(message.payload);
    } else if (message.type === 'mergeCancelled') {
      if (!mergeOver.current) return;
      mergeOver.current = null;
      setMerging(null);
      if (message.why) setMergeProblem(words.merge[message.why]);
    } else if (message.type === 'mergeRefused') {
      // Still open, to copy from or cancel: why it can't be saved shows above it.
      if (mergeOver.current) setMergeProblem(words.merge[message.why]);
    } else {
      const resolve = reads.current.get(message.id);
      if (reads.current.delete(message.id)) resolve?.(message.markdown);
    }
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
      const asked = editing.mergeVersions();
      const from = asked.base;
      // Typing put back from a live session: its base, kept beside it, holds
      // what others typed that this phone took in, as the web's merge takes it.
      const kept = asked.basePayload ?? null;
      let over: EditBase;
      let basePayload;
      let who: { kind: 'self' } | { kind: 'unknown' };
      try {
        // The base as saved, kept on this phone first, as the web's revision
        // cache opens it: a change waiting here holds the person's text, not its base's.
        if (kept) basePayload = kept;
        else {
          const base = await library.openRevisionOf(ctx, prepared.ref, 'draft', from.revisionId);
          if (base.opened.kind !== 'current') return fail(words.merge.newer);
          basePayload = base.opened.payload;
        }
        // The draft as the server has it now: never one kept on this phone.
        const head = (await library.loadPage(ctx, prepared.ref.pageId)).heads
          .draftHead as RevisionId | null;
        // The head may still be the base draft when the session's kept a base of its own.
        if (!head || (head === from.revisionId && !kept)) return fail(words.merge.nothing);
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
      mergeOver.current = over;
      mergeFiles.current = over.payload.attachments;
      setMerging('open');
      post({
        type: 'merge',
        base: basePayload,
        yours: now.yours,
        theirs: over.payload,
        who,
        maxFiles: library.editing.maxAttachments,
        ...(kept && { kept: true }),
      });
    })();

  // The merge the person reviewed in the editor's page: saved whole on top
  // of theirs (ADR 0013, decision 7), into this phone's queue too, where
  // the page's change waits (`onTopOf`). Someone saving again meanwhile
  // stops it at the conflict as usual, with theirs the base.
  const saveMerge = (json: unknown) => {
    const editing = session.current;
    const over = mergeOver.current;
    if (!editing || !over || editing.closed) return;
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
      // As the editor's page refuses it: more files than a version may list.
      if (payload.attachments.length > library.maxAttachments) {
        setMergeProblem(words.merge.tooMany);
        return;
      }
    } catch {
      // Never from this app's own editor: the text it shows stays to save.
      setMergeProblem(words.merge.failed);
      return;
    }
    setMergeProblem(null);
    files.current = payload.attachments;
    drafts.current?.onTopOf(over.revisionId);
    void editing.saveMerged(over, payload);
  };

  // The text not saved, to keep elsewhere before choosing in the browser.
  const copyText = () =>
    void readText().then((read) => {
      // As the editor says it, or, not answering, as last said or saved.
      const text = read ?? session.current?.unsaved() ?? session.current?.saved;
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
  // In the session: who else is editing, and whether what's typed is saved.
  const others = (liveStatus?.people ?? []).map((person) => liveNames.get(person.id) ?? '…');
  // Someone's saves failing, and who saves instead (ADR 0015 decision 5), as the web says it.
  const failing = liveStatus?.failing ?? null;
  const saver = liveStatus?.saver ?? null;
  const nameOf = (id: string) => liveNames.get(id) ?? words.live.unknown;
  const failingText = failing
    ? filled(
        words.live[
          `failing${failing.id === current.current.ctx.identity.public.id ? 'Mine' : 'Theirs'}${
            saver === 'me' ? 'Me' : saver ? 'Other' : 'None'
          }`
        ],
        { name: nameOf(failing.id), saver: saver && saver !== 'me' ? nameOf(saver) : '' },
      )
    : null;
  const inSession = liveStatus
    ? `${others.length > 0 ? filled(words.live.with, { names: others.join(', ') }) : words.live.alone} · ${
        liveStatus.tooLarge !== null
          ? words.edit.tooLarge
          : (failingText ?? (liveStatus.saved ? words.edit.saved : words.edit.pending))
      }`
    : null;
  const said =
    inSession ??
    (liveOver && status === 'saved' && !onDevice ? words.live.over : null) ??
    (status === 'conflict'
      ? words.edit.conflictMine
      : status === 'too-large'
        ? words.edit.tooLarge
        : addingFiles && status !== 'error'
          ? words.edit.saving
          : status === 'saved' && onDevice
            ? words.edit.onDevice
            : words.edit[status]);
  return (
    // Above the keyboard: the editor's page shrinks to what shows, so its
    // format toolbar, fixed to the bottom while typing, rides the keyboard.
    <KeyboardAvoidingView
      style={styles.grow}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={headerHeight}
    >
      {confirm}
      <View style={[styles.status, stopped && styles.stopped]} testID="edit-status">
        <Text style={[styles.statusText, stopped && styles.stoppedText]}>{said}</Text>
        {liveNotice && <Text style={styles.statusText}>{liveNotice}</Text>}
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
        onShouldStartLoadWithRequest={({ url }) =>
          !loaded.current && (url === EDITOR_BASE || url === 'about:blank')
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

const styles = StyleSheet.create({
  grow: { flex: 1, backgroundColor: colors.background },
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
});
