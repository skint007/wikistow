import { endingOperations, type ShareId, type SpaceId } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useState, type ReactNode } from 'react';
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
import { runCommand } from '../commands/command';
import { endShare } from '../commands/sharing-commands';
import { groupsQuery, refreshAccess, treeQuery } from '../data/queries';
import { useT } from '../i18n';
import { pageTitle } from '../shell/sidebar';
import { PLAIN, useClient } from '../vault/store';
import { groupName } from './groups';
import { sharingMessage } from './messages';
import { nameOf, shareName } from './names';
import { useOwnerRequirements } from './owner-standing';
import { describePerson, peopleQuery } from './people';
import { Named, listedIn, Nodes, sharingT } from './text';
import { ErrorLine, HoldOpen, useAction, useHoldOpen } from '@/components/use-action';
import { UnreadableCommentFix } from '../comments/unreadable';

// An ending's own words for the refusals that mean something else here.
// `unreadable` says which page or folder this app can't open, which stops it.
function endingMessage(error: unknown, unreadable: (nodeId: string) => string | null = () => null) {
  const t = sharingT();
  return error instanceof endingOperations.UnreadableInShare
    ? (unreadable(error.nodeId) ?? t('stop.errors.unreadable'))
    : error instanceof ApiError && error.code === 'payload-too-large'
      ? t('stop.errors.tooBig')
      : error instanceof ApiError && error.code === 'forbidden'
        ? t('stop.errors.forbidden')
        : error instanceof ApiError && error.code === 'stale-head'
          ? t('stop.errors.staleHead')
          : sharingMessage(error);
}

/**
 * Stop sharing a folder or the space (protocol section 6.9): who loses
 * access, what they keep and what ends, in a sentence or two, then
 * **Stop sharing**. Nothing is sealed before the owner confirms.
 * `onEnded` hears what to say once it is done.
 */
export function StopSharing({
  spaceId,
  shareId,
  rootId,
  heading = true,
  onCancel,
  onEnded,
}: {
  spaceId: SpaceId;
  shareId: ShareId;
  rootId: string | null;
  /** Off where the dialog's own title asks it already. */
  heading?: boolean;
  onCancel: () => void;
  onEnded: (message: ReactNode) => void;
}) {
  const { t } = useT('sharing');
  const ctx = useClient();
  const satisfies = useOwnerRequirements(spaceId);
  const queryClient = useQueryClient();
  const { data: tree } = useQuery(treeQuery(ctx, spaceId));
  const describe = useCallback(
    (caught: unknown) =>
      endingMessage(caught, (nodeId) => {
        const page = tree?.pages.find((p) => p.id === nodeId);
        if (page)
          return t('stop.errors.unreadablePage', { title: plainText(pageTitle(page.title)) });
        const folder = tree?.folders.find((f) => f.id === nodeId);
        return folder
          ? t('stop.errors.unreadableFolder', {
              name: plainText(nameOf(folder.metadata) ?? t('stop.unnamedFolder')),
            })
          : null;
      }),
    [tree, t],
  );
  const { busy, error, failure, setError, run } = useAction(describe);
  const [records, setRecords] = useState<number | null>(null);
  const groups = useQuery(groupsQuery(ctx, spaceId));
  // Worked out afresh each time: it is what the owner confirms.
  const preview = useQuery({
    queryKey: [PLAIN, 'ending-preview', spaceId, shareId],
    queryFn: () => endingOperations.previewEnding(ctx, { spaceId, shareId }),
    staleTime: 0,
    gcTime: 0,
  });
  const { data: people } = useQuery(peopleQuery(ctx, preview.data?.people ?? []));
  const person = (id: string) => people?.get(id) ?? describePerson(ctx, id, null);
  const name = shareName(tree, rootId);
  const space = rootId === null;
  const title = (pageId: string) =>
    pageTitle(tree?.pages.find((p) => p.id === pageId)?.title ?? null);

  const losing = preview.data
    ? [
        ...preview.data.people.map((id) => <Name key={id}>{person(id).name}</Name>),
        ...preview.data.groups.map((groupId, i) => {
          const group = groups.data?.groups.find((g) => g.groupId === groupId);
          return (
            <Trans
              key={groupId}
              t={t}
              i18nKey={
                i === 0 && preview.data?.people.length === 0 ? 'stop.groupFirst' : 'stop.group'
              }
              components={{
                name: <Named text={group ? groupName(group) : t('stop.unnamedGroup')} />,
              }}
            />
          );
        }),
      ]
    : [];
  const agents = preview.data?.agents.length ?? 0;
  const ending = preview.data?.links.filter((l) => l.ends) ?? [];
  const staying = preview.data?.links.some((l) => !l.ends) ?? false;

  const stop = (shown: endingOperations.EndingPreview) =>
    run(async () => {
      let fromTrash = false;
      setRecords(0);
      try {
        await runCommand(
          endShare,
          { preview: shown },
          {
            satisfies,
            ctx,
            onProgress: ({ records: done }) => setRecords(done),
            onEnded: (ended) => (fromTrash = ended.fromTrash),
          },
        );
      } catch (caught) {
        // Access changed meanwhile, or the share was ended: look at it
        // again, which says if it isn't shared any more, or reports a share
        // this app ended that the server still lists.
        if (
          caught instanceof ApiError &&
          (caught.code === 'permission-version' || caught.code === 'stale-head')
        ) {
          await preview.refetch();
        }
        throw caught;
      } finally {
        setRecords(null);
      }
      // Said before the access lists refresh, which take this step away.
      onEnded(
        <>
          {space ? (
            t('stop.doneSpace')
          ) : (
            <Trans t={t} i18nKey="stop.doneFolder" components={{ name: <Named text={name} /> }} />
          )}
          {fromTrash && ` ${space ? t('stop.trashSpace') : t('stop.trashFolder')}`}
        </>,
      );
      await refreshAccess(queryClient, ctx);
    });

  return (
    <div className="grid gap-4">
      {heading && (
        <h3 className="font-extrabold">
          {space ? (
            t('stop.titleSpace')
          ) : (
            <Trans t={t} i18nKey="stop.titleFolder" components={{ name: <Named text={name} /> }} />
          )}
        </h3>
      )}
      {preview.error && <ErrorLine error={endingMessage(preview.error)} />}
      {!preview.data && !preview.error && (
        <p className="text-sm text-muted-foreground">{t('stop.looking')}</p>
      )}
      {preview.data && (
        <section aria-label={t('stop.whatItDoes')} className="grid gap-2 text-sm">
          <p>
            {losing.length > 0 ? (
              <Trans
                t={t}
                {...(agents === 0
                  ? { i18nKey: losing.length === 1 ? 'stop.loseOne' : 'stop.loseMany' }
                  : agents === 1
                    ? {
                        i18nKey:
                          losing.length === 1 ? 'stop.loseWithAgentOne' : 'stop.loseWithAgentMany',
                      }
                    : losing.length === 1
                      ? { i18nKey: 'stop.loseOneWithAgents', count: agents }
                      : { i18nKey: 'stop.loseManyWithAgents', count: agents })}
                components={{ who: <Nodes nodes={listedIn(losing)} /> }}
              />
            ) : agents > 0 ? (
              t('stop.agentsLose', { count: agents })
            ) : (
              t('stop.nobodyLoses')
            )}{' '}
            {(losing.length > 0 || agents > 0) && (staying ? t('stop.keepLinks') : t('stop.keep'))}
          </p>
          {ending.length > 0 && (
            <p>
              <Trans
                t={t}
                // The list is the subject, so its verb agrees with one or several,
                // whatever plural form the count would take.
                i18nKey={ending.length === 1 ? 'stop.linksEndOne' : 'stop.linksEndMany'}
                components={{
                  pages: (
                    <Nodes
                      nodes={listedIn(
                        ending.map((l) => <Name key={l.pageId}>{title(l.pageId)}</Name>),
                      )}
                    />
                  ),
                }}
              />
            </p>
          )}
        </section>
      )}
      {records !== null && (
        <p role="status" className="text-sm font-bold">
          {t('stop.stopping', { count: records })}
        </p>
      )}
      <ErrorLine error={error} />
      <UnreadableCommentFix failure={failure} spaceId={spaceId} />
      <DialogFooter>
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => {
            setError(null);
            onCancel();
          }}
        >
          {t('common.cancel')}
        </Button>
        <Button
          variant="destructive"
          disabled={busy || !preview.data || preview.isFetching}
          onClick={() => preview.data && void stop(preview.data)}
        >
          {t('stop.stop')}
        </Button>
      </DialogFooter>
    </div>
  );
}

/** Stop sharing on its own, as Members and owners opens it from a shared folder's menu. */
export function StopSharingDialog({
  spaceId,
  share,
  onClose,
}: {
  spaceId: SpaceId;
  share: { shareId: ShareId; rootId: string | null } | null;
  onClose: () => void;
}) {
  const { t } = useT('sharing');
  const ctx = useClient();
  const { data: tree } = useQuery(treeQuery(ctx, spaceId));
  const { locked, hold } = useHoldOpen();
  const [done, setDone] = useState<ReactNode>(null);
  const close = () => {
    setDone(null);
    onClose();
  };
  return (
    <Dialog open={share !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent dialogClassName="sm:max-w-lg" locked={locked}>
        <HoldOpen value={hold}>
          <DialogHeader>
            <DialogTitle>
              {share?.rootId === null ? (
                t('stop.titleSpace')
              ) : (
                <Trans
                  t={t}
                  i18nKey="stop.titleFolder"
                  components={{ name: <Named text={shareName(tree, share?.rootId ?? null)} /> }}
                />
              )}
            </DialogTitle>
            <DialogDescription className="sr-only">{t('stop.about')}</DialogDescription>
          </DialogHeader>
          {done ? (
            <>
              <p role="status" className="text-sm font-bold">
                {done}
              </p>
              <DialogFooter>
                <Button onClick={close}>{t('common.close')}</Button>
              </DialogFooter>
            </>
          ) : (
            share && (
              <StopSharing
                spaceId={spaceId}
                shareId={share.shareId}
                rootId={share.rootId}
                heading={false}
                onCancel={close}
                onEnded={setDone}
              />
            )
          )}
        </HoldOpen>
      </DialogContent>
    </Dialog>
  );
}
