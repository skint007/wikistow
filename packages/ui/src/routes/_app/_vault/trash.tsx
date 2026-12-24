import { trashOperations, type SpaceId } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { pageRoutes } from '@wikistow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { FileText, Folder } from 'lucide-react';
import type { TFunction } from 'i18next';
import { useState } from 'react';
import { Trans } from 'react-i18next';
import { Name, plainText } from '@/components/name';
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
import { contentChanged } from '../../../data/content-changed';
import { spacesQuery, trashQuery } from '../../../data/queries';
import { errorMessage } from '../../../errors';
import { useT } from '../../../i18n';
import { PLAIN, useClient } from '../../../vault/store';
import { day } from '../../../lib/format';

export const Route = createFileRoute('/_app/_vault/trash')({ component: Trash });

type Entry = trashOperations.TrashEntry;

const DAY_MS = 24 * 60 * 60 * 1000;
// What couldn't be restored or deleted, in this app's words.
function refusedMessage(error: unknown, entries: readonly Entry[], t: TFunction<'routes'>) {
  if (error instanceof ApiError && error.code === 'region-mismatch') {
    const folder = entries.find((entry) => entry.nodeId === error.detail.nodeIds?.[0]);
    if (folder)
      return folder.title === null
        ? t('trash.restoreFolderFirstUntitled')
        : t('trash.restoreFolderFirst', { title: folder.title });
    return t('trash.regionChanged');
  }
  // Empty trash alone sends a body to misread: a server from before it named
  // its items refuses it, deleting nothing (#1288).
  if (error instanceof ApiError && error.code === 'invalid-request') return t('trash.serverTooOld');
  return errorMessage(error);
}

/**
 * Trash (protocol section 10): what was deleted in the spaces this person
 * owns, grouped by space, newest first. Each item can be restored or
 * deleted for good, and a space's trash, or all of it, emptied.
 */
function Trash() {
  const { t } = useT('routes');
  const ctx = useClient();
  const queryClient = useQueryClient();
  const { data: entries, error: readError } = useQuery(trashQuery(ctx));
  const { data: spaces } = useQuery(spacesQuery(ctx));
  const { busy, error, run } = useAction((caught) => refusedMessage(caught, entries ?? [], t));
  const [done, setDone] = useState<string | null>(null);
  // What Delete for good or Empty trash asks about first.
  const [asking, setAsking] = useState<
    | { kind: 'item'; entry: Entry }
    // The items it names are those listed as it was asked, however the list
    // loads again meanwhile (#1288).
    | { kind: 'space'; spaceId: SpaceId | null; trashIds: string[] }
    | null
  >(null);
  const askEmpty = (spaceId: SpaceId | null, shown: readonly Entry[]) =>
    setAsking({ kind: 'space', spaceId, trashIds: shown.map((entry) => entry.trashId) });

  const spaceName = (spaceId: SpaceId) => {
    const metadata = spaces?.find((space) => space.id === spaceId)?.metadata;
    return metadata?.opened.kind === 'current' ? metadata.opened.metadata.name : t('trash.aSpace');
  };
  const bySpace = Map.groupBy(entries ?? [], (entry) => entry.spaceId);

  const act = async (work: () => Promise<string>, spaceIds: readonly SpaceId[]) => {
    setDone(null);
    await run(async () => setDone(await work()));
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: trashQuery(ctx).queryKey }),
      // A restored share may be one left to move to replaced keys (section 4.6).
      queryClient.invalidateQueries({ queryKey: [PLAIN, 'rotation-finishing'] }),
      contentChanged(
        queryClient,
        ctx,
        spaceIds.map((spaceId) => ({ spaceId })),
      ),
    ]);
  };
  const restore = (entry: Entry) =>
    act(async () => {
      await trashOperations.restoreTrash(ctx, entry.trashId);
      return entry.title === null
        ? t('trash.restoredUntitled')
        : t('trash.restored', { title: entry.title });
    }, [entry.spaceId]);
  const purge = (entry: Entry) =>
    act(async () => {
      await trashOperations.purgeTrash(ctx, entry.trashId);
      return entry.title === null
        ? t('trash.purgedUntitled')
        : t('trash.purged', { title: entry.title });
    }, []);
  const empty = (trashIds: readonly string[]) =>
    act(async () => {
      const removed = await trashOperations.emptyTrash(ctx, trashIds);
      return t('trash.emptied', { count: removed });
    }, []);

  return (
    <section className="h-full min-h-0 overflow-y-auto rounded-card bg-card shadow-card">
      <div className="mx-auto grid w-full max-w-[720px] gap-6 px-11 py-10 max-[899px]:px-[18px] max-[899px]:py-8">
        <header className="flex flex-wrap items-end gap-3">
          <div className="grid flex-1 gap-1">
            <h1 className="text-[32px] leading-tight font-extrabold">{t('trash.title')}</h1>
            <p className="text-sm text-muted-foreground">
              {t('trash.description', { days: pageRoutes.TRASH_DAYS })}
            </p>
          </div>
          {bySpace.size > 0 && (
            <Button variant="outline" disabled={busy} onClick={() => askEmpty(null, entries ?? [])}>
              {t('trash.empty')}
            </Button>
          )}
        </header>
        <ErrorLine error={readError ? errorMessage(readError) : null} />
        <ErrorLine error={error} />
        {done && (
          <p role="status" className="text-sm text-muted-foreground">
            {done}
          </p>
        )}
        {entries?.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('trash.isEmpty')}</p>
        )}
        {[...bySpace].map(([spaceId, inSpace]) => (
          <section key={spaceId} aria-label={plainText(spaceName(spaceId))} className="grid gap-3">
            <div className="flex items-center gap-3">
              <h2 className="flex-1 truncate text-lg font-extrabold">
                <Name>{spaceName(spaceId)}</Name>
              </h2>
              {bySpace.size > 1 && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => askEmpty(spaceId, inSpace)}
                >
                  {t('trash.emptySpace')}
                </Button>
              )}
            </div>
            <ul className="grid gap-2">
              {inSpace.map((entry) => (
                <TrashRow
                  key={entry.trashId}
                  entry={entry}
                  busy={busy}
                  onRestore={() => void restore(entry)}
                  onPurge={() => setAsking({ kind: 'item', entry })}
                />
              ))}
            </ul>
          </section>
        ))}
      </div>
      <Dialog open={asking !== null} onOpenChange={(open) => !open && setAsking(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {asking?.kind === 'item' && asking.entry.title === null ? (
                t('trash.purgeTitleUntitled')
              ) : asking?.kind === 'item' ? (
                <Trans
                  t={t}
                  i18nKey="trash.purgeTitle"
                  components={{
                    name: (
                      <>
                        <Name>{asking.entry.title ?? ''}</Name>
                      </>
                    ),
                  }}
                />
              ) : asking?.spaceId ? (
                <Trans
                  t={t}
                  i18nKey="trash.emptySpaceTitle"
                  components={{
                    name: (
                      <>
                        <Name>{spaceName(asking.spaceId)}</Name>
                      </>
                    ),
                  }}
                />
              ) : (
                t('trash.emptyAllTitle')
              )}
            </DialogTitle>
            <DialogDescription>
              {asking?.kind === 'item' ? t('trash.purgeBody') : t('trash.emptyBody')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => {
                const now = asking;
                setAsking(null);
                if (now?.kind === 'item') void purge(now.entry);
                else if (now) void empty(now.trashIds);
              }}
            >
              {t('trash.deleteForGood')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function TrashRow({
  entry,
  busy,
  onRestore,
  onPurge,
}: {
  entry: Entry;
  busy: boolean;
  onRestore: () => void;
  onPurge: () => void;
}) {
  const { t } = useT('routes');
  const Icon = entry.kind === 'folder' ? Folder : FileText;
  const deleted = Date.parse(entry.deletedAt);
  const title = entry.title ?? (entry.kind === 'folder' ? t('trash.aFolder') : t('trash.aPage'));
  const dates = {
    date: day(deleted),
    until: day(deleted + pageRoutes.TRASH_DAYS * DAY_MS),
  };
  return (
    <li className="flex flex-wrap items-center gap-3 rounded-control border p-3">
      <span className="grid size-10 shrink-0 place-items-center rounded-tile bg-muted text-lg">
        {entry.emoji ?? <Icon className="size-5" strokeWidth={1.75} />}
      </span>
      <span className="grid min-w-0 flex-1 basis-56">
        <span className="truncate font-extrabold">
          <Name>{title}</Name>
        </span>
        <span className="text-sm text-muted-foreground">
          {entry.deletedBy ? (
            <Trans
              t={t}
              i18nKey="trash.deletedBy"
              values={dates}
              components={{
                name: (
                  <>
                    <Name>{entry.deletedBy}</Name>
                  </>
                ),
              }}
            />
          ) : (
            t('trash.deletedOn', dates)
          )}
        </span>
      </span>
      <span className="ml-auto flex shrink-0 gap-2">
        <Button variant="outline" size="sm" disabled={busy} onClick={onRestore}>
          {t('trash.restore')}
        </Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onPurge}>
          {t('trash.deleteForGood')}
        </Button>
      </span>
    </li>
  );
}
