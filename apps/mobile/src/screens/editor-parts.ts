// What the editor page (`apps/mobile-editor`) draws with the app's help, as
// the web's editor draws it with its own: diagrams, in the session's
// diagram frame, which the reader's share (`Diagrams`); and query tables and
// references to other pages' values, from the session's search index, sent
// to the editor as the space's pages, as this person may see them now
// (`IndexOpening`), with each page's headings for `[[Page#`. The index is
// wanted only once the text has a query block or a reference to another
// page, Add property asks for the keys the folder's pages use, or a link
// asks for another page's headings (`want`).
import type { PageId, SpaceId } from '@wikistow/contracts';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { DiagramFailed } from '../diagrams';
import type { Tree } from '../pages';
import { onWithdrawn, withdrawnCount } from '../withdrawals';
import { usePhoneIndex } from './page-index';
import type { PagesTools } from './PagesTab';

/** The space's pages as the editor takes them (`apps/mobile-editor/src/bridge.ts`). */
type IndexOpening = {
  pages: {
    pageId: string;
    revisionId: string;
    parentId: string | null;
    folderIds: string[];
    path: (string | null)[];
    draft: boolean;
    restored?: boolean;
    unpublished: boolean;
    title: string;
    properties: unknown[];
    links: { key: string; pageId: string | null }[];
    updated: string | null;
    /** Its headings, as the reader names them, for `[[Page#` (#1355); null until read. */
    headingNames: string[] | null;
  }[];
  /** The space's folders, or null when its tree couldn't be loaded. */
  folders: { id: string; parentId: string | null; name: string | null }[] | null;
};

/**
 * The editor's diagrams and index, for the editor page `post` says to.
 * `ready` once the editor has opened on the draft; `drawn` counts the
 * page drawn afresh, which is sent the index again; `tree` the space's, for
 * a query's folders. Each text the editor has (`text`) says whether the
 * index is wanted: from the first that has a query block or a reference to
 * another page, so the editor's tables don't come and go as it's typed.
 */
export function useEditorParts(
  tools: PagesTools,
  {
    post,
    spaceId,
    ready,
    drawn,
    tree,
  }: {
    post: (message: unknown) => void;
    spaceId: SpaceId | null;
    ready: boolean;
    drawn: number;
    tree: () => Tree | null;
  },
): {
  draw: (message: { id: number; source: string; look: unknown }) => void;
  text: (markdown: string) => void;
  /** The index is wanted from now on, as for Add property's key suggestions. */
  want: () => void;
  /** A link asks for the page's headings: the index is wanted, and its names read first. */
  wantHeadings: (pageId: string) => void;
  /** The space's tree was loaded again: its folders go to the editor. */
  treeChanged: () => void;
} {
  const lib = tools.library.reader;
  const [once, setOnce] = useState(false);
  const onceNow = useRef(false);
  const want = useCallback(() => {
    if (onceNow.current) return;
    onceNow.current = true;
    setOnce(true);
  }, []);
  const text = useCallback(
    (markdown: string) => {
      if (lib.mayReferOtherPages(markdown) || markdown.includes(lib.QUERY_LANGUAGE)) want();
    },
    [lib, want],
  );
  const { indexing, keptRuns, named } = usePhoneIndex(tools.index, once);
  const wantHeadings = useCallback(
    (pageId: string) => {
      want();
      if (spaceId) tools.index.readHeadingsOf(spaceId, pageId as PageId);
    },
    [want, spaceId, tools.index],
  );
  const withdrawals = useSyncExternalStore(onWithdrawn, withdrawnCount);
  const treeNow = useRef(tree);
  treeNow.current = tree;
  const [trees, setTrees] = useState(0);
  const treeChanged = useCallback(() => setTrees((count) => count + 1), []);

  useEffect(() => {
    if (!ready || !once || !spaceId) return;
    // A state the index has left since this render, as a failed build that
    // the editor's first want started again: the next render sends the
    // state it is in, so the editor isn't told of a failure that's over (#1355).
    if (tools.index.get().indexing !== indexing) return;
    if (indexing?.state !== 'ready') {
      // The editor shows its tables as still being built until it has the
      // pages, a build after a failure too, and says so when it failed.
      post({ type: 'index', index: null, ...(indexing?.state === 'failed' && { failed: true }) });
      return;
    }
    const allowed = tools.index.allowed(indexing);
    const pages = indexing.index
      .list({ spaceId })
      .filter(allowed)
      .map((entry) => ({
        pageId: entry.pageId,
        revisionId: entry.revisionId,
        parentId: entry.parentId,
        folderIds: [...entry.folderIds],
        path: [...entry.path],
        draft: entry.draft,
        ...(entry.restored === undefined ? {} : { restored: entry.restored }),
        unpublished: entry.unpublished,
        title: entry.title,
        properties: [...entry.properties],
        links: [...entry.links],
        updated: entry.updated,
        // In the same version as the rest, a change waiting here included,
        // once read: they are read after the index is built, and sent then.
        headingNames: nullable(indexing.index.headings(spaceId, entry.pageId)),
      }));
    // None when the tree couldn't be loaded: the editor opens only once it
    // was asked for, so it says the folders couldn't be loaded, rather than
    // that a query's folder is missing; a reload that works sends them.
    const folders =
      treeNow.current()?.folders.map((folder) => ({
        id: folder.id,
        parentId: folder.parentId,
        name: lib.nameOf(folder.metadata),
      })) ?? null;
    const index: IndexOpening = { pages, folders };
    post({ type: 'index', index });
    // `withdrawals` and `keptRuns`: sent again when something is taken away,
    // or the keeper kept what changed; `named`: headings' names were read; `drawn`: a page drawn afresh has none;
    // `trees`: the space's tree loaded again.
  }, [
    ready,
    once,
    spaceId,
    indexing,
    tools.index,
    lib,
    post,
    withdrawals,
    keptRuns,
    named,
    drawn,
    trees,
  ]);

  // Each answered to the editor page that asked: one drawn afresh asks again.
  const drawnNow = useRef(drawn);
  drawnNow.current = drawn;
  const draw = useCallback(
    ({ id, source, look }: { id: number; source: string; look: unknown }) => {
      const asking = drawnNow.current;
      tools.diagrams.draw(source, look).then(
        (svg) => {
          if (asking === drawnNow.current) post({ type: 'diagram', id, svg });
        },
        (error: unknown) => {
          if (asking !== drawnNow.current) return;
          // The frame's reason by its name, which the editor says in its words; else Mermaid's.
          const said =
            error instanceof DiagramFailed
              ? (error.reason ?? error.message)
              : error instanceof Error
                ? error.message
                : String(error);
          post({ type: 'diagram', id, error: said });
        },
      );
    },
    [tools.diagrams, post],
  );
  return { draw, text, want, wantHeadings, treeChanged };
}

const nullable = (names: readonly string[] | null) => (names === null ? null : [...names]);
