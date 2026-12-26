import {
  DropsForGood,
  foldersUnder,
  queueOperations,
  type FolderId,
  type PageId,
  type pageOperations,
  type SpaceId,
} from '@wikistow/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Trans } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ErrorLine, useAction } from '@/components/use-action';
import { contentChanged } from '../data/content-changed';
import { pageWriter, queueQuery } from '../data/offline-changes';
import { trashQuery, treeQuery } from '../data/queries';
import { useOffline } from '../data/connection';
import { i18n, useT } from '../i18n';
import { useClient } from '../vault/store';
import { noteTrashed } from './trash-notice';
import { Named } from './named';

/** Delete page, from the page's menu or its row in the sidebar. */
export function DeletePageDialog({
  page,
  title,
  open,
  onOpenChange,
  onDone,
}: {
  page: pageOperations.PageRef;
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const ctx = useClient();
  const offline = useOffline();
  const { data: entries } = useQuery(queueQuery(ctx));
  const offerDrop = queueOperations.dropOffered(entries ?? [], page.pageId);
  const { dropped: made, found } = useDroppedOnDelete(page.pageId);
  // Ticked since the dialog opened, for this page, and only while it is
  // offered: never a tick made before for other changes (#1600).
  const [ticked, setTicked] = useState(false);
  const opened = open ? page.pageId : null;
  const [openedOn, setOpenedOn] = useState(opened);
  if (openedOn !== opened) {
    setOpenedOn(opened);
    setTicked(false);
  }
  const dropChanges = offerDrop && ticked && openedOn === opened;
  const { t } = useT('page');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <Trans t={t} i18nKey="delete.title" components={{ name: <Named text={title} /> }} />
          </DialogTitle>
          <DialogDescription>{deleteNote({ made, offline })}</DialogDescription>
        </DialogHeader>
        {offerDrop && (
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={dropChanges}
              onChange={(event) => setTicked(event.target.checked)}
            />
            <span>{t('delete.dropChanges')}</span>
          </label>
        )}
        <DeleteButton
          spaceId={page.spaceId}
          nodeId={page.pageId}
          node="page"
          name={title}
          dropChanges={dropChanges}
          dropped={made}
          onDropped={found}
          onDone={onDone}
        />
      </DialogContent>
    </Dialog>
  );
}

/**
 * Whether deleting `id` drops it for good, made offline and never sent
 * (`droppedOnDelete`): by the app's list, or as `DeleteButton` found when it
 * was pressed (`found`), which holds until the list is read again.
 */
export function useDroppedOnDelete(id: FolderId | PageId | null): {
  dropped: boolean;
  found: () => void;
} {
  const { data: entries, dataUpdatedAt } = useQuery(queueQuery(useClient()));
  const [atPress, setAtPress] = useState<{ id: string; listedAt: number } | null>(null);
  const listed = (entries ?? []).some(
    (entry) => entry.id === id && queueOperations.droppedOnDelete(entry),
  );
  return {
    dropped: id !== null && (listed || (atPress?.id === id && atPress.listedAt === dataUpdatedAt)),
    found: () => id !== null && setAtPress({ id, listedAt: dataUpdatedAt }),
  };
}

/**
 * Whether something the server has was moved offline into folder `id`, or
 * under it: deleting the folder made offline puts that in the trash (#331).
 * Something made offline and never sent, moved in too, goes for good with
 * the folder: the queue moves it in its own entry, so no move waits (#1635).
 */
export function useMovedInto(spaceId: SpaceId, id: FolderId | null): boolean {
  const ctx = useClient();
  const { data: entries } = useQuery(queueQuery(ctx));
  const { data: tree } = useQuery(treeQuery(ctx, spaceId));
  if (id === null || !tree) return false;
  const under = foldersUnder(tree.folders, id);
  const moved = new Set(
    (entries ?? []).flatMap((entry) => (entry.kind === 'move' ? [entry.id] : [])),
  );
  return [...tree.folders, ...tree.pages].some(
    (node) => moved.has(node.id) && node.parentId !== null && under.has(node.parentId),
  );
}

/**
 * What deleting a page or folder does: into the trash, once back online if
 * offline, or for one made offline and not sent, gone for good with what
 * is in it (ADR 0009, decision 7), apart from what the server has, `moved`
 * into it.
 */
export const deleteNote = ({
  made,
  offline,
  moved = false,
}: {
  made: boolean;
  offline: boolean;
  moved?: boolean;
}) =>
  i18n.t(
    made
      ? moved
        ? 'delete.note.madeMoved'
        : 'delete.note.made'
      : offline
        ? 'delete.note.trashOffline'
        : 'delete.note.trash',
    { ns: 'page' },
  );

/**
 * Moves a page or folder to the trash, then refreshes the tree and says so,
 * with Undo (`UndoNotice`). Offline, or after changes waiting for it, it
 * waits on this device, and the queue refreshes the tree.
 *
 * An item it would drop for good where the dialog didn't say so, as when
 * the app's list is from before a read that failed, stays until the person,
 * told so, presses again (#1600).
 */
export function DeleteButton({
  spaceId,
  nodeId,
  node,
  name,
  dropChanges = false,
  dropped,
  onDropped,
  onDone,
}: {
  spaceId: SpaceId;
  nodeId: FolderId | PageId | null;
  node: 'page' | 'folder';
  name: string;
  /** Drop the page's draft waiting on this device first. */
  dropChanges?: boolean;
  /** Whether the dialog says it goes for good (`useDroppedOnDelete`). */
  dropped: boolean;
  /** It does, though the dialog didn't say so. */
  onDropped: () => void;
  onDone: () => void;
}) {
  const ctx = useClient();
  const queryClient = useQueryClient();
  const { busy, error, run } = useAction();
  const { t } = useT('page');
  async function remove() {
    if (!nodeId) return;
    await run(async () => {
      const deleted = await pageWriter(ctx)
        .deleteNode({ spaceId, nodeId, node, name, dropChanges, mayDrop: dropped })
        .catch((error: unknown) => {
          if (!(error instanceof DropsForGood)) throw error;
          onDropped();
          throw new Error(t('delete.madeHere'));
        });
      if (deleted === 'trashed') {
        await Promise.all([
          contentChanged(queryClient, ctx, { spaceId }),
          queryClient.invalidateQueries({ queryKey: trashQuery(ctx).queryKey }),
        ]);
        noteTrashed({ ctx, queryClient, spaceId, nodeId, name });
      }
      onDone();
    });
  }
  return (
    <>
      <ErrorLine error={error} />
      <DialogFooter>
        <Button variant="destructive" disabled={busy} onClick={() => void remove()}>
          {t(dropped ? 'delete.buttonForGood' : 'delete.button')}
        </Button>
      </DialogFooter>
    </>
  );
}
