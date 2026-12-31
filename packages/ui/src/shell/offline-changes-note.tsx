import {
  changeName,
  goneKey,
  lostWords,
  nothingLeft,
  publishTriedAgain,
  queueOperations,
  QueueReadFailed,
  REFUSED_KEY,
  renameYours,
  stoppedWhy,
  type ClientContext,
  type HeldChanges,
  type Lost,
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
import { lostQuery, queueChoices, queueQuery } from '../data/offline-changes';
import { queueOf, spaceOrderQuery, treeQuery } from '../data/queries';
import { MoveOutDialog } from '../page/move-dialog';
import { FolderTile, folderLook } from './folder-look';
import { Trans } from 'react-i18next';
import { useT } from '../i18n';
import { PLAIN } from '../vault/store';
import { shellText } from '../lib/shell-text';
import { errorMessage } from '../errors';

type Entry = queueOperations.QueueEntry;

const nameOf = (entry: Entry): string => changeName(entry, shellText('sidebar.untitled'));

/** What the note says of a change the server refused as gone or out of reach. */
const goneText = (entry: Entry): string => shellText(`offlineNote.gone.${goneKey(entry)}`);

/** What the note says of a change that stopped for another reason: this device's own, or the server's. */
function refusedText(entry: Entry): string {
  const why = stoppedWhy(entry);
  if (why) return shellText(`offlineNote.why.${why}`);
  const reason = entry.failure?.kind === 'refused' ? entry.failure.message : '';
  return `${shellText(`offlineNote.refused.${REFUSED_KEY[entry.kind]}`)} ${reason}`;
}

/**
 * Says that changes made offline wait on this device and this session can't
 * read them (`HeldChanges`, #1549), until the person hides it. Counted
 * again now and then, as another tab may have taken them up and sent them.
 */
function HeldChangesNote({ held }: { held: HeldChanges }) {
  const { t } = useT('shell');
  const [hidden, setHidden] = useState(false);
  const { data: count, isError } = useQuery({
    queryKey: [PLAIN, 'held-changes'],
    queryFn: () => held.count(),
    refetchInterval: 30_000,
  });
  // A queue that can't be listed may hold some.
  if (hidden || (!count && !isError)) return null;
  return (
    <section
      aria-label={t('offlineNote.label')}
      className="fixed right-4 bottom-4 z-50 grid max-h-[60svh] w-[min(24rem,calc(100vw-2rem))] gap-3 overflow-y-auto rounded-card bg-card p-4 text-sm shadow-card"
    >
      <p className="font-bold">{t('offlineNote.held')}</p>
      <p>{t('offlineNote.heldHow')}</p>
      <Button
        size="sm"
        variant="ghost"
        className="justify-self-start"
        onClick={() => setHidden(true)}
      >
        {t('offlineNote.ok')}
      </Button>
    </section>
  );
}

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
 * after behind it, which Try again sends in order (#1117). A folder made
 * offline that is inside itself has Move to… in place of Try again (#1547).
 * First, what the device went on without, as it couldn't be read for good (`LostItems`).
 */
export function OfflineChangesNote({ ctx }: { ctx: ClientContext }) {
  const { t } = useT('shell');
  const queryClient = useQueryClient();
  const { data: entries, isError: unread } = useQuery(queueQuery(ctx));
  const { data: lost = [] } = useQuery(lostQuery(ctx));
  const { data: order } = useQuery(spaceOrderQuery(ctx));
  const { error, run } = useAction();
  const [saving, setSaving] = useState<queueOperations.QueuedPage | null>(null);
  const [movingId, setMovingId] = useState<string | null>(null);
  // Not from a list kept since a read that failed: what it shows may have been
  // typed over, renamed or published again since, and its buttons act on what
  // waits now (#1600). It shows again once the queue is read.
  const stopped = unread ? [] : (entries?.filter((entry) => entry.failure !== null) ?? []);
  const queue = queueChoices(ctx);
  if (ctx.heldChanges) return <HeldChangesNote held={ctx.heldChanges} />;
  if ((stopped.length === 0 && lost.length === 0) || !queue) return null;
  const conflicts = stopped.filter(
    (entry): entry is queueOperations.QueuedPage =>
      entry.kind === 'page' && entry.failure?.kind === 'conflict',
  );
  const renamed = stopped.filter(
    (entry): entry is queueOperations.QueuedRename =>
      entry.kind === 'rename' && entry.failure?.kind === 'conflict',
  );
  const others = stopped.filter((entry) => entry.failure?.kind !== 'conflict');
  // Only while it is still inside itself, as another tab may move it out meanwhile.
  const moving = others.find(
    (entry): entry is queueOperations.QueuedFolder =>
      entry.kind === 'folder' && entry.id === movingId && stoppedWhy(entry) === 'inLoop',
  );
  // Nothing is left to save of a rename or delete of what's gone, nor of a
  // move or publish (`nothingLeft`): the person is told, and it goes.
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
      {lost.length > 0 && (
        <LostItems
          lost={lost}
          onOk={() =>
            void act(async () => {
              // Only what shows: one found since, as by another tab, is told too.
              await queue.dismissLost(lost);
              await queryClient.invalidateQueries(lostQuery(ctx));
            })
          }
        />
      )}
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
            {entry.failure?.kind === 'gone' ? goneText(entry) : refusedText(entry)}
          </p>
          {nothingLeft(entry) ? (
            <div className="flex flex-wrap gap-2">
              {/* A publish whose draft as it stood waits still, and what was
                  typed after behind it, stopped for what may pass (#1117):
                  tried again, both go in order.
                  Only beside that change, waiting and not stopped: one
                  stopped goes first, the publish then, and without one, as
                  an older app may leave it, it would stop again. */}
              {entry.kind === 'publish' && publishTriedAgain(entry, entries ?? []) && (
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
              {/* Inside itself, it would only stop again: moved out, it goes (#1547). */}
              {stoppedWhy(entry) === 'inLoop' && entry.kind === 'folder' ? (
                <Button size="sm" variant="outline" onClick={() => setMovingId(entry.id)}>
                  {t('offlineNote.move')}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void act(() => queue.retry(entry))}
                >
                  {t('offlineNote.tryAgain')}
                </Button>
              )}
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
      {moving && (
        <MoveOutDialog
          spaceId={moving.spaceId}
          folder={{ id: moving.id, name: nameOf(moving) }}
          onClose={() => setMovingId(null)}
        />
      )}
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

/** What this device went on without, as it couldn't be read for good (#1613), until the person presses OK. */
function LostItems({ lost, onOk }: { lost: readonly Lost[]; onOk: () => void }) {
  const { t } = useT('shell');
  return (
    <div className="grid gap-2">
      <p className="font-bold">{t('offlineNote.lost.title')}</p>
      <ul className="grid list-disc gap-1 pl-5">
        {lost.map((each) => {
          const { key, name, file } = lostWords(each);
          return (
            <li key={each.item}>
              <Trans
                t={t}
                i18nKey={`offlineNote.lost.${key}`}
                components={{
                  1: <NameTag text={name || t('sidebar.untitled')} />,
                  2: <NameTag text={file} />,
                }}
              />
            </li>
          );
        })}
      </ul>
      <p>{t('offlineNote.lost.how')}</p>
      <Button size="sm" variant="outline" className="justify-self-start" onClick={onOk}>
        {t('offlineNote.ok')}
      </Button>
    </div>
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
  const mine = renameYours(entry, theirs);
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

// Why a change wasn't saved as a new page. One of its files, or the change
// itself, couldn't be read for now: nothing was made, and it waits as it was (#1884).
const notSavedAsNew = (error: unknown): string =>
  error instanceof QueueReadFailed ? shellText('offlineNote.saveAsNewUnread') : errorMessage(error);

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
  const { busy, error, run } = useAction(notSavedAsNew);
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
