import {
  CellSaves,
  pageOperations,
  type CellEdit,
  type PageId,
  type SpaceId,
} from '@wikistow/client';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState, useSyncExternalStore } from 'react';
import { contentChanged } from '../data/content-changed';
import { readWikilinks } from '../page/page-reader';
import { useClient } from '../vault/store';
import { sharingT } from '../sharing/text';
import { cellProblem } from './folder-model';

export type { CellEdit } from '@wikistow/client';

/**
 * Saves a cell's value as its page's draft: `setDraftProperty`, reading
 * links as the editor does, unless a test stands in for the server.
 */
export type SaveProperty = (
  input: Omit<Parameters<typeof pageOperations.setDraftProperty>[1], 'read'>,
) => Promise<pageOperations.PropertySet>;

/**
 * Edits to a folder table's cells, each saved as that page's draft
 * (`CellSaves`, in the client library, which the phone's table shares):
 * a page's edits in turn, each on the one before; a conflict or a refusal
 * stays on its cell until dismissed or edited again. Each save that lands
 * goes into the index and the page's queries (`contentChanged`); after a
 * failure, they read the draft as it is now.
 */
export function useCellEdits(spaceId: SpaceId, save?: SaveProperty) {
  const ctx = useClient();
  const queryClient = useQueryClient();
  // The latest of each, for saves made by the one store this view keeps.
  const now = useRef({ ctx, queryClient, save, spaceId });
  now.current = { ctx, queryClient, save, spaceId };
  const [saves] = useState(
    () =>
      new CellSaves({
        save: ({ pageId, ...input }) => {
          const { ctx, save, spaceId } = now.current;
          const page = { spaceId, pageId };
          return save
            ? save({ page, ...input })
            : pageOperations.setDraftProperty(ctx, { page, ...input, read: readWikilinks });
        },
        saved: ({ pageId, basedOn, written: { revisionId, payload, region } }) => {
          const { ctx, queryClient, spaceId } = now.current;
          void contentChanged(queryClient, ctx, {
            saved: { spaceId, pageId, basedOn, revisionId, payload, region },
          });
        },
        failed: () => {
          const { ctx, queryClient, spaceId } = now.current;
          void contentChanged(queryClient, ctx, { spaceId });
        },
        problemOf: cellProblem,
        earlierFailed: () => sharingT()('folder.earlierFailed'),
      }),
  );
  const state = useSyncExternalStore(saves.subscribe, () => saves.state);
  return {
    own: state.own,
    saving: state.saving,
    problem: (pageId: PageId, column: string) => saves.problem(pageId, column),
    dismiss: (pageId: PageId, column: string) => saves.dismiss(pageId, column),
    edit: (cell: CellEdit) => saves.edit(cell),
  };
}

export type CellEdits = ReturnType<typeof useCellEdits>;
