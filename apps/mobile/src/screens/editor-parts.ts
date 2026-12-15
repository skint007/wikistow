// What the editor page (`apps/mobile-editor`) draws with the app's help, as
// the web's editor draws it with its own: diagrams, in the session's
// diagram frame, which the reader's share (`Diagrams`); and query tables and
// references to other pages' values, from the session's search index, sent
// to the editor as the space's pages, as this person may see them now
// (`IndexOpening`). The index is wanted only while the text has a query
// block or a reference to another page.
import type { SpaceId } from '@wikistow/contracts';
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
  }[];
  folders: { id: string; parentId: string | null; name: string | null }[];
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
} {
  const lib = tools.library.reader;
  const [once, setOnce] = useState(false);
  const onceNow = useRef(false);
  const text = useCallback(
    (markdown: string) => {
      if (onceNow.current) return;
      if (!lib.mayReferOtherPages(markdown) && !markdown.includes(lib.QUERY_LANGUAGE)) return;
      onceNow.current = true;
      setOnce(true);
    },
    [lib],
  );
  const { indexing, keptRuns } = usePhoneIndex(tools.index, once);
  const withdrawals = useSyncExternalStore(onWithdrawn, withdrawnCount);
  const treeNow = useRef(tree);
  treeNow.current = tree;

  useEffect(() => {
    if (!ready || !once || !spaceId) return;
    if (indexing?.state !== 'ready') {
      // The editor shows its tables as still being built until it has the pages.
      if (indexing?.state === 'failed') post({ type: 'index', index: null });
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
      }));
    const folders = (treeNow.current()?.folders ?? []).map((folder) => ({
      id: folder.id,
      parentId: folder.parentId,
      name: lib.nameOf(folder.metadata),
    }));
    const index: IndexOpening = { pages, folders };
    post({ type: 'index', index });
    // `withdrawals` and `keptRuns`: sent again when something is taken away,
    // or the keeper kept what changed; `drawn`: a page drawn afresh has none.
  }, [ready, once, spaceId, indexing, tools.index, lib, post, withdrawals, keptRuns, drawn]);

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
  return { draw, text };
}
