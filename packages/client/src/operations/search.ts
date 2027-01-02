import {
  FolderId,
  IdentityId,
  PageId,
  RevisionId,
  sharingRoutes,
  SpaceId,
  structureRoutes,
} from '@wikistow/contracts';
import { z } from 'zod';
import { ApiError } from '../api/client.ts';
import { openOnDevice, sealOnDevice } from '../device-seal.ts';
import { canonical, decodeUtf8, utf8 } from '../encoding.ts';
import { CryptoError } from '../errors.ts';
import { linkKey, linkTableOf, type ReadWikilinks } from '../link-table.ts';
import { pageIndex, pagesTitled } from '../links.ts';
import { headingSource, type HeadingSource } from '../markdown/heading-source.ts';
import { parseWikilink } from '../markdown/wikilink.ts';
import { foldPropertyName, type PropertyData } from '../markdown/properties.ts';
import type { PagePayload } from '../payload.ts';
import { refusing, type SignedBy } from '../trust.ts';
import {
  hasTag,
  HeadingNames,
  indexedContent,
  SearchIndex,
  type IndexedLink,
  type IndexedPage,
  type IndexedText,
} from '../search.ts';
import { shownVersions, type RevisionOptions } from './pages.ts';
import { withQueued, type QueueEntry } from './queue.ts';
import { signedBy, type LoadedMetadata, type OpenedRevision } from './records.ts';
import type { ClientContext } from './session.ts';
import { loadStructure } from './spaces.ts';

/** A page as search lists it. */
export type SearchPage = {
  spaceId: SpaceId;
  pageId: PageId;
  /** The version whose title, text and properties are indexed. */
  revisionId: RevisionId;
  /** The folder it is directly in, or null at the space's top. */
  parentId: FolderId | null;
  /**
   * The folders it is in, outermost first, as far up as this person's tree
   * goes: those `path` names.
   */
  folderIds: FolderId[];
  /**
   * Where it is: the space's name, when this person holds the space, then
   * each folder's down to the page's, null where a name can't be opened.
   */
  path: (string | null)[];
  /**
   * The text indexed is a draft readers don't see: this person edits the
   * page, and it was never published or changed since.
   */
  draft: boolean;
  /**
   * Only with `draft`: the tree says the draft is the publication restored
   * (`draftRestored`), as **Discard changes** leaves it, so it is shown
   * without a draft label, as the sidebar shows it (#978). The server's word,
   * for display only: the text indexed and the view a hit opens go by `draft`.
   */
  restored?: boolean;
  /**
   * The page is a copy unpublished where it is: readers don't see it, and
   * the text indexed is its last publication. Never with `draft`.
   */
  unpublished: boolean;
};

/** Whether a page is shown with a draft label: its `draft`, unless the tree says it is the publication restored (#978). */
export const showsDraft = (doc: Pick<SearchPage, 'draft' | 'restored'>) =>
  doc.draft && doc.restored !== true;

export type IndexProgress = { pages: number; total: number };

/** The vault locked, access changed, or the caller gave up while indexing: nothing is kept. */
export class IndexAbandoned extends Error {
  constructor() {
    super('Indexing stopped');
    this.name = 'IndexAbandoned';
  }
}

/** A page as the index holds it, for what reads its properties or links (`PageIndex`). */
export type IndexedEntry = Readonly<Omit<SearchPage, 'folderIds' | 'path'>> & {
  readonly folderIds: readonly FolderId[];
  readonly path: readonly (string | null)[];
  readonly title: string;
  readonly properties: readonly Readonly<PropertyData>[];
  readonly links: readonly Readonly<IndexedLink>[];
  /**
   * When the server took the version indexed, as it says, not signed by its
   * author (`OpenedRevision.createdAt`); for a version this person saved on
   * this device, this device's time once the server confirmed it, until the
   * version is read from the server again. A change waiting on this device
   * keeps its base's. Null when unknown, as for a version kept on the device
   * before times were, until the server is asked (`updateIndex`).
   */
  readonly updated: string | null;
};

/** Which pages of the index to list (`PageIndex.list`). */
export type PageScope = {
  spaceId: SpaceId;
  /**
   * Only the pages directly in this folder, or at the space's top for null.
   * With `nested`, those in the folders under it too. Left out, the whole
   * space.
   */
  folderId?: FolderId | null;
  nested?: boolean;
  /** Only the pages tagged so (`hasTag`): what `tag:` search finds. */
  tag?: string;
};

/**
 * A search index of the pages this person can open (`indexSpaces`), which
 * also lists what it holds of them, for whatever reads their properties:
 * query tables, a folder's table, a reference to another page's value,
 * **Add property**'s suggestions. Each page is as search holds it, in the
 * version this person sees, so a page they can't open is never listed.
 *
 * It doesn't change once built: as pages change, a newer index stands in
 * for it (`with`, `updateIndex`; `usePageIndex`, in the app). Pages are
 * listed by title, then ID, so in the same order from one index to the
 * next, and hits with the same score and title by space, then ID. The
 * first read groups and sorts them; after that `page` takes constant time,
 * and `list` and `keys` time linear in the space's pages, their folders'
 * depth when `nested`, and their properties when matching a `tag` or
 * giving keys. An index derived from one already read is read from it,
 * sorting only the pages that changed.
 */
export class PageIndex extends SearchIndex<SearchPage> {
  #read: Lookup | null = null;
  // Each space's folders as listed for its pages here (`asQueued`).
  #trees: ReadonlyMap<SpaceId, IndexedTree> = new Map();

  /** The space `spaceId` as it was listed for the pages this index holds of it, if it was. */
  tree(spaceId: SpaceId): IndexedTree | undefined {
    return this.#trees.get(spaceId);
  }

  /** While the index is built: the space `spaceId` as its pages were listed. */
  addTree(spaceId: SpaceId, { space, shares, folders }: IndexedTree): void {
    this.#trees = new Map(this.#trees).set(spaceId, { space, shares, folders });
  }

  #withTrees(trees: ReadonlyMap<SpaceId, IndexedTree>): this {
    this.#trees = trees;
    return this;
  }

  override addText(doc: SearchPage, page: IndexedText): void {
    super.addText(doc, page);
    this.#read = null;
  }

  /** The page `pageId` in `spaceId`, or undefined if this person can't open it. */
  page(spaceId: SpaceId, pageId: PageId): IndexedEntry | undefined {
    return this.#lookup().byPage.get(pageKey(spaceId, pageId))?.entry;
  }

  /**
   * The names of the page's headings, in order, as the reader names them,
   * in the version this index holds, or a change waiting on this device
   * over it: what `[[Page#` offers (#1355). Null while they aren't read
   * yet (`readHeadings`). Read only by an index built with `readHeadings`
   * (`indexHeadings`, which reads the first 65,536 characters of a page's
   * body, in UTF-16 code units), and
   * none for a page this person can't open.
   */
  headings(spaceId: SpaceId, pageId: PageId): readonly string[] | null {
    const held = this.#lookup().byPage.get(pageKey(spaceId, pageId));
    return held ? held.page.headingNames.names : [];
  }

  /**
   * Read the page's headings' names now, if they are still to be read, as
   * when a link asks for them while the rest are read (`readHeadings`).
   * Gives whether they are read now, here or before, or false for a page
   * it doesn't hold or names it doesn't read.
   */
  async readHeadingsOf(spaceId: SpaceId, pageId: PageId): Promise<boolean> {
    const names = this.#lookup().byPage.get(pageKey(spaceId, pageId))?.page.headingNames;
    if (!names) return false;
    await names.read();
    return names.names !== null;
  }

  /**
   * Read the headings' names of its pages that aren't read yet, a page at
   * a time, giving way to whatever else waits between pages once
   * `sliceMs` have gone (`giveWay`), so neither search nor the app waits
   * on them (#1355). It ends early if `signal` aborts. Indexes holding the
   * same pages share what is read. Gives how many were read.
   */
  async readHeadings({
    signal,
    sliceMs = READ_SLICE_MS,
    giveWay = nextTask,
    now = Date.now,
  }: {
    signal?: AbortSignal;
    sliceMs?: number;
    giveWay?: () => Promise<void>;
    now?: () => number;
  } = {}): Promise<number> {
    let [from, read] = [now(), 0];
    for (const page of this.pages()) {
      if (!page.headingNames.toRead) continue;
      if (now() - from >= sliceMs) {
        await giveWay();
        from = now();
      }
      if (signal?.aborted) break;
      await page.headingNames.read();
      read += 1;
    }
    return read;
  }

  /**
   * The pages in `pageId`'s space that link to it, by title, then ID: each
   * page's links (`indexedLinks`) resolved as the reader resolves them,
   * through the version's link table when its entry names a page this
   * index holds, else by title among the space's pages here. A link
   * matching several pages counts only through its entry; one matching
   * none counts for nothing, and a page's links to itself aren't listed.
   * Built from this person's own index, so it lists only pages they can
   * open, each in the version they see. The first call for a space reads
   * every link of its pages; after that it takes constant time until the
   * space changes.
   */
  linksTo(spaceId: SpaceId, pageId: PageId): readonly IndexedEntry[] {
    const read = this.#lookup();
    let linked = read.linked.get(spaceId);
    if (!linked) read.linked.set(spaceId, (linked = linkedIn(read.bySpace.get(spaceId) ?? [])));
    return linked.get(pageId) ?? [];
  }

  /** The pages in `scope`, by title, then ID. */
  list({ spaceId, folderId, nested = false, tag }: PageScope): IndexedEntry[] {
    return (this.#lookup().bySpace.get(spaceId) ?? []).filter(
      (entry) =>
        (folderId === undefined ||
          entry.parentId === folderId ||
          (nested && (folderId === null || entry.folderIds.includes(folderId)))) &&
        (tag === undefined || hasTag(entry.properties, tag)),
    );
  }

  /**
   * The keys the pages in `scope` use, each once, as first written, in the
   * order they first appear (`list`'s, then each block's). Keys are the
   * same when a reference would take one for the other (`foldPropertyName`).
   */
  keys(scope: PageScope): string[] {
    const keys = new Map<string, string>();
    for (const { properties } of this.list(scope)) {
      for (const { key } of properties) {
        const folded = foldPropertyName(key);
        if (!keys.has(folded)) keys.set(folded, key);
      }
    }
    return [...keys.values()];
  }

  /**
   * Whether the index holds the page `pageId` in `spaceId` as a change
   * waiting on this device over the version it names (`WaitingText`), not
   * as that version's own text.
   */
  waiting(spaceId: SpaceId, pageId: PageId): boolean {
    const held = this.#lookup().byPage.get(pageKey(spaceId, pageId));
    return held !== undefined && typedOver.has(held.page);
  }

  /**
   * An index like this one, but holding `pages`, each in place of the page
   * with its space and page ID, and in each of `spaces` (every one for
   * `'all'`) no page `pages` leaves out. A page's content can be left out
   * if this index holds that version of it, or given as its time alone
   * (`VersionTime`): what the index holds of it stays, with that time. A
   * page given in the version and place this index holds it is kept as
   * indexed, its content and time too, unless given a time alone that
   * differs, or a change waiting on this device over it (`WaitingText`)
   * that differs from what is held. A change held so gives way to the
   * version's own content when that is given. Only the
   * text of pages that changed is read again (`SearchIndex`), and its
   * lookups are copied, in time linear in the pages it holds, then sorted
   * only where pages changed. With `trees`, each of `spaces` as listed
   * now, it holds those too (`tree`). If nothing changed, their folders
   * included, this index is returned itself. Neither index changes again.
   *
   * Pages a space in `spaces` no longer holds as they were are let go of
   * at once: the new index compacts, in time linear in all the postings,
   * though still without reading any text again. So nothing this person
   * may no longer open stays even in memory. Only a page given outside
   * `spaces` may, as the version it replaced, until the index next
   * compacts: for a change this person made, whose version before was theirs.
   */
  with(
    pages: Iterable<readonly [SearchPage, (IndexedText | WaitingText | VersionTime)?]>,
    {
      spaces = [],
      trees: listed,
    }: {
      spaces?: Iterable<SpaceId> | 'all';
      trees?: ReadonlyMap<SpaceId, IndexedTree>;
    } = {},
  ): PageIndex {
    const read = this.#lookup();
    const { byPage, bySpace } = read;
    const given = new Map<
      string,
      readonly [SearchPage, (IndexedText | WaitingText | VersionTime)?]
    >();
    for (const page of pages) given.set(pageKey(page[0].spaceId, page[0].pageId), page);
    const removed = new Map<string, Held>();
    const added: Held[] = [];
    for (const [key, [doc, give]] of given) {
      const held = byPage.get(key);
      const content = give && 'title' in give ? give : undefined;
      // A time alone, for the version held: it keeps what it held, such as a
      // change typed on this device over it (`withQueuedDrafts`), and takes
      // the time if there is one.
      const time = give && !('title' in give) ? give.updated : null;
      const kept = held?.entry.revisionId === doc.revisionId ? held.page : undefined;
      const at = time ?? kept?.updated ?? null;
      const typed = content !== undefined && 'waiting' in content && content.waiting === true;
      // The version held, given as typed over it, or given as its own over
      // what was typed: the same version, but not the same text (#423).
      const retyped =
        kept !== undefined &&
        content !== undefined &&
        (typed || typedOver.has(kept)) &&
        !(typed === typedOver.has(kept) && sameText(kept, content));
      if (held && sameDoc(held.entry, doc) && held.entry.updated === at && !retyped) continue;
      if (held) removed.set(key, held);
      const text = content ?? (kept && { ...kept, updated: at });
      if (!text) throw new Error('A page’s content is needed for a version the index doesn’t hold');
      const page = {
        doc,
        title: text.title,
        text: text.text,
        headings: text.headings ?? [],
        headingNames: HeadingNames.of(text.headingNames),
        properties: text.properties ?? [],
        links: text.links ?? [],
        updated: text.updated ?? null,
        // A change typed over a version keeps whose key signed that one.
        signed: text.signed ?? (typed ? kept?.signed : null) ?? null,
      };
      if (content ? typed : kept !== undefined && typedOver.has(kept)) typedOver.add(page);
      const { title, properties, links, updated } = page;
      added.push({ page, entry: { ...doc, title, properties, links, updated } });
    }
    const relisted = spaces === 'all' ? [...bySpace.keys()] : spaces;
    let relisting = false;
    for (const spaceId of relisted) {
      for (const entry of bySpace.get(spaceId) ?? []) {
        const key = pageKey(entry.spaceId, entry.pageId);
        const held = byPage.get(key);
        if (!given.has(key) && held) removed.set(key, held);
      }
      relisting = true;
    }
    const trees = new Map(spaces === 'all' && listed ? [] : this.#trees);
    if (listed && spaces !== 'all') for (const spaceId of spaces) trees.delete(spaceId);
    for (const [spaceId, { space, shares, folders }] of listed ?? []) {
      trees.set(spaceId, { space, shares, folders });
    }
    if (removed.size === 0 && added.length === 0) {
      if (sameTrees(this.#trees, trees)) return this;
      const next = this.derive([], []).#withTrees(trees);
      next.#read = read;
      return next;
    }
    const next = this.derive(
      [...removed.values()].map(({ page }) => page),
      added.map(({ page }) => page),
      { compact: relisting && removed.size > 0 },
    ).#withTrees(trees);
    next.#read = followed(read, removed, added);
    return next;
  }

  /**
   * An index like this one without the pages `gone` says, or this index
   * itself if it says none. By what it holds, not by page ID, so a page a
   * tree listed twice goes each time.
   */
  without(gone: (page: Readonly<IndexedPage<SearchPage>>) => boolean): PageIndex {
    const removed = this.pages().filter(gone);
    return removed.length === 0
      ? this
      : this.derive(removed, [], { compact: true }).#withTrees(this.#trees);
  }

  /**
   * An index like this one with each page where `place` says it is, and
   * without those it says null for, or this index itself if it changes
   * none (`asQueued`). Only the text of pages it places elsewhere is read
   * again. This index still holds them all, so none is let go of.
   */
  placed(place: (doc: SearchPage) => SearchPage | null): PageIndex {
    const removed: Readonly<IndexedPage<SearchPage>>[] = [];
    const added: Readonly<IndexedPage<SearchPage>>[] = [];
    for (const page of this.pages()) {
      const doc = place(page.doc);
      if (doc === page.doc) continue;
      removed.push(page);
      if (doc === null) continue;
      const elsewhere = { ...page, doc };
      if (typedOver.has(page)) typedOver.add(elsewhere);
      added.push(elsewhere);
    }
    return removed.length === 0 ? this : this.derive(removed, added).#withTrees(this.#trees);
  }

  protected override order(a: SearchPage, b: SearchPage): number {
    return compare(a.spaceId, b.spaceId) || compare(a.pageId, b.pageId);
  }

  #lookup(): Lookup {
    if (this.#read === null) {
      const read: Lookup = { bySpace: new Map(), byPage: new Map(), linked: new Map() };
      for (const page of this.pages()) {
        const { doc, title, properties, links, updated } = page;
        const entry: IndexedEntry = { ...doc, title, properties, links, updated };
        let space = read.bySpace.get(doc.spaceId);
        if (!space) read.bySpace.set(doc.spaceId, (space = []));
        space.push(entry);
        read.byPage.set(pageKey(doc.spaceId, doc.pageId), { entry, page });
      }
      for (const space of read.bySpace.values()) space.sort(byTitle);
      this.#read = read;
    }
    return this.#read;
  }
}

/**
 * The pages indexes hold as a change waiting on this device over the
 * version they name (`WaitingText`), not as that version's own text: never
 * kept as that version's (`keptPages`), and replaced by it when it is
 * opened again (`updateIndex`).
 */
const typedOver = new WeakSet<Readonly<IndexedPage<SearchPage>>>();

/**
 * Whether `held` holds `content`: its title, text, headings and their
 * names, properties, links and time. Names not read yet aren't known to
 * be the same.
 */
function sameText(held: Readonly<IndexedPage<SearchPage>>, content: IndexedText): boolean {
  return (
    held.title === content.title &&
    held.text === content.text &&
    JSON.stringify(held.headings) === JSON.stringify(content.headings ?? []) &&
    held.headingNames.same(HeadingNames.of(content.headingNames)) &&
    JSON.stringify(held.properties) === JSON.stringify(content.properties ?? []) &&
    JSON.stringify(held.links) === JSON.stringify(content.links ?? []) &&
    held.updated === (content.updated ?? null)
  );
}

/** A space as listed for the pages an index holds of it: itself, its shares and its folders. */
export type IndexedTree = Pick<
  Awaited<ReturnType<typeof loadStructure>>,
  'space' | 'shares' | 'folders'
>;

/**
 * Whether two indexes' spaces have the same folders, in the same places, by
 * the same names, whatever order the server listed them in: it promises none.
 */
function sameTrees(
  a: ReadonlyMap<SpaceId, IndexedTree>,
  b: ReadonlyMap<SpaceId, IndexedTree>,
): boolean {
  const order = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  const said = ({ folders, shares }: IndexedTree) =>
    JSON.stringify([
      shares.toSorted((x, y) => order(x.shareId, y.shareId)),
      folders
        .toSorted((x, y) => order(x.id, y.id))
        .map(({ id, parentId, metadata }) => [id, parentId, metadata]),
    ]);
  return (
    a.size === b.size &&
    [...a].every(([spaceId, tree]) => {
      const other = b.get(spaceId);
      return other !== undefined && (other === tree || said(other) === said(tree));
    })
  );
}

/** A page an index holds: as it lists it, and as it indexed it. */
type Held = { entry: IndexedEntry; page: Readonly<IndexedPage<SearchPage>> };

/**
 * What a `PageIndex` holds, grouped to read: each space's pages by title,
 * each page, and for the spaces asked about so far, the pages linking to
 * each page (`linksTo`).
 */
type Lookup = {
  bySpace: Map<SpaceId, IndexedEntry[]>;
  byPage: Map<string, Held>;
  linked: Map<SpaceId, ReadonlyMap<string, IndexedEntry[]>>;
};

const pageKey = (spaceId: SpaceId, pageId: PageId) => `${spaceId}/${pageId}`;

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const byTitle = (a: IndexedEntry, b: IndexedEntry) =>
  a.title.localeCompare(b.title) || compare(a.pageId, b.pageId);

/** Whether a page is where `held` is, as the same version, and labelled the same. */
function sameDoc(held: IndexedEntry, doc: SearchPage): boolean {
  const same = (a: readonly unknown[], b: readonly unknown[]) =>
    a.length === b.length && a.every((value, i) => value === b[i]);
  return (
    held.revisionId === doc.revisionId &&
    held.parentId === doc.parentId &&
    held.draft === doc.draft &&
    (held.restored ?? false) === (doc.restored ?? false) &&
    held.unpublished === doc.unpublished &&
    same(held.folderIds, doc.folderIds) &&
    same(held.path, doc.path)
  );
}

/**
 * `read` without the pages `removed` and with `added`: only the spaces
 * they're in are sorted again, and a few pages are put in their place
 * rather than sorting the space again.
 */
function followed(
  read: Lookup,
  removed: ReadonlyMap<string, Held>,
  added: readonly Held[],
): Lookup {
  const byPage = new Map(read.byPage);
  const bySpace = new Map(read.bySpace);
  const linked = new Map(read.linked);
  const changed = new Set<SpaceId>();
  for (const [key, held] of removed) {
    byPage.delete(key);
    changed.add(held.entry.spaceId);
  }
  for (const held of added) {
    byPage.set(pageKey(held.entry.spaceId, held.entry.pageId), held);
    changed.add(held.entry.spaceId);
  }
  const gone = new Set([...removed.values()].map(({ entry }) => entry));
  for (const spaceId of changed) {
    const entries = (bySpace.get(spaceId) ?? []).filter((entry) => !gone.has(entry));
    const more = added.filter(({ entry }) => entry.spaceId === spaceId).map(({ entry }) => entry);
    if (more.length > 8) {
      entries.push(...more);
      entries.sort(byTitle);
    } else {
      for (const entry of more) entries.splice(sortedAt(entries, entry), 0, entry);
    }
    if (entries.length > 0) bySpace.set(spaceId, entries);
    else bySpace.delete(spaceId);
    // Worked out again when next asked: a title or link here may have changed.
    linked.delete(spaceId);
  }
  return { byPage, bySpace, linked };
}

/**
 * For the pages of one space, `entries` by title, the pages linking to each
 * page, by its ID, in `entries`' order (`PageIndex.linksTo`).
 */
function linkedIn(entries: readonly IndexedEntry[]): Map<string, IndexedEntry[]> {
  // The names of the folders above a page: the last of its path's names.
  const titles = pageIndex(
    entries.map((entry) => ({
      id: entry.pageId,
      title: entry.title,
      folders: entry.path.slice(entry.path.length - entry.folderIds.length).map((n) => n ?? ''),
    })),
  );
  const linked = new Map<string, IndexedEntry[]>();
  for (const entry of entries) {
    const targets = new Set<string>();
    for (const { key, pageId } of entry.links) {
      if (pageId !== null && titles.titles.has(pageId)) targets.add(pageId);
      else {
        const [only, ...more] = pagesTitled(key, [], titles);
        if (only !== undefined && more.length === 0) targets.add(only);
      }
    }
    targets.delete(entry.pageId);
    for (const target of targets) {
      const into = linked.get(target);
      if (into) into.push(entry);
      else linked.set(target, [entry]);
    }
  }
  return linked;
}

/** Where `entry` goes in `entries`, sorted `byTitle`. */
function sortedAt(entries: readonly IndexedEntry[], entry: IndexedEntry): number {
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (byTitle(entries[mid] as IndexedEntry, entry) < 0) low = mid + 1;
    else high = mid;
  }
  return low;
}

/**
 * `index` as the app's tree shows its pages with `entries`, the changes
 * waiting on this device (ADR 0009, decision 7, `withQueued`): without a
 * page deleted here, or in a folder deleted here, and with those moved
 * here, or in a folder moved or renamed here, where they are now (#1312).
 * The rest are as `index` has them, and if no change moves any, it is
 * `index` itself. Read from it, but keep and update `index`: a change
 * discarded puts its pages back where that has them.
 *
 * The changes apply to each space as it was listed for `index`
 * (`PageIndex.tree`), never to another listing, which someone else's
 * change may have come before or after.
 */
export function asQueued(index: PageIndex, entries: readonly QueueEntry[]): PageIndex {
  const spaces = new Map<SpaceId, SearchPage[]>();
  for (const { kind, spaceId } of entries) {
    if (kind === 'delete' || kind === 'move' || kind === 'rename') spaces.set(spaceId, []);
  }
  if (spaces.size === 0) return index;
  for (const { doc } of index.pages()) spaces.get(doc.spaceId)?.push(doc);
  const places = new Map(
    [...spaces].map(([spaceId, docs]) => [
      spaceId,
      queuedPlaces(index.tree(spaceId), spaceId, docs, entries),
    ]),
  );
  return index.placed((doc) => {
    const place = places.get(doc.spaceId);
    return place ? place(doc) : doc;
  });
}

/** Where `entries` put `docs`, the pages of `tree` (`asQueued`), or null for one they delete. */
function queuedPlaces(
  tree: IndexedTree | undefined,
  spaceId: SpaceId,
  docs: readonly SearchPage[],
  entries: readonly QueueEntry[],
): (doc: SearchPage) => SearchPage | null {
  const pages = docs.map(({ pageId, parentId }) => ({
    id: pageId,
    parentId,
    permissionVersion: 0,
    position: null,
    draftHead: null,
    publishedHead: null,
    draftChanges: false,
    title: null,
    emoji: null,
    icon: null,
    symbol: null,
    region: null,
  }));
  const queued = withQueued(
    { ...(tree ?? { space: null, shares: [], folders: [] }), agentActivity: null, pages },
    spaceId,
    // Not the drafts, which the index holds as typed, nor pages made here.
    entries.filter(({ kind }) => kind !== 'page'),
  );
  const places = placesIn(queued.folders);
  const parents = new Map(queued.pages.map(({ id, parentId }) => [id, parentId]));
  const same = (a: readonly unknown[], b: readonly unknown[]) =>
    a.length === b.length && a.every((value, i) => value === b[i]);
  return (doc) => {
    const parentId = parents.get(doc.pageId);
    if (parentId === undefined) return null;
    const { folderIds, path: names } = places.of(parentId);
    // The space's name, if the index has one, comes before its folders'.
    const path = [...doc.path.slice(0, doc.path.length - doc.folderIds.length), ...names];
    if (same(folderIds, doc.folderIds) && same(path, doc.path)) return doc;
    return { ...doc, parentId, folderIds: [...folderIds], path };
  };
}

/**
 * For the folders of a tree, where what is directly in each one is, or at
 * the top for null: the folders it is in, outermost first, and their names.
 */
function placesIn(folders: IndexedTree['folders']) {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  type Place = {
    readonly folderIds: readonly FolderId[];
    readonly path: readonly (string | null)[];
  };
  const known = new Map<FolderId | null, Place>();
  return {
    of(parentId: FolderId | null): Place {
      const found = known.get(parentId);
      if (found) return found;
      const path: (string | null)[] = [];
      const folderIds: FolderId[] = [];
      const seen = new Set<string>();
      for (let id = parentId; id !== null && !seen.has(id);) {
        seen.add(id);
        const folder = byId.get(id);
        if (!folder) break;
        path.unshift(nameOf(folder.metadata));
        folderIds.unshift(id);
        id = folder.parentId;
      }
      const place = { folderIds, path };
      known.set(parentId, place);
      return place;
    },
  };
}

/** Pages opened at a time, so progress moves while a large space is indexed. */
const CHUNK = 100;

export const nameOf = (loaded: LoadedMetadata | null) =>
  loaded?.opened.kind === 'current' ? loaded.opened.metadata.name : null;

/**
 * A search index of every page this person (or agent) can read, each from
 * the version they see (`shownVersions`): readers the publication, editors
 * the draft, labelled `draft` when readers see something else, or a copy's
 * last publication, labelled `unpublished` as readers see none. Built from a
 * fresh listing of each space each time, so a page whose access was lost is
 * not in it. `spaceIds` limits it to those spaces; otherwise it covers each
 * space listed as held or shared with this person, skipping one that is
 * gone by the time it is loaded or fails its checks.
 *
 * A page whose shown version is in `kept`, as an earlier index read it
 * (`keptPages`), is indexed from there without being opened; a version's
 * content never changes. A page whose version's author's key opens no more
 * is left out, wherever it was read from (`withoutRefused`). Others come from the revision cache where they can.
 * With `readLinks`, each page also keeps its links (`indexedLinks`), for
 * `PageIndex.linksTo`, read with it; without, none, as search needs none.
 * With `readHeadings`, it keeps how to read its headings' names, which
 * `PageIndex.readHeadings` reads once the index is built, for
 * `PageIndex.headings` (#1355), as the phone's editor offers them;
 * without, none. A page opened in a version `named` holds, as an earlier
 * index read it (`keptPages`), takes its names from there, read or still
 * to read, rather than read them again: offline too, where nothing is
 * taken from `kept`. A page taken from `kept` keeps what the index it came
 * from read, so build from an index read with the same options.
 * If the cache is cleared (the vault locks, or access changes) or `signal`
 * aborts, it stops with `IndexAbandoned` and what it built is dropped.
 *
 * With `from: 'kept'`, as offline (ADR 0009, decision 9), it asks the
 * server nothing: it covers the spaces kept on the device, as last listed,
 * and only their pages whose version is kept (`ctx.keptContent`). One whose
 * kept version can't be read is left out, alone (#2017).
 */
export async function indexSpaces(
  ctx: ClientContext,
  {
    spaceIds,
    kept,
    from = 'server',
    onProgress,
    signal,
    readLinks,
    readHeadings,
    named,
  }: {
    spaceIds?: readonly SpaceId[];
    kept?: KeptPages | null;
    from?: 'server' | 'kept';
    onProgress?: (progress: IndexProgress) => void;
    signal?: AbortSignal;
    readLinks?: ReadWikilinks;
    readHeadings?: ReadHeadings;
    named?: KeptPages | null;
  } = {},
): Promise<PageIndex> {
  const live = liveness(ctx, signal);
  let spaces: Awaited<ReturnType<typeof loadSpaces>>;
  if (from === 'kept') {
    spaces = keptSpaces(ctx, spaceIds);
  } else {
    const ids = spaceIds ?? (await readableSpaces(ctx));
    live();
    spaces = await loadSpaces(ctx, ids, spaceIds === undefined);
  }
  const index = new PageIndex();
  for (const { spaceId, ...tree } of spaces) index.addTree(spaceId, tree);
  await readPages(ctx, spaces, {
    reuse: (spaceId, page, head) => {
      const found = kept?.get(head);
      // One kept without its time is opened again, to be asked for it (`timed`).
      return found?.spaceId === spaceId && found.pageId === page && found.updated !== null
        ? found
        : undefined;
    },
    versions: from === 'server' ? { timed: true } : { from },
    live,
    onProgress,
    reads: { readLinks, readHeadings, named },
    each: (doc, content) => content && index.addText(doc, content),
  });
  return withoutRefused(ctx, index);
}

/**
 * `index` without the pages it holds in a version whose author's key opens
 * no more, as after **Not them?** (`opensNoMore`, #1345). Asked last of all,
 * as an index is given, so it covers what an earlier index read, what this
 * one held, and what it read before a decline that came as it was built.
 */
function withoutRefused(ctx: ClientContext, index: PageIndex): PageIndex {
  const refused = refusing(ctx);
  return index.without(({ signed }) => refused(signed));
}

// Each index as last read, and what the session trusted then (`TrustStore.narrowed`).
const lastRead = new WeakMap<PageIndex, { trustAt: number; index: PageIndex }>();

/**
 * `index`, built earlier and held since, as it may be read now: without the
 * pages it holds by a key that opens no more since (`withoutRefused`), as
 * once a decline made on another device came (#1559). The same object for
 * every reader until whom the session trusts narrows, and `index` itself
 * while nothing it holds is refused.
 */
export function readableIndex(ctx: ClientContext, index: PageIndex): PageIndex {
  const trustAt = ctx.trust.narrowed;
  const last = lastRead.get(index);
  if (last?.trustAt === trustAt) return last.index;
  const readable = withoutRefused(ctx, index);
  lastRead.set(index, { trustAt, index: readable });
  return readable;
}

/**
 * When the server took a version an index holds, given alone
 * (`PageIndex.with`), as for one held without it: null if it still isn't known.
 */
export type VersionTime = { readonly updated: string | null };

/**
 * A change waiting on this device, given to `PageIndex.with` for the version
 * it was typed over (ADR 0009, decision 7): its text, which isn't that
 * version's, so it goes in over what the index holds of the version.
 */
export type WaitingText = IndexedText & { readonly waiting: true };

/** What changed since an index was built, for `updateIndex` to follow. */
export type IndexChanges = {
  /** The spaces whose trees may have changed, or every one. */
  spaces: 'all' | readonly SpaceId[];
  /** Drafts this person saved since, in the order saved. */
  saved?: readonly SavedVersion[];
};

/** A draft this person saved: the version written, and the one it was saved over (`basedOn`). */
export type SavedVersion = {
  spaceId: SpaceId;
  pageId: PageId;
  basedOn: RevisionId;
  revisionId: RevisionId;
  /** The payload written, as the server holds it: its title, Markdown and link table. */
  payload: Pick<PagePayload, 'title' | 'markdown' | 'extensions'>;
  /**
   * When it was saved, by this device's clock once the server confirmed it
   * (`IndexedEntry.updated`); null or left out if unknown. A save still
   * waiting on this device names its base as the version (`revisionId` is
   * `basedOn`), and keeps the time the index holds for that. Its text goes
   * in over what the index holds of its base (`WaitingText`). A listing of
   * its space takes it as it waits then instead (`updateIndex`).
   */
  updated?: string | null;
};

/**
 * `index`, following `changes`: each space they name is listed again, as
 * `indexSpaces` lists it, and what it holds now stands in for what `index`
 * held of it (`PageIndex.with`). A space gone, or failing its checks, is
 * dropped; with `'all'`, so is one no longer listed as held or shared.
 * Only the versions `index` doesn't hold are opened, or holds without the
 * time the server took them, which is asked for (`timed`), or whose
 * author's key opens no more, which are refused so and go, and only the
 * pages that changed, or took their time, are indexed again, so if nothing
 * did, `index` is returned itself. Stops with `IndexAbandoned` as `indexSpaces` does.
 *
 * A draft this person saved, in a space not listed, is put in without
 * listing anything, where it was, as the draft its editor sees, if `index`
 * holds the page in the version it was saved over, or in the one saved
 * before it. Otherwise, as when the page is new to the index, someone
 * else's version came between, or access changed, its space is listed.
 * A save, given as it is written, needs nothing from the server. Links are
 * kept with `readLinks`, and headings' names with `readHeadings`, as
 * `indexSpaces` keeps them.
 *
 * In a space listed, a change waiting on this device goes in over the
 * version it was typed over (`waitingOver`). It is read from the queue as
 * it is now, not from the saves noted. So a save into the queue is kept
 * when it was noted with its space's listing, or only as its space.
 */
export async function updateIndex(
  ctx: ClientContext,
  index: PageIndex,
  changes: IndexChanges,
  {
    onProgress,
    signal,
    readLinks,
    readHeadings,
  }: {
    onProgress?: (progress: IndexProgress) => void;
    signal?: AbortSignal;
    readLinks?: ReadWikilinks;
    readHeadings?: ReadHeadings;
  } = {},
): Promise<PageIndex> {
  const live = liveness(ctx, signal);
  const all = changes.spaces === 'all';
  const listing = new Set<SpaceId>(changes.spaces === 'all' ? [] : changes.spaces);
  // Each saved page's version as saved in turn; one not saved over the
  // version before it has its space listed instead. With each, its time:
  // one waiting on this device, saved over its base, keeps the base's.
  const saves = new Map<string, SavedVersion>();
  const times = new Map<string, string | null>();
  for (const saved of all ? [] : (changes.saved ?? [])) {
    if (listing.has(saved.spaceId)) continue;
    const key = pageKey(saved.spaceId, saved.pageId);
    const before =
      saves.get(key)?.revisionId ?? index.page(saved.spaceId, saved.pageId)?.revisionId;
    if (before === saved.basedOn) {
      saves.set(key, saved);
      if (saved.revisionId !== saved.basedOn) times.set(key, saved.updated ?? null);
    } else listing.add(saved.spaceId);
  }
  const ids = all ? await readableSpaces(ctx) : [...listing];
  live();
  const pages: [SearchPage, (IndexedText | WaitingText | VersionTime)?][] = [];
  const trees = new Map<SpaceId, IndexedTree>();
  if (ids.length > 0) {
    const listed = await loadSpaces(ctx, ids, true);
    for (const { spaceId, ...tree } of listed) trees.set(spaceId, tree);
    await readPages(ctx, listed, {
      reuse: (spaceId, page, head) => {
        const held = index.page(spaceId, page);
        // One held without its time is opened again, to be asked for it
        // (`timed`), and one held as a change waiting on this device over
        // it, as the server has it now: the change was sent, discarded, or
        // waits on the person's choice.
        return held?.revisionId === head && held.updated !== null && !index.waiting(spaceId, page)
          ? 'held'
          : undefined;
      },
      versions: { timed: true },
      live,
      onProgress,
      reads: { readLinks, readHeadings },
      each: (doc, content) => {
        // The version held, opened again only for its time (`reuse`).
        const again =
          content &&
          index.page(doc.spaceId, doc.pageId)?.revisionId === doc.revisionId &&
          !index.waiting(doc.spaceId, doc.pageId);
        pages.push(
          again ? [doc, { updated: content.updated ?? null }] : content ? [doc, content] : [doc],
        );
      },
    });
    pages.push(
      ...(await waitingOver(ctx, index, pages, { live, reads: { readLinks, readHeadings } })),
    );
  }
  for (const [key, saved] of saves) {
    const held = index.page(saved.spaceId, saved.pageId);
    if (!held || listing.has(saved.spaceId)) continue;
    // As in `readPages`: locking stops the links' reads.
    live();
    pages.push([
      {
        spaceId: held.spaceId,
        pageId: held.pageId,
        revisionId: saved.revisionId,
        parentId: held.parentId,
        folderIds: [...held.folderIds],
        path: [...held.path],
        // As `readPages` labels a draft saved since: one readers don't see.
        draft: true,
        unpublished: false,
      },
      {
        ...(await contentOfPayload(saved.payload, { readLinks, readHeadings })),
        updated: times.has(key) ? (times.get(key) ?? null) : held.updated,
        // Still on this device (`OfflineQueue.drafts`): typed over its base.
        ...(saved.revisionId === saved.basedOn ? { waiting: true as const } : {}),
      },
    ]);
  }
  live();
  return withoutRefused(ctx, index.with(pages, { spaces: all ? 'all' : ids, trees }));
}

/**
 * `index`, built from what's kept, with the pages it lacks whose kept version
 * can be read now, as one another program held for a moment as it was built
 * (#2017): `index` itself if there are none. What it holds stays as it is,
 * changes waiting on this device included, and the server is asked nothing.
 * Stops with `IndexAbandoned` as `indexSpaces` does.
 */
export async function withKeptNow(
  ctx: ClientContext,
  index: PageIndex,
  { signal, readLinks }: { signal?: AbortSignal; readLinks?: ReadWikilinks } = {},
): Promise<PageIndex> {
  const lacking = keptSpaces(ctx, undefined).map((space) => ({
    ...space,
    pages: space.pages.filter((page) => !index.page(space.spaceId, page.id)),
  }));
  const pages: [SearchPage, IndexedText][] = [];
  await readPages(ctx, lacking, {
    reuse: () => undefined,
    versions: { from: 'kept' },
    live: liveness(ctx, signal),
    onProgress: undefined,
    reads: { readLinks },
    each: (doc, content) => content && pages.push([doc, content]),
  });
  return withoutRefused(ctx, index.with(pages));
}

/**
 * The changes waiting on this device (`OfflineQueue.drafts`) for the pages
 * in `listed`, as typed (`WaitingText`), with the time of the version each
 * was typed over. A page goes in only where the listing found that version.
 * A change discarded since isn't in the queue, and one over a version that
 * someone else's replaced gives way to theirs. Given after `listed`, each
 * stands in for its page there (`PageIndex.with`).
 */
async function waitingOver(
  ctx: ClientContext,
  index: PageIndex,
  listed: readonly (readonly [SearchPage, (IndexedText | WaitingText | VersionTime)?])[],
  { live, reads }: { live: () => void; reads: PageReads },
): Promise<[SearchPage, WaitingText][]> {
  const drafts = (await ctx.keptContent?.queue.drafts().catch(() => null)) ?? [];
  live();
  if (drafts.length === 0) return [];
  const found = new Map(listed.map((page) => [pageKey(page[0].spaceId, page[0].pageId), page]));
  const waiting: [SearchPage, WaitingText][] = [];
  for (const draft of drafts) {
    const page = found.get(pageKey(draft.spaceId, draft.pageId));
    if (!page || page[0].revisionId !== draft.basedOn) continue;
    const [{ restored: _, ...doc }, given] = page;
    // As in `readPages`: locking stops the links' reads.
    live();
    waiting.push([
      // As a save is labelled: what was typed is no reader's, nor a restore any more.
      { ...doc, draft: true },
      {
        ...(await contentOfPayload(draft.payload, reads)),
        // The version's time as listed, or as held when reused.
        updated: given
          ? (given.updated ?? null)
          : (index.page(doc.spaceId, doc.pageId)?.updated ?? null),
        ...(given && 'signed' in given && { signed: given.signed ?? null }),
        waiting: true,
      },
    ]);
  }
  live();
  return waiting;
}

/**
 * Whether `after` lacks a version of a page `before` held: the page is
 * gone, or another version stands in for it, but for a draft this person
 * saved over (`saved`), which was theirs to open, where one of their saves
 * of the page stands in for it. Linear in `before`'s pages and `saved`.
 */
export function letGo(
  before: PageIndex,
  after: PageIndex,
  saved: readonly SavedVersion[] = [],
): boolean {
  // Each page's versions saved over, and saved.
  const mine = new Map<string, { over: Set<RevisionId>; made: Set<RevisionId> }>();
  for (const { spaceId, pageId, basedOn, revisionId } of saved) {
    const key = pageKey(spaceId, pageId);
    const page = mine.get(key) ?? { over: new Set(), made: new Set() };
    page.over.add(basedOn);
    page.made.add(revisionId);
    mine.set(key, page);
  }
  return before.pages().some(({ doc }) => {
    const now = after.page(doc.spaceId, doc.pageId);
    if (!now) return true;
    if (now.revisionId === doc.revisionId) return false;
    const own = mine.get(pageKey(doc.spaceId, doc.pageId));
    return !own?.over.has(doc.revisionId) || !own.made.has(now.revisionId);
  });
}

/** Throws `IndexAbandoned` once the revision cache is cleared, or `signal` aborts. */
function liveness(ctx: ClientContext, signal: AbortSignal | undefined) {
  const generation = ctx.revisions.generation;
  return () => {
    if (signal?.aborted || ctx.revisions.generation !== generation) throw new IndexAbandoned();
  };
}

/**
 * The trees of the spaces `ids`. With `skipGone`, one gone by the time it
 * is loaded, closed to this person, or failing its checks is left out.
 */
async function loadSpaces(ctx: ClientContext, ids: readonly SpaceId[], skipGone: boolean) {
  const spaces = await Promise.all(
    ids.map(async (spaceId) => {
      try {
        return { spaceId, ...(await loadStructure(ctx, spaceId)) };
      } catch (error) {
        if (skipGone && (error instanceof CryptoError || unreachable(error))) return null;
        throw error;
      }
    }),
  );
  return spaces.filter((space) => space !== null);
}

/**
 * The trees of the spaces kept on the device (those of `ids`), as last
 * listed, with only the pages whose shown version is kept.
 */
function keptSpaces(ctx: ClientContext, ids: readonly SpaceId[] | undefined) {
  const kept = ctx.keptContent;
  if (!kept) return [];
  return (ids ?? kept.spaceIds()).flatMap((spaceId) => {
    const tree = kept.space(spaceId)?.tree;
    return tree ? [{ spaceId, ...tree, pages: kept.shownPages(tree) }] : [];
  });
}

/**
 * Each page of `spaces` as search lists it (`each`), with what its version
 * gives the index: `reuse`'s, or nothing if `reuse` says the index being
 * updated holds it (`'held'`), else opened. A page whose version can't be
 * opened is left out. Progress goes by the pages read.
 */
async function readPages(
  ctx: ClientContext,
  spaces: Awaited<ReturnType<typeof loadSpaces>>,
  {
    reuse,
    versions: options,
    live,
    onProgress,
    reads,
    each,
  }: {
    reuse: (spaceId: SpaceId, pageId: PageId, head: RevisionId) => IndexedText | 'held' | undefined;
    /**
     * How each version is opened: with when the server took it asked for, if
     * held without (`timed`), or from what's kept alone.
     */
    versions: Pick<RevisionOptions, 'timed' | 'from'>;
    live: () => void;
    onProgress: ((progress: IndexProgress) => void) | undefined;
    reads: PageReads;
    each: (doc: SearchPage, content: IndexedText | null) => void;
  },
): Promise<void> {
  live();
  const total = spaces.reduce((sum, space) => sum + space.pages.length, 0);
  let done = 0;
  onProgress?.({ pages: done, total });
  for (const { spaceId, space, folders, pages } of spaces) {
    const places = placesIn(folders);
    const top = space ? [nameOf(space.metadata)] : [];
    for (let at = 0; at < pages.length; at += CHUNK) {
      const chunk = pages.slice(at, at + CHUNK);
      // Each page's version as reused; a copy unpublished where it is lists
      // no head, so it is always opened.
      const reused = new Map<PageId, { revisionId: RevisionId; content: IndexedText | null }>();
      for (const page of chunk) {
        const head = page.draftHead ?? page.publishedHead;
        const found = head === null ? undefined : reuse(spaceId, page.id, head);
        if (head !== null && found !== undefined) {
          reused.set(page.id, { revisionId: head, content: found === 'held' ? null : found });
        }
      }
      const unkept = chunk.filter((page) => !reused.has(page.id));
      const versions =
        unkept.length > 0 ? await shownVersions(ctx, spaceId, unkept, options) : null;
      live();
      // One at a time, each read checked first: locking or giving up stops
      // the reads, rather than leave them queued with the pages' text.
      const opened = new Map<PageId, Awaited<ReturnType<typeof contentOf>>>();
      for (const page of unkept) {
        live();
        opened.set(page.id, await contentOf(spaceId, page.id, versions?.get(page.id), reads));
      }
      live();
      for (const page of chunk) {
        const version = reused.get(page.id) ?? opened.get(page.id);
        if (!version) continue;
        const { folderIds, path } = places.of(page.parentId);
        each(
          {
            spaceId,
            pageId: page.id,
            revisionId: version.revisionId,
            parentId: page.parentId,
            folderIds: [...folderIds],
            path: [...top, ...path],
            draft: page.draftHead !== null && (page.publishedHead === null || page.draftChanges),
            ...(page.draftHead !== null &&
              page.publishedHead !== null &&
              page.draftChanges &&
              page.draftRestored === true && { restored: true }),
            unpublished: page.draftHead === null && page.publishedHead === null,
          },
          version.content,
        );
      }
      done += chunk.length;
      onProgress?.({ pages: done, total });
    }
  }
}

/**
 * What an index read from each version it holds, by that version, so a
 * later index can take it without opening the version again (`indexSpaces`).
 */
export type KeptPages = ReadonlyMap<
  RevisionId,
  {
    spaceId: SpaceId;
    pageId: PageId;
    title: string;
    text: string;
    headings: readonly number[];
    /** As read, or to be read (`HeadingNames`). */
    headingNames: readonly string[] | HeadingNames;
    properties: readonly Readonly<PropertyData>[];
    links: readonly Readonly<IndexedLink>[];
    updated: string | null;
    signed: Readonly<SignedBy> | null;
  }
>;

export const keptPages = (index: SearchIndex<SearchPage>): KeptPages =>
  new Map(
    // What was typed over a version isn't that version's (`WaitingText`).
    index
      .pages()
      .filter((page) => !typedOver.has(page))
      .map(({ doc, title, text, headings, headingNames, properties, links, updated, signed }) => [
        doc.revisionId,
        {
          spaceId: doc.spaceId,
          pageId: doc.pageId,
          title,
          text,
          headings,
          // As read, or still to read, for the next index to read.
          headingNames: headingNames.names ?? headingNames,
          properties,
          links,
          updated,
          signed,
        },
      ]),
  );

const KeptScalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const KeptProperty = z.object({
  key: z.string(),
  type: z.enum(['list', 'number', 'boolean', 'date', 'url', 'wikilink', 'text']),
  value: z.union([KeptScalar, z.array(z.union([KeptScalar, z.array(KeptScalar)]))]),
}) satisfies z.ZodType<PropertyData>;
// A link as kept: its key, and the page its table entry names, or null.
const KeptLink = z.tuple([z.string(), PageId.nullable()]);
// Whose key signed the version (`SignedBy`): the author, their key version, and the key's hash or null.
const KeptSigned = z.tuple([IdentityId, z.number().int(), z.string().nullable()]);
const KeptJson = z.array(
  z.tuple([
    RevisionId,
    SpaceId,
    PageId,
    z.string(),
    z.string(),
    z.array(z.number().int().nonnegative()),
    z.array(z.string()),
    z.array(KeptProperty),
    z.array(KeptLink),
    z.iso.datetime().nullable(),
    KeptSigned.nullable(),
  ]),
);

// The desktop app keeps the index between launches as these bytes (#3),
// sealed for this person (`sealOnDevice`), so the file can't be taken for
// another account or server's. They are bound to the app's `build` too:
// another build may reduce pages differently (`searchText`), so its file
// opens as nothing and every page is read again. So does one kept before
// headings, their names (#1355), properties, links, times or signers (#1345)
// were (its rows have a field fewer), whatever its build.
const KEPT_KEY = 'search-index-key/v1';
const keptAd = (ctx: ClientContext, build: string) =>
  canonical('search-index/v1', [ctx.installationId, ctx.identity.public.id, build]);

/**
 * `kept`, sealed for this person on this server and build. A page whose
 * headings' names aren't read yet is left out, to be read again.
 */
export function sealKept(ctx: ClientContext, kept: KeptPages, build: string): Uint8Array {
  const named = [...kept].flatMap(([id, page]) => {
    const names = HeadingNames.of(page.headingNames).names;
    return names ? [[id, page, names] as const] : [];
  });
  const json = named.map(([id, page, names]) => [
    id,
    page.spaceId,
    page.pageId,
    page.title,
    page.text,
    page.headings,
    names,
    page.properties,
    page.links.map(({ key, pageId }) => [key, pageId]),
    page.updated,
    page.signed && [page.signed.authorId, page.signed.keyVersion, page.signed.signer ?? null],
  ]);
  return sealOnDevice(ctx.identity, KEPT_KEY, keptAd(ctx, build), utf8(JSON.stringify(json)));
}

/** What `sealKept` sealed, or null if it isn't this person's on this server and build, or is damaged. */
export function openKept(ctx: ClientContext, sealed: Uint8Array, build: string): KeptPages | null {
  const plaintext = openOnDevice(ctx.identity, KEPT_KEY, keptAd(ctx, build), sealed);
  if (!plaintext) return null;
  try {
    const json = KeptJson.parse(JSON.parse(decodeUtf8(plaintext, 'search index')));
    return new Map(
      json.map(
        ([
          id,
          spaceId,
          pageId,
          title,
          text,
          headings,
          headingNames,
          properties,
          links,
          updated,
          signed,
        ]) => [
          id,
          {
            spaceId,
            pageId,
            title,
            text,
            headings,
            headingNames,
            properties,
            links: links.map(([key, target]) => ({ key, pageId: target })),
            updated,
            signed: signed && {
              authorId: signed[0],
              keyVersion: signed[1],
              ...(signed[2] !== null && { signer: signed[2] }),
            },
          },
        ],
      ),
    );
  } catch {
    return null;
  }
}

/**
 * What a version of the page gives the index, when it opens, read with
 * `reads`: its headings' names as `reads.named` holds them for the version,
 * if it does, as they are the version's text's.
 */
async function contentOf(
  spaceId: SpaceId,
  pageId: PageId,
  version: OpenedRevision | null | undefined,
  reads: PageReads,
): Promise<{ revisionId: RevisionId; content: IndexedText } | null> {
  if (version?.opened.kind !== 'current') return null;
  const { revisionId } = version.record;
  const held = reads.readHeadings ? reads.named?.get(revisionId) : undefined;
  const names =
    held?.spaceId === spaceId && held.pageId === pageId
      ? HeadingNames.of(held.headingNames)
      : undefined;
  const content = await contentOfPayload(version.opened.payload, reads, names);
  return {
    revisionId,
    content: { ...content, updated: version.createdAt, signed: signedBy(version) },
  };
}

/**
 * What a payload gives the index: its title, its text and properties, and
 * with `readLinks`, its links, with `readHeadings`, its headings' names:
 * `names` if given, as read from the same text before.
 */
async function contentOfPayload(
  payload: Pick<PagePayload, 'title' | 'markdown' | 'extensions'>,
  { readLinks, readHeadings }: PageReads,
  names?: HeadingNames,
): Promise<IndexedText> {
  return {
    title: payload.title,
    ...indexedContent(payload.markdown),
    headingNames: !readHeadings
      ? HeadingNames.none
      : (names ?? namesLater(payload.markdown, readHeadings)),
    links: readLinks ? await indexedLinks(payload, readLinks) : [],
  };
}

/**
 * Reads the names of a page's headings, as the reader names them, which
 * `[[Page#` offers (#1355), from what `headingSource` took of it:
 * `headingNamesOf` in `@wikistow/client/reader`, maybe somewhere it can
 * end. None if it can't.
 */
export type ReadHeadings = (source: HeadingSource) => Promise<readonly string[]>;

/**
 * How to read `markdown`'s headings' names once the index is ready
 * (`PageIndex.readHeadings`), not now: holding only the part of it they
 * are read from until then, not the page.
 */
function namesLater(markdown: string, readHeadings: ReadHeadings): HeadingNames {
  const source = headingSource(markdown);
  return new HeadingNames(null, () => readHeadings(source));
}

/**
 * What reading a page for the index reads beyond its text, if asked: its
 * links, and how to read its headings' names, later, or the names an
 * earlier index held for the version (`named`, by revision).
 */
type PageReads = {
  readLinks?: ReadWikilinks | undefined;
  readHeadings?: ReadHeadings | undefined;
  named?: KeptPages | null | undefined;
};

// Where a wikilink may be written: every one is, in the body, a property's
// value or a reference, as the tokenizer reads it (`wikilinkSyntax`), and
// so is some text that isn't one, in code say.
const WRITTEN_WIKILINK = /!?\[\[[^[\]\r\n]*\]\]/g;

/**
 * The page links a payload's link table would hold entries for
 * (`tableWikilinks`: the body's, a property's value that is one wikilink,
 * and the page a reference to another page's value names), each target
 * once, with the page its table entry names. Links to this page's own
 * headings (`[[#Heading]]`) and embeds are left out.
 *
 * Reading Markdown takes some milliseconds a page, so it is read only when
 * needed. Each `[[…]]` written anywhere in it is found first; when the
 * table has an entry for each, those are its links, as the save that wrote
 * the table read them. Else its links are read with `read`, and a body
 * whose links can't be read, in time or at all, has none.
 */
async function indexedLinks(
  payload: Pick<PagePayload, 'markdown' | 'extensions'>,
  read: ReadWikilinks,
): Promise<IndexedLink[]> {
  if (!payload.markdown.includes('[[')) return [];
  const table = linkTableOf(payload);
  const written = new Set<string>();
  for (const [source] of payload.markdown.matchAll(WRITTEN_WIKILINK)) {
    const link = parseWikilink(source);
    if (link && !link.embed && !link.unsupported && link.target !== '') written.add(linkKey(link));
  }
  if ([...written].every((key) => table.has(key))) {
    return [...written].map((key) => ({ key, pageId: table.get(key) ?? null }));
  }
  let found: Awaited<ReturnType<ReadWikilinks>>;
  try {
    found = await read(payload.markdown);
  } catch {
    return [];
  }
  const links = new Map<string, PageId | null>();
  for (const link of found) {
    if (link.embed || link.target === '') continue;
    const key = linkKey(link);
    if (!links.has(key)) links.set(key, table.get(key) ?? null);
  }
  return [...links].map(([key, pageId]) => ({ key, pageId }));
}

/**
 * Every space this person holds or has something shared in, as the server
 * lists them. Its word is enough here: each tree and version is checked
 * against the space it is loaded for.
 */
export async function readableSpaces(ctx: ClientContext): Promise<SpaceId[]> {
  const [{ spaces }, { shares }] = await Promise.all([
    ctx.api.call(structureRoutes.listSpaces),
    ctx.api.call(sharingRoutes.sharedWithMe),
  ]);
  return [...new Set([...spaces.map((s) => s.id), ...shares.map((s) => s.share.spaceId)])];
}

// Listed, then gone or closed to this person before its tree was loaded.
export const unreachable = (error: unknown) =>
  error instanceof ApiError && (error.status === 403 || error.status === 404);

/** How long `PageIndex.readHeadings` reads before it gives way: under a frame. */
const READ_SLICE_MS = 8;

/** After what else is waiting: timers, input, a frame to draw. */
const nextTask = () => new Promise<void>((resume) => setTimeout(resume, 0));
