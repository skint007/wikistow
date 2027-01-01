// What the Pages tab lists: the spaces, what is shared with the person, and
// a space's or folder's folders and pages, each as a row with the name it
// shows. Kept apart from the screens, so it runs in Node's tests.
import type { PageIcon } from './page-icons';
import type {
  ClientContext,
  copyOperations,
  keptOperations,
  moveOperations,
  movedOperations,
  orderOperations,
  pageOperations,
  PageWriter,
  queueOperations,
  searchOperations,
  sharingOperations,
  spaceOperations,
  trashOperations,
  watchTreeChanges,
} from '@wikistow/client';
import type { ReaderLibrary } from './reader';
import type { HintsLibrary } from './search';
import type { FolderTableLibrary } from './folder-table';
import type { CommentsLibrary } from './comments';
import type { EditLibrary } from './editing';
import type { OwnerLibrary } from './owner-work';
import type { SharingLibrary } from './sharing';
import type { AgentsLibrary } from './agents';
import type { AssistantLibrary } from './assistant';
import { noWord } from './connection';
import { UNSAFE_TEXT, type FolderId, type PageId, type SpaceId } from '@wikistow/contracts';
import { filled } from './words';
import { storedImage, storedSymbol, tintOf, type Tint } from './looks';

type Space = Awaited<ReturnType<typeof spaceOperations.loadSpaces>>[number];
type SharedItem = sharingOperations.SharedItem;
export type Tree = Awaited<ReturnType<typeof spaceOperations.loadTree>>;
type Metadata = Space['metadata'];

/** The client library's calls the tab makes, once libsodium is ready. */
export interface PagesLibrary {
  loadSpaces(ctx: ClientContext): Promise<Space[]>;
  sharedWithMe(ctx: ClientContext): Promise<SharedItem[]>;
  loadTree(ctx: ClientContext, spaceId: SpaceId): Promise<Tree>;
  /** A space's folders and their names, without opening its pages, as a share's places need. */
  loadStructure: typeof spaceOperations.loadStructure;
  /** The pages this person can read, indexed for the Search tab, from the server or what's kept. */
  indexSpaces: typeof searchOperations.indexSpaces;
  /** An index with drafts saved since, as those waiting on this phone (`updateIndex`). */
  updateIndex: typeof searchOperations.updateIndex;
  /** An index as the tree shows its pages with the changes waiting on this phone (`asQueued`, #1312). */
  asQueued: typeof searchOperations.asQueued;
  /** What an index read, by version, for the next build to take again (`keptPages`). */
  keptPages: typeof searchOperations.keptPages;
  /** The links a page's text holds, which the index keeps for query tables and Linked from. */
  readWikilinksHere: typeof import('@wikistow/client').readWikilinksHere;
  /** Its headings' names, as the reader names them, which the index keeps for `[[Page#` (#1355). */
  indexHeadings: searchOperations.ReadHeadings;
  /** The person's spaces in order, with their home space (`homeId`). */
  loadSpaceOrder: typeof spaceOperations.loadSpaceOrder;
  childrenInOrder: typeof import('@wikistow/client').childrenInOrder;
  /** Whether a page shows its draft as changed, as the web's tree marks it (`showsDraftChanges`). */
  showsDraftChanges: typeof import('@wikistow/client').showsDraftChanges;
  /** The space list and Shared with me as last kept; throws `NotKept` with none. */
  keptSpaceList: typeof keptOperations.keptSpaceList;
  /** A space's tree as last kept, its kept pages only. */
  keptTree: typeof keptOperations.keptTree;
  NotKept: typeof keptOperations.NotKept;
  /** Keep every page of `spaces`, or of every space, current (`keptOperations.keep`). */
  keep(
    ctx: ClientContext,
    spaces: 'all' | readonly SpaceId[],
    /** Every page, or those opened on this phone (`opened` now, and those marked before). */
    scope: keptOperations.KeepScope,
    opened: readonly { spaceId: SpaceId; pageId: PageId }[],
    /** How far it got, as the keeper keeps pages. */
    onProgress?: (progress: keptOperations.KeepProgress) => void,
  ): Promise<void>;
  watchTreeChanges: typeof watchTreeChanges;
  /** Hear each new version of the person's contacts record, from any device (#1442). */
  watchContactsChanges: typeof import('@wikistow/client').watchContactsChanges;
  /** The record as the server holds it, if newer than the session's, not taken (`readNewerContacts`). */
  readNewerContacts: typeof import('@wikistow/client').readNewerContacts;
  /** The settings that follow the account, for a session (`synced-settings.ts`). */
  accountSettings: typeof import('@wikistow/client').accountSettings;
  /** The pages opened lately on this phone, for a session (`favourites.ts`). */
  recentPages: typeof import('@wikistow/client').recentPages;
  /** Today's note, found or made (#1734, `todaysNote`), one press at a time in the app (`turn`). */
  daily: {
    todaysNote: typeof import('@wikistow/client').todaysNote;
    source: typeof import('@wikistow/client').dailyNotesSource;
    turn: import('@wikistow/client').DailyNotesSource['turn'];
  };
  /** Hear each time the session takes a newer record (`watchContacts`). */
  watchContacts: typeof import('@wikistow/client').watchContacts;
  /** What a record that fails its checks throws, on which the session must stop. */
  CryptoError: typeof import('@wikistow/client').CryptoError;
  /** What a page's screen reads it with (`reader.ts`). */
  reader: ReaderLibrary;
  /** What the Search tab's hints read a query and the index's tags with (#1268). */
  searchHints: HintsLibrary;
  /** What a folder's table reads and saves with (#1246, `folder-table.ts`). */
  folderTable: FolderTableLibrary;
  /** Changes made while reading (`@wikistow/client/reading-changes`): ticks, their queue and flush. */
  reading: typeof import('@wikistow/client/reading-changes');
  loadPage: typeof pageOperations.loadPage;
  /** This person's own name for one of their agents, from their contacts record (`agentLabelName`). */
  agentLabelName: typeof import('@wikistow/client').agentLabelName;
  /** Publish the page's draft as the server has it now (`publishPage`). */
  publishPage: typeof pageOperations.publishPage;
  /** Hide the page from readers (`unpublishPage`), refused if what was seen changed since. */
  unpublishPage: typeof pageOperations.unpublishPage;
  /**
   * Make a copy of another page a page of its own here, its draft from its
   * latest publication (`detachPublication`, section 13).
   */
  detachPublication: typeof import('@wikistow/client').publicationOperations.detachPublication;
  /** A space's public links, by page (`publicLinkOperations.list`). */
  publicLinks: typeof import('@wikistow/client').publicLinkOperations.list;
  /** Turning a public link on and off, and uploading its public page (`public-links.ts`). */
  links: import('./public-links').LinkLibrary;
  /** Publishing to another space, and the page's copies there (`publish-elsewhere.ts`). */
  publication: import('./publish-elsewhere').PublicationLibrary;
  /** A page's info as worked out from what's kept; throws `NotKept` with none. */
  keptPageInfo: typeof keptOperations.keptPageInfo;
  keptPageNow: typeof keptOperations.keptPageNow;
  /** A version, from what's kept first, else the server (`openRevisionOf`). */
  openRevisionOf: typeof pageOperations.openRevisionOf;
  readAttachment: typeof pageOperations.readAttachment;
  /** A folder's or space's own image from its metadata, as the picker offers it again (#1412). */
  folderIconOf: typeof import('@wikistow/client').folderIconOf;
  /** A page's published versions, newest first: an editor reads an unpublished copy's last; History lists them. */
  loadHistory: typeof pageOperations.loadHistory;
  /** What each of a page's published versions changed while reading (ADR 0008), as History labels them. */
  versionChanges: typeof pageOperations.versionChanges;
  /** What History's Restore as draft and Discard changes call (`restoring.ts`). */
  restoring: import('./restoring').RestoreLibrary;
  /** Where a move took a page, if this person can open it there. */
  movedTo: typeof movedOperations.movedTo;
  /** A new draft on top of the last (`editing.ts`). */
  saveDraft: typeof pageOperations.saveDraft;
  /** A file sealed and uploaded for the page's draft, as the editor adds one. */
  uploadAttachment: typeof pageOperations.uploadAttachment;
  /** What editing saves with, as the web does (`editing.ts`). */
  editing: EditLibrary;
  /**
   * How drafts and their files are written, as the web writes them: to the
   * server, or into this phone's queue offline, with no answer, or while
   * the page has a change waiting there (`createPageWriter`).
   */
  pageWriter(ctx: ClientContext, isOnline: () => boolean): PageWriter;
  /** Upload a draft's file as this phone's queue holds it, sealed already (`ServerWrites.uploadBlob`). */
  uploadHeld(
    ctx: ClientContext,
    page: { spaceId: SpaceId; pageId: PageId },
    blob: Uint8Array,
  ): Promise<void>;
  /** A change's text as the person copies it: its title, then its Markdown. */
  changeText: typeof queueOperations.changeText;
  /** A new page's payload, as a share's draft is saved (`newPayload`). */
  newPayload: typeof import('@wikistow/client').newPayload;
  /** A page made for a link to one that doesn't exist, as the web's editor makes one. */
  createPage: typeof pageOperations.createPage;
  /** A new page's ID, made here so a page whose answer was lost can be sent again under it. */
  newPageId(): PageId;
  /** The pages a link in a draft may name, as it is titled (`draftLinkTargets`). */
  draftLinkTargets: typeof import('@wikistow/client').draftLinkTargets;
  /** The pages a link names by its title (`resolveWikilinks`): what the editor's picks are checked against. */
  resolveWikilinks: typeof import('@wikistow/client').resolveWikilinks;
  /** Whether a title can be written as a link's target, as Create page asks. */
  writableInLink: typeof import('@wikistow/client').writableInLink;
  /** Sharing a space or folder, and who has access, for its owners (`sharing.ts`). */
  sharing: SharingLibrary;
  /** Owner work: Give access, Add again, renewing and finishing rotations (#1262). */
  owner: OwnerLibrary;
  /** Making, renaming, ordering and deleting the person's spaces (#1243), as the web's rail and space menu do. */
  spaces: {
    createSpace: typeof spaceOperations.createSpace;
    saveSpaceOrder: typeof spaceOperations.saveSpaceOrder;
    /** A space's name and emoji (`updateMetadata` with `subject: { kind: 'space' }`). */
    updateMetadata: typeof spaceOperations.updateMetadata;
    deleteSpace: typeof spaceOperations.deleteSpace;
  };
  /** A person's agents (#1266): enrolling, picks, groups and revoking. */
  agents: AgentsLibrary;
  /** The page chat with an assistant this app runs (#1274), and adding one. */
  assistant: AssistantLibrary;
  /** The trash of the spaces this person owns (protocol section 10), as the web's Trash reads and empties it. */
  trash: {
    load: typeof trashOperations.loadTrash;
    restore: typeof trashOperations.restoreTrash;
    purge: typeof trashOperations.purgeTrash;
    empty: typeof trashOperations.emptyTrash;
    /** How long something stays in the trash (`TRASH_DAYS`). */
    days: number;
  };
  /**
   * A space's tree with the changes waiting on this phone (ADR 0009,
   * decision 7), as the web's tree shows them: folders and pages made
   * offline, renamed, moved or deleted (`withQueued`).
   */
  withQueued: typeof queueOperations.withQueued;
  /** What a page made offline says of itself until it is made (`queuedPageInfo`). */
  queuedPageInfo: typeof queueOperations.queuedPageInfo;
  /** What Changes made offline says of each change and offers (#1286), by the web's offline note's rules. */
  offlineChanges: import('./offline-changes').OfflineRules;
  /** New page from template, as the web's makes one (#1240). */
  templates: {
    templatesIn: typeof import('@wikistow/client').templatesIn;
    templateFields: typeof import('@wikistow/client').templateFields;
    fillTemplate: typeof import('@wikistow/client').fillTemplate;
    createFromTemplate: typeof pageOperations.createFromTemplate;
  };
  /** A page's Rename… (#1241), as the web's menu renames one (`page-rename.ts`). */
  rename: {
    renamePage: typeof import('@wikistow/client').renamePage;
    operations: typeof import('@wikistow/client').renameOperations;
    onDevice: typeof import('@wikistow/client').renameOnDevice;
    draftOnly: typeof import('@wikistow/client').draftOnly;
    renamedReason: typeof import('@wikistow/client').renamedReason;
    titleOf: typeof import('@wikistow/client').titleOf;
    NoDraftToRename: typeof import('@wikistow/client').NoDraftToRename;
    RenameSendsFirst: typeof import('@wikistow/client').RenameSendsFirst;
    RenameNeedsQueue: typeof import('@wikistow/client').RenameNeedsQueue;
  };
  /** A page's comments and New comments (#1259), as the web's comments panel has them. */
  comments: CommentsLibrary;
  /** What a page or folder's sheet in the tree does (#1241), as the web's menus do it. */
  manage: {
    /** A move within one space, worked out: whether it crosses a share's edge, and what it changes. */
    previewMove: typeof moveOperations.previewMove;
    /** Make a move worked out by `previewMove`. */
    moveNode: typeof moveOperations.moveNode;
    /** A copy, or a move into another space, worked out (`copyOperations.previewCopy`), for Copy to… and Move to…. */
    previewCopy: typeof copyOperations.previewCopy;
    /** Make a copy or move worked out by `previewCopy`. */
    makeCopy: typeof copyOperations.makeCopy;
    /** `makeCopy` stopped before its finish was sent: nothing was made. */
    CopyStopped: typeof copyOperations.CopyStopped;
    /** What a failed `makeCopy` means to the person (`FinishUnknown`, `PagesRefused`). */
    copyFailure: typeof import('@wikistow/client').copyFailure;
    PagesRefused: typeof import('@wikistow/client').PagesRefused;
    /** A finish that may have made it, which isn't offered again (#1368). */
    FinishUnknown: typeof import('@wikistow/client').FinishUnknown;
    /** What a failed move, copy, or move into another space says, as the web's (`move-messages.ts`). */
    moveSaid: typeof import('@wikistow/client').moveSaid;
    copySaid: typeof import('@wikistow/client').copySaid;
    /** Write positions in a folder, or at the top (`orderOperations.arrange`). */
    arrange: typeof orderOperations.arrange;
    refusePlacing: typeof orderOperations.refusePlacing;
    sortByName: typeof orderOperations.sortByName;
    /** Whether a change waiting here holds Sort by name back (#1656). */
    undoesSort: typeof import('@wikistow/client').undoesSort;
    stepping: typeof orderOperations.stepping;
    /** Positions for what a whole space brought into a folder with an order of its own (#1368). */
    filling: typeof orderOperations.filling;
    undoing: typeof orderOperations.undoing;
    /** Whether deleting a change waiting here drops it for good, made here and never sent. */
    droppedOnDelete: typeof queueOperations.droppedOnDelete;
    /** Whether deleting a page offers to drop its changes waiting here, as the web's dialog (#1341). */
    dropOffered: typeof queueOperations.dropOffered;
    /** A delete that would drop its item for good, where the person was told the trash (#1618). */
    DropsForGood: typeof queueOperations.DropsForGood;
    /** Undo a delete: restore the trash item it is (`restoreDeleted`). */
    restoreDeleted: typeof trashOperations.restoreDeleted;
    /**
     * Whether this owner still has to confirm who added them to the space
     * (protocol section 6.5), as the web's owner check asks: they take no
     * owner action, as deleting, until they do, in the browser.
     */
    adderToConfirm(ctx: ClientContext, spaceId: SpaceId): Promise<boolean>;
  };
  /** Import and export (#1273), as the web's dialogs do them (`transfer.ts`). */
  transfer: {
    /** An export as a zip, its bytes to the caller as they are made. */
    zipExport: typeof import('@wikistow/client').zipExport;
    ExportAbandoned: typeof import('@wikistow/client').exportOperations.ExportAbandoned;
    /** A zip's file name, from what was exported: a name every system takes. */
    safeName: typeof import('@wikistow/client').safeName;
    archiveFiles: typeof import('@wikistow/client').archiveFiles;
    importFromOf: typeof import('@wikistow/client').importFromOf;
    readImport: typeof import('@wikistow/client').readImport;
    importNotes: typeof import('@wikistow/client').importOperations.importNotes;
    ImportStopped: typeof import('@wikistow/client').importOperations.ImportStopped;
    UnreadableArchive: typeof import('@wikistow/client').UnreadableArchive;
    /** The largest page, in words, as a note too large to import is said to be. */
    maxPage: string;
  };
}

/**
 * `ask`'s answer, or what the phone kept (ADR 0009, decision 4): offline,
 * the server isn't asked; asked with no answer, or a 5xx, it is what's
 * kept, if anything is. The connection sees each answer, or its want, for
 * itself (`Connection.watch`). With nothing kept the failure stands.
 */
export async function orKept<T>(
  online: boolean,
  ask: () => Promise<T>,
  kept: () => T | Promise<T>,
  library: Pick<PagesLibrary, 'NotKept'>,
): Promise<T> {
  if (!online) return kept();
  try {
    return await ask();
  } catch (error) {
    // Given up by the app, as when the vault locks: no word on the server.
    if (!noWord(error) || givenUp(error)) throw error;
    try {
      return await kept();
    } catch (failure) {
      throw failure instanceof library.NotKept ? error : failure;
    }
  }
}

/** Whether a request failed because the app gave it up, rather than for want of an answer. */
function givenUp(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error && cause.name === 'AbortError';
}

/**
 * When what the phone shows offline was last kept: the latest time a space
 * was listed, or null if none was.
 */
export function keptAsOf(ctx: ClientContext): Date | null {
  const kept = ctx.keptContent;
  let latest: number | null = null;
  for (const spaceId of kept?.spaceIds() ?? []) {
    const at = Date.parse(kept?.space(spaceId)?.listedAt ?? '');
    if (Number.isFinite(at) && (latest === null || at > latest)) latest = at;
  }
  return latest === null ? null : new Date(latest);
}

/** What a row is called where its own name can't be shown, in the language shown. */
export type Unnamed = {
  /** A space whose name doesn't open. */
  space: string;
  /** A folder whose name doesn't open. */
  folder: string;
  /** A page with no title, or whose version doesn't open. */
  page: string;
};

/** A space, or something shared with the person: what opens to a tree. */
export type PlaceRow = {
  key: string;
  spaceId: SpaceId;
  /** The folder it opens at, or null for the whole space. */
  folderId: FolderId | null;
  name: string;
  /** Its emoji, or the initials of its name. */
  badge: string;
  /** Its own image, as a `data:` address, shown in place of the badge (#1244). */
  image: string | null;
  /** Its icon of the icon set, by name, shown in place of the badge where the phone's set has it (#1363). */
  symbol: string | null;
  /** A line under the name: who shared it. */
  detail?: string;
};

export type NodeRow =
  | {
      kind: 'folder';
      id: FolderId;
      name: string;
      emoji: string;
      /** Its tint (`tintOf`), which the palette shown paints, and its own image in place of the emoji (#1244). */
      tint: Tint;
      image: string | null;
      /** Its icon of the icon set, by name, in place of the emoji where the phone's set has it (#1363). */
      symbol: string | null;
    }
  | {
      kind: 'page';
      id: PageId;
      name: string;
      emoji: string | null;
      /** Its icon of the icon set, by name, as the version shown names it (#1363). */
      symbol: string | null;
      /** Its image icon, as the version shown names it, which the tree reads to draw (#1440). */
      icon: PageIcon | null;
    };

// Invisible code points `UNSAFE_TEXT` lets through, which can hide part of a
// name: the soft hyphen (`pay\u00ADroll` reads as payroll), zero-width space,
// word joiner, invisible operators and the BOM.
const INVISIBLE = /[\u00ad\u200b\u2060-\u2064\ufeff]/;

/**
 * Text someone else chose, with every control, text-direction or invisible
 * code point shown as `[U+202E]`, so it can't reorder or hide the text
 * around it (protocol section 3.3), as the web shows names (`plainText`).
 */
export function shown(text: string): string {
  let out = '';
  for (const char of text) {
    if (UNSAFE_TEXT.test(char) || INVISIBLE.test(char) || !char.isWellFormed()) {
      out += `[U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}]`;
    } else out += char;
  }
  return out;
}

/**
 * A name put into a sentence, isolated so that right-to-left text or digits
 * in it can't carry into the words around it, as the web's `Name` does with
 * `<bdi>` (protocol section 3.3). `name` is shown already (`shown`).
 */
export const isolated = (name: string) => `\u2068${name}\u2069`;

/** Up to two initials from a name, or `?` for none, as the web's tiles have. */
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    // The first character as a reader sees one: a flag or an accented letter whole.
    .map((word) =>
      new Intl.Segmenter().segment(word)[Symbol.iterator]().next().value?.segment.toUpperCase(),
    )
    .join('') || '?';

/** How a folder shows whose metadata names no emoji, as on the web (`DEFAULT_FOLDER_LOOK`). */
const FOLDER_EMOJI = '⭐';

const opened = (metadata: Metadata) =>
  metadata?.opened.kind === 'current' ? metadata.opened.metadata : null;

/** A space's or folder's own name, as written, if it opened. */
export const openedName = (metadata: Metadata) => opened(metadata)?.name ?? null;

function place(
  key: string,
  spaceId: SpaceId,
  folderId: FolderId | null,
  metadata: Metadata,
  unnamed: string,
): PlaceRow {
  const name = opened(metadata);
  const text = name ? shown(name.name) : unnamed;
  return {
    key,
    spaceId,
    folderId,
    name: text,
    badge: name?.emoji ? shown(name.emoji) : name ? initials(text) : '⚠️',
    image: name ? storedImage(name) : null,
    symbol: name ? storedSymbol(name) : null,
  };
}

/** The spaces, in the order the server lists them: the home space first, then the person's. */
export const spaceRows = (spaces: readonly Space[], unnamed: Unnamed): PlaceRow[] =>
  spaces.map((space) => place(`space:${space.id}`, space.id, null, space.metadata, unnamed.space));

/** Who shared something, as the web says it, in the language shown. */
export type SharedWords = {
  spaceBy: string;
  folderBy: string;
  spaceByOwner: string;
  folderByOwner: string;
};

/**
 * What is shared with the person (section 7.7), as the web's Shared with me
 * lists it, in the server's order: a whole space or a folder, by its own
 * name, and who shared it. Nothing above a shared folder is named.
 */
export const sharedRows = (
  items: readonly SharedItem[],
  unnamed: Unnamed,
  words: SharedWords,
): PlaceRow[] =>
  items.map((item) => {
    const space = item.folderId === null;
    const by = item.sharedBy?.label;
    return {
      ...place(
        `share:${item.share.shareId}`,
        item.share.spaceId,
        item.folderId,
        item.root,
        space ? unnamed.space : unnamed.folder,
      ),
      detail: by
        ? filled(space ? words.spaceBy : words.folderBy, { name: isolated(shown(by)) })
        : space
          ? words.spaceByOwner
          : words.folderByOwner,
    };
  });

/**
 * The folders and pages directly in `folderId`, or at the top of the space
 * for null, in the order the web lists them (`childrenInOrder`): the
 * folder's own, or by name, folders first.
 */
export function nodeRows(
  tree: Tree,
  folderId: FolderId | null,
  library: Pick<PagesLibrary, 'childrenInOrder'>,
  unnamed: Unnamed,
): NodeRow[] {
  // Ordered by the names as written, as the web orders them, and shown after.
  const folderName = (folder: Tree['folders'][number]) =>
    opened(folder.metadata)?.name ?? unnamed.folder;
  const pageName = (page: Tree['pages'][number]) =>
    page.title?.trim() ? page.title : unnamed.page;
  return library
    .childrenInOrder(tree, folderId, { folder: folderName, page: pageName })
    .map((child) =>
      child.kind === 'folder' ? folderRow(child.node, unnamed) : pageRow(child.node, unnamed),
    );
}

/** A folder's row, by its name and look in its tree. */
export function folderRow(folder: Tree['folders'][number], unnamed: Unnamed) {
  const name = opened(folder.metadata);
  return {
    kind: 'folder' as const,
    id: folder.id,
    name: shown(name?.name ?? unnamed.folder),
    emoji: name ? shown(name.emoji ?? FOLDER_EMOJI) : '⚠️',
    tint: tintOf(name?.tint),
    image: name ? storedImage(name) : null,
    symbol: name ? storedSymbol(name) : null,
  };
}

/** A page's row, by its title and look in its tree. */
export function pageRow(page: Tree['pages'][number], unnamed: Unnamed) {
  return {
    kind: 'page' as const,
    id: page.id,
    name: shown(page.title?.trim() ? page.title : unnamed.page),
    emoji: page.emoji ? shown(page.emoji) : null,
    // A page's own image shows in place of its icon, as on the web, and
    // its emoji until the image is read, or where it can't be (#1440).
    symbol: page.icon ? null : (page.symbol ?? null),
    icon: page.icon ?? null,
  };
}

/**
 * The ids and positions of what is directly in `folderId`, or at the top,
 * in the order `nodeRows` lists them: what Move up, Move down and Sort by
 * name write from (#1241).
 */
export function shownChildren(
  tree: Tree,
  folderId: FolderId | null,
  library: Pick<PagesLibrary, 'childrenInOrder'>,
  unnamed: Unnamed,
): { id: string; position: string | null }[] {
  const folderName = (folder: Tree['folders'][number]) =>
    opened(folder.metadata)?.name ?? unnamed.folder;
  const pageName = (page: Tree['pages'][number]) =>
    page.title?.trim() ? page.title : unnamed.page;
  return library
    .childrenInOrder(tree, folderId, { folder: folderName, page: pageName })
    .map((child) => ({ id: child.node.id, position: child.node.position }));
}

/**
 * The name of the folder `folderId` in `tree`, or of the space for null, to
 * title its screen. Null when the tree doesn't list it: someone who holds
 * only folders in a space sees no space (section 7.7).
 */
export function placeName(tree: Tree, folderId: FolderId | null, unnamed: Unnamed): string | null {
  if (folderId === null) {
    if (!tree.space) return null;
    const name = opened(tree.space.metadata);
    return name ? shown(name.name) : unnamed.space;
  }
  const folder = tree.folders.find((each) => each.id === folderId);
  if (!folder) return null;
  const name = opened(folder.metadata);
  return name ? shown(name.name) : unnamed.folder;
}

/** The page's address in the web app, to open it in the browser until the phone reads it. */
export const pageAddress = (server: string, spaceId: string, pageId: string) =>
  `${server}/s/${encodeURIComponent(spaceId)}/p/${encodeURIComponent(pageId)}`;

/** An image a page shows: its attachment's size, and how many times the page uses it. */
export type WantedImage<A> = { id: string; uses: number; size: number; attachment: A };

/**
 * Read a page's images, in the page's order, `atOnce` at a time: those
 * whose bytes fit `each` and, each use counted, `all` together. An image
 * is asked for once what the page lists of it fits beside those taken and
 * those being read; one that fails, or reads larger than it lists, isn't
 * shown, and gives its share back to those after it. Stops asking once `signal` aborts, as when
 * the page is left.
 */
export async function readImages<A>(
  wanted: readonly WantedImage<A>[],
  read: (attachment: A) => Promise<Uint8Array>,
  {
    each,
    all,
    atOnce = 4,
    signal,
  }: { each: number; all: number; atOnce?: number; signal?: AbortSignal | undefined },
): Promise<Map<string, Uint8Array>> {
  const images = new Map<string, Uint8Array>();
  let spent = 0;
  let reserved = 0;
  const reading: { image: WantedImage<A>; cost: number; bytes: Promise<Uint8Array | null> }[] = [];
  let next = 0;
  const ask = () => {
    while (reading.length < atOnce && next < wanted.length && !signal?.aborted) {
      const image = wanted[next]!;
      const cost = image.size * image.uses;
      // Never to fit, whatever the reads under way come to: passed over.
      if (image.size > each || spent + cost > all) {
        next += 1;
        continue;
      }
      // To fit only if one under way fails: asked for once they're done.
      if (spent + reserved + cost > all) return;
      next += 1;
      reserved += cost;
      // One that fails isn't shown, as the web shows an image it can't open.
      // Larger than the page lists is let go of as it comes, so what's
      // held stays within what was set aside for it.
      const bytes = read(image.attachment).then(
        (got) => (got.length <= image.size ? got : null),
        () => null,
      );
      reading.push({ image, cost, bytes });
    }
  };
  ask();
  while (reading.length > 0 && !signal?.aborted) {
    const { image, cost, bytes } = reading.shift()!;
    const got = await bytes;
    reserved -= cost;
    if (got && got.length <= each && spent + got.length * image.uses <= all) {
      spent += got.length * image.uses;
      images.set(image.id, got);
    }
    ask();
  }
  return images;
}

/** `bytes` as a person reads a size, in the units every language here writes so. */
export function sizeText(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  const shown = unit === 0 || size >= 10 ? Math.round(size) : Math.round(size * 10) / 10;
  return `${shown} ${units[unit]}`;
}
