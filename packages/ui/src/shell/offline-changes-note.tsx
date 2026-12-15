import {
  queueOperations,
  reviseMetadata,
  type ClientContext,
  type PageId,
  type spaceOperations,
} from '@wikistow/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { Name, NameTag } from '@/components/name';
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
import { queueChoices, queueQuery } from '../data/offline-changes';
import { queueOf, spaceOrderQuery, treeQuery } from '../data/queries';
import { FolderTile, folderLook } from './folder-look';
import { Trans } from 'react-i18next';
import { useT } from '../i18n';
import { shellText } from '../lib/shell-text';

type Entry = queueOperations.QueueEntry;

function nameOf(entry: Entry): string {
  const untitled = shellText('sidebar.untitled');
  switch (entry.kind) {
    case 'page':
      return entry.payload.title || untitled;
    case 'folder':
      return entry.metadata.name;
    case 'rename':
      return queueOperations.renamedMetadata(entry).name;
    case 'delete':
    case 'move':
    case 'order':
      return entry.name || untitled;
    case 'publish':
      return entry.title || untitled;
  }
}

/** What the note says of a change the server refused as gone or out of reach. */
const goneText = (entry: Entry): string =>
  shellText(`offlineNote.gone.${entry.kind === 'page' && entry.newPage ? 'newPage' : entry.kind}`);

/** What the note says of a change the server refused for another reason, before its reason. */
const REFUSED = {
  page: 'saved',
  folder: 'saved',
  rename: 'saved',
  delete: 'saved',
  move: 'moved',
  publish: 'published',
  order: 'ordered',
} as const satisfies Record<Entry['kind'], string>;

/**
 * The changes made offline that stopped and wait for the person (ADR 0009,
 * decision 7), in the bottom corner while the vault is open: pages someone
 * changed meanwhile, which open to the conflict prompt; folders someone
 * renamed meanwhile, with both names to choose from; pages or folders
 * gone or out of reach, with Try again, Save as a new page in my space,
 * Copy text and Discard, or for a rename or delete, which has nothing left
 * to save, only OK; and changes the server refused, with its reason, only
 * OK for a move or publish, which the person makes again once they've looked,
 * but for a publish whose draft as it stood waits still, with what was typed
 * after behind it, which Try again sends in order (#1117).
 */
export function OfflineChangesNote({ ctx }: { ctx: ClientContext }) {
  const { t } = useT('shell');
  const queryClient = useQueryClient();
  const { data: entries } = useQuery(queueQuery(ctx));
  const { data: order } = useQuery(spaceOrderQuery(ctx));
  const { error, run } = useAction();
  const [saving, setSaving] = useState<queueOperations.QueuedPage | null>(null);
  const stopped = entries?.filter((entry) => entry.failure !== null) ?? [];
  const queue = queueChoices(ctx);
  if (stopped.length === 0 || !queue) return null;
  const conflicts = stopped.filter(
    (entry): entry is queueOperations.QueuedPage =>
      entry.kind === 'page' && entry.failure?.kind === 'conflict',
  );
  const renamed = stopped.filter(
    (entry): entry is queueOperations.QueuedRename =>
      entry.kind === 'rename' && entry.failure?.kind === 'conflict',
  );
  const others = stopped.filter((entry) => entry.failure?.kind !== 'conflict');
  // Nothing is left to save of a rename or delete of what's gone: the
  // person is told, and it goes. Nor of a move or publish: sent again, it
  // would stop again, so the person moves or publishes it again, online.
  const nothingLeft = (entry: Entry) =>
    entry.kind === 'publish' ||
    entry.kind === 'move' ||
    entry.kind === 'order' ||
    ((entry.kind === 'rename' || entry.kind === 'delete') && entry.failure?.kind === 'gone');
  // What was typed after it, waiting behind it unstopped, not on its way
  // yet, as the queue holds it (`heldBehind`).
  const changeWaits = (publish: queueOperations.QueuedPublish) =>
    (entries ?? []).some(
      (other) =>
        other.kind === 'page' &&
        other.id === publish.id &&
        other.failure === null &&
        other.basedOn !== null &&
        queueOperations.heldBehind(publish, other),
    );
  const copy = (entry: queueOperations.QueuedPage) =>
    navigator.clipboard.writeText(queueOperations.changeText(entry.payload));
  const act = (work: () => Promise<unknown>) =>
    run(async () => {
      await work();
    });

  return (
    <section
      aria-label={t('offlineNote.label')}
      className="fixed right-4 bottom-4 z-50 grid max-h-[60svh] w-[min(24rem,calc(100vw-2rem))] gap-3 overflow-y-auto rounded-card bg-card p-4 text-sm shadow-card"
    >
      {conflicts.length > 0 && (
        <div className="grid gap-1">
          <p className="font-bold">{t('offlineNote.conflicts', { count: conflicts.length })}</p>
          <ul className="grid gap-2">
            {conflicts.map((entry) => (
              <li key={entry.id} className="grid gap-1">
                <Link
                  to="/s/$spaceId/p/$pageId"
                  params={{ spaceId: entry.spaceId, pageId: entry.id }}
                  search={{ view: 'draft' }}
                  className="underline underline-offset-2"
                >
                  <Name>{nameOf(entry)}</Name>
                </Link>
                {/* For a page that went, or can't be edited, since: Try again says so.
                    Not for typing from a live session, which only Merge… settles (#1200):
                    it goes into a page of its own instead, whatever became of its page. */}
                <div className="flex flex-wrap gap-2">
                  {!queueOperations.liveConflict(entry) ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void act(() => queue.retry(entry))}
                    >
                      {t('offlineNote.tryAgain')}
                    </Button>
                  ) : (
                    order?.homeId && (
                      <Button size="sm" variant="ghost" onClick={() => setSaving(entry)}>
                        {t('offlineNote.saveAsNew')}
                      </Button>
                    )
                  )}
                  <Button size="sm" variant="ghost" onClick={() => void act(() => copy(entry))}>
                    {t('offlineNote.copy')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void act(() => queue.discard(entry))}
                  >
                    {t('offlineNote.discard')}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {renamed.map((entry) => (
        <RenameConflict
          key={entry.id}
          ctx={ctx}
          entry={entry}
          onMine={(theirs) => void act(() => queue.renameOnTop(entry.id, theirs))}
          onTheirs={() => void act(() => queue.discard(entry))}
        />
      ))}
      {others.map((entry) => (
        <div key={`${entry.kind} ${entry.id}`} className="grid gap-2">
          <p>
            <span className="font-bold">
              <Name>{nameOf(entry)}</Name>
            </span>{' '}
            {entry.failure?.kind === 'gone'
              ? goneText(entry)
              : `${t(`offlineNote.refused.${REFUSED[entry.kind]}`)} ${entry.failure?.kind === 'refused' ? entry.failure.message : ''}`}
          </p>
          {nothingLeft(entry) ? (
            <div className="flex flex-wrap gap-2">
              {/* A publish whose draft as it stood waits still, and what was
                  typed after behind it, stopped for what may pass (#1117):
                  tried again, both go in order.
                  Only beside that change, waiting and not stopped: one
                  stopped goes first, the publish then, and without one, as
                  an older app may leave it, it would stop again. */}
              {entry.kind === 'publish' && changeWaits(entry) && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    void act(async () => {
                      // Changed meanwhile, as by another window: what shows goes, read afresh.
                      const tried = await queue.retryPublish(
                        entry.id as PageId,
                        entry.draft!.version,
                      );
                      if (!tried) await queryClient.invalidateQueries(queueQuery(ctx));
                    })
                  }
                >
                  {t('offlineNote.tryAgain')}
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                onClick={() => void act(() => queue.discard(entry))}
              >
                {t('offlineNote.ok')}
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => void act(() => queue.retry(entry))}
              >
                {t('offlineNote.tryAgain')}
              </Button>
              {entry.kind === 'page' && entry.failure?.kind === 'gone' && order?.homeId && (
                <Button size="sm" variant="outline" onClick={() => setSaving(entry)}>
                  {t('offlineNote.saveAsNew')}
                </Button>
              )}
              {entry.kind === 'page' && (
                <Button size="sm" variant="outline" onClick={() => void act(() => copy(entry))}>
                  {t('offlineNote.copy')}
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void act(() => queue.discard(entry))}
              >
                {t('offlineNote.discard')}
              </Button>
            </div>
          )}
        </div>
      ))}
      <ErrorLine error={error} />
      {saving && order?.homeId && (
        <SaveAsNewDialog
          ctx={ctx}
          entry={saving}
          homeId={order.homeId}
          onClose={() => setSaving(null)}
        />
      )}
    </section>
  );
}

/**
 * A folder renamed offline that someone changed meanwhile: both names, and
 * which stays. Theirs is the tree's, which leaves the waiting rename out
 * while it waits for this choice.
 */
function RenameConflict({
  ctx,
  entry,
  onMine,
  onTheirs,
}: {
  ctx: ClientContext;
  entry: queueOperations.QueuedRename;
  onMine: (theirs: spaceOperations.LoadedMetadata) => void;
  onTheirs: () => void;
}) {
  const { t } = useT('shell');
  const { data: tree } = useQuery(treeQuery(ctx, entry.spaceId));
  const theirs = tree?.folders.find((folder) => folder.id === entry.id)?.metadata ?? null;
  // As Yours sends it: the changes on top of theirs.
  const mine: spaceOperations.LoadedMetadata = {
    ...entry.base,
    opened: {
      kind: 'current',
      metadata:
        theirs?.opened.kind === 'current'
          ? reviseMetadata(theirs.opened, entry.changes)
          : queueOperations.renamedMetadata(entry),
    },
  };
  return (
    <div className="grid gap-2">
      <p>
        <Trans
          t={t}
          i18nKey="offlineNote.renamed"
          components={{ 1: <span className="font-bold" /> }}
        />
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={!theirs}
          onClick={() => theirs && onMine(theirs)}
        >
          <Trans t={t} i18nKey="offlineNote.yours" components={{ 1: <Look metadata={mine} /> }} />
        </Button>
        <Button size="sm" variant="outline" onClick={onTheirs}>
          {theirs ? (
            <Trans
              t={t}
              i18nKey="offlineNote.theirs"
              components={{ 1: <Look metadata={theirs} /> }}
            />
          ) : (
            t('offlineNote.theirsUnknown')
          )}
        </Button>
      </div>
    </div>
  );
}

/** A folder's tile and name, as the sidebar shows them, so a change of look alone shows too. */
function Look({ metadata }: { metadata: spaceOperations.LoadedMetadata }) {
  if (metadata.opened.kind !== 'current') return null;
  const { emoji, tint } = folderLook(metadata.opened.metadata);
  return (
    <span className="inline-flex items-center gap-1.5">
      <FolderTile metadata={metadata} emoji={emoji} tint={tint} className="size-5 text-xs" />
      <Name>{metadata.opened.metadata.name}</Name>
    </span>
  );
}

/**
 * Save as a new page in my space: the change's title, text and the files
 * this device has, as a new page at the top of the home space. The files it
 * doesn't have are named first, and left out.
 */
function SaveAsNewDialog({
  ctx,
  entry,
  homeId,
  onClose,
}: {
  ctx: ClientContext;
  entry: queueOperations.QueuedPage;
  homeId: queueOperations.QueuedPage['spaceId'];
  onClose: () => void;
}) {
  const { t } = useT('shell');
  const navigate = useNavigate();
  const { busy, error, run } = useAction();
  const { data: files } = useQuery({
    queryKey: ['offline-change-files', entry.id, entry.version],
    queryFn: () => queueOf(ctx)?.filesHere(ctx, entry) ?? null,
    gcTime: 0,
  });
  async function save() {
    const queue = queueChoices(ctx);
    if (!queue) return;
    await run(async () => {
      // Only the change as shown: one merged into in another tab since isn't copied away.
      const pageId = await queue.saveAsNewPage(ctx, entry.id, homeId, { version: entry.version });
      onClose();
      await navigate({
        to: '/s/$spaceId/p/$pageId',
        params: { spaceId: homeId, pageId },
        search: { view: 'draft' },
      });
    });
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent locked={busy}>
        <DialogHeader>
          <DialogTitle>{t('offlineNote.saveAsNew')}</DialogTitle>
          <DialogDescription>
            <Trans
              t={t}
              i18nKey="offlineNote.saveAsNewNote"
              components={{ 1: <NameTag text={nameOf(entry)} /> }}
            />
          </DialogDescription>
        </DialogHeader>
        {files && files.missing.length > 0 && (
          <div className="grid gap-1 text-sm">
            <p>{t('offlineNote.missing')}</p>
            <ul className="list-disc pl-5">
              {files.missing.map((ref) => (
                <li key={ref.id}>
                  <Name>{ref.name}</Name>
                </li>
              ))}
            </ul>
          </div>
        )}
        <ErrorLine error={error} />
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {t('offlineNote.cancel')}
          </Button>
          <Button disabled={busy || !files} onClick={() => void save()}>
            {t('offlineNote.saveAsNewShort')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
