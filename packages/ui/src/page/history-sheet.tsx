import { pageOperations, type ClientContext, type RevisionId } from '@wikistow/client';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Fragment, useState } from 'react';
import { Trans } from 'react-i18next';
import { Name } from '@/components/name';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { AgentName, agentPersonName } from '../agents/agent-name';
import { contentChanged } from '../data/content-changed';
import { historyQuery, pageQuery, versionChangesQuery } from '../data/queries';
import { errorMessage } from '../errors';
import { useAvailability } from '../shell/availability';
import { readWikilinks } from './page-reader';
import { ErrorLine } from '@/components/use-action';
import { dayTime } from '../lib/format';
import { textLocale, useT } from '../i18n';

/** How many versions history lists at first, and adds each time more are asked for. */
const LISTED = 20;

type Version = Awaited<ReturnType<typeof pageOperations.loadHistory>>[number];

/** What a version changed while reading (`changeOf`). */
type Change = { ticked: number; unticked: number; properties: readonly string[] };

/** At most this many properties are named in a change; the rest are counted. */
const NAMED = 3;

/** A change as history says it: "Ticked 3, unticked 1, changed servings". */
function ChangeLabel({ change: { ticked, unticked, properties } }: { change: Change }) {
  const { t } = useT('page');
  const parts: string[] = [];
  if (ticked > 0) parts.push(t('history.change.ticked', { count: ticked }));
  if (unticked > 0) parts.push(t('history.change.unticked', { count: unticked }));
  if (properties.length > 0) {
    // Property names are the page's own words.
    const more = properties.length > NAMED;
    const named = more ? properties.slice(0, NAMED) : properties.slice(0, -1);
    const last = more
      ? t('history.change.more', { count: properties.length - NAMED })
      : (properties.at(-1) ?? '');
    const names =
      named.length > 0
        ? t('history.change.list', { items: named.join(t('history.change.comma')), last })
        : last;
    parts.push(t('history.change.changed', { names }));
  }
  if (parts.length === 0) return t('history.change.whileReading');
  const label = parts.join(t('history.change.comma'));
  return label.charAt(0).toLocaleUpperCase(textLocale()) + label.slice(1);
}

/**
 * Published versions, newest first, the newest `LISTED` until more are
 * asked for. Editors can restore one as the draft. A version made by
 * changes while reading says what changed, and a run of them by one
 * publisher folds into its newest (ADR 0008).
 */
export function HistorySheet({
  ctx,
  page,
  open,
  onOpenChange,
  canRestore,
  showing,
  beforeRestore,
  restoreLive,
  onRestored,
}: {
  ctx: ClientContext;
  page: pageOperations.PageRef;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canRestore: boolean;
  showing: RevisionId | null;
  /** Runs first; throwing stops the restore. */
  beforeRestore?: (() => Promise<void> | undefined) | undefined;
  /**
   * Restores through the page's live session first, as the person's change
   * (ADR 0015 decision 8); false when it can't, and the restore goes as
   * from outside the session.
   */
  restoreLive?: ((revisionId: RevisionId) => Promise<boolean>) | undefined;
  /** Runs once the restored version is the draft. */
  onRestored?: (() => Promise<void>) | undefined;
}) {
  const { data: versions } = useQuery({ ...historyQuery(ctx, page), enabled: open });
  // Where readers' history starts, which editors are told and readers aren't.
  const { data: info } = useQuery(pageQuery(ctx, page.pageId));
  // Restoring waits for the page's change made offline (ADR 0009, decision 8).
  const here = useAvailability().of(page.pageId);
  const readersFrom = info?.readerHistoryFrom ?? null;
  const unpublished = info?.role !== 'reader' && info?.heads.publishedHead === null;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<RevisionId | null>(null);
  const [listed, setListed] = useState(LISTED);
  // Runs shown whole, by their newest version.
  const [unfolded, setUnfolded] = useState<ReadonlySet<RevisionId>>(new Set());
  const shown = versions?.slice(0, listed) ?? [];
  // Only the versions listed are opened, each once.
  const { data: changes } = useQuery({
    ...versionChangesQuery(
      ctx,
      page,
      shown.map((version) => version.revisionId),
    ),
    enabled: open && shown.length > 0,
    placeholderData: keepPreviousData,
  });
  const changeOf = (version: Version) => changes?.get(version.revisionId) ?? null;
  const isCurrent = (version: Version) =>
    showing === version.revisionId || (showing === null && version === shown[0]);
  // Readers lost the versions below this one when the page was unpublished.
  const readersStart = (version: Version) =>
    readersFrom !== null && readersFrom > 1 && version.publishedSeq === readersFrom;

  // Runs of versions made by changes while reading, by one publisher. The
  // version readers' history starts at is in none, so its line stays in
  // place. Every other version is a run of one.
  const runs: Version[][] = [];
  for (const version of shown) {
    const run = runs.at(-1);
    const last = run?.at(-1);
    const joins =
      run !== undefined &&
      last !== undefined &&
      changeOf(last) !== null &&
      changeOf(version) !== null &&
      last.publisher.identityId === version.publisher.identityId &&
      !readersStart(last) &&
      !readersStart(version);
    if (joins) run.push(version);
    else runs.push([version]);
  }
  const toggle = (newest: RevisionId) =>
    setUnfolded((before) => {
      const after = new Set(before);
      if (!after.delete(newest)) after.add(newest);
      return after;
    });

  const { t } = useT('page');
  const view = (rev: RevisionId | undefined) => {
    onOpenChange(false);
    void navigate({
      to: '/s/$spaceId/p/$pageId',
      params: page,
      search: rev ? { rev } : {},
    });
  };

  async function restore(revisionId: RevisionId) {
    setRestoring(revisionId);
    setError(null);
    try {
      if (await restoreLive?.(revisionId)) {
        // In the session already: the draft view goes on, everyone seeing it.
        await contentChanged(queryClient, ctx, page);
        onOpenChange(false);
        void navigate({ to: '/s/$spaceId/p/$pageId', params: page, search: { view: 'draft' } });
        return;
      }
      await beforeRestore?.();
      await pageOperations.restorePublished(ctx, page, revisionId, { read: readWikilinks });
      await onRestored?.();
      await contentChanged(queryClient, ctx, page);
      onOpenChange(false);
      void navigate({ to: '/s/$spaceId/p/$pageId', params: page, search: { view: 'draft' } });
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setRestoring(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent side="right" className="grid content-start gap-4 overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('history.title')}</DialogTitle>
          <DialogDescription>
            {canRestore ? t('history.descriptionRestore') : t('history.description')}
          </DialogDescription>
        </DialogHeader>
        <ErrorLine error={error} />
        {unpublished && versions && versions.length > 0 && (
          <p className="text-sm font-bold">{t('history.unpublished')}</p>
        )}
        <ol className="grid gap-2">
          {runs.map((run) => {
            const [newest] = run;
            if (!newest) return null;
            // The version viewed is never folded away.
            const whole = run.slice(1).some(isCurrent);
            const open = whole || unfolded.has(newest.revisionId);
            const earlier = run.length - 1;
            return (open ? run : [newest]).map((version) => {
              const index = shown.indexOf(version);
              const current = isCurrent(version);
              const change = changeOf(version);
              return (
                <Fragment key={version.revisionId}>
                  <li className="grid gap-2 rounded-control bg-muted p-3">
                    <div className="flex items-baseline gap-2">
                      <span className="font-extrabold">
                        {t('history.version', { n: version.publishedSeq })}
                      </span>
                      {index === 0 && (
                        <span className="text-xs text-muted-foreground">{t('history.latest')}</span>
                      )}
                    </div>
                    {change && (
                      <p className="text-sm">
                        <ChangeLabel change={change} />
                      </p>
                    )}
                    <p className="text-sm text-subtle-foreground">
                      <Trans
                        t={t}
                        i18nKey="history.byAt"
                        values={{ when: dayTime(version.publishedAt) }}
                        components={{
                          who:
                            version.publisher.agentName !== null ? (
                              <AgentName
                                ctx={ctx}
                                agentId={version.publisher.identityId}
                                serverName={version.publisher.agentName}
                                person={agentPersonName(
                                  ctx,
                                  version.publisher.personId,
                                  version.publisher.name,
                                )}
                              />
                            ) : version.publisher.name === null ? (
                              <>{t('history.someone')}</>
                            ) : (
                              <Name>{version.publisher.name}</Name>
                            ),
                        }}
                      />
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant={current ? 'secondary' : 'outline'}
                        disabled={current}
                        onClick={() => view(index === 0 ? undefined : version.revisionId)}
                      >
                        {current ? t('history.showing') : t('history.view')}
                      </Button>
                      {canRestore && index > 0 && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={restoring !== null}
                          {...here.click('restore', () => void restore(version.revisionId))}
                        >
                          {restoring === version.revisionId
                            ? t('history.restoring')
                            : t('history.restore')}
                        </Button>
                      )}
                      {version === newest && earlier > 0 && !whole && (
                        <Button
                          size="sm"
                          variant="link"
                          className="px-0"
                          aria-expanded={open}
                          onClick={() => toggle(newest.revisionId)}
                        >
                          {t(open ? 'history.hideEarlier' : 'history.showEarlier', {
                            count: earlier,
                          })}
                        </Button>
                      )}
                    </div>
                  </li>
                  {readersStart(version) && (
                    <li className="flex items-center gap-2 text-xs font-bold text-muted-foreground">
                      <span aria-hidden="true" className="h-px flex-1 bg-border" />
                      {t('history.readersStart')}
                      <span aria-hidden="true" className="h-px flex-1 bg-border" />
                    </li>
                  )}
                </Fragment>
              );
            });
          })}
        </ol>
        {versions && versions.length > listed && (
          <Button
            variant="outline"
            className="justify-self-start"
            onClick={() => setListed((before) => before + LISTED)}
          >
            {t('history.older')}
          </Button>
        )}
        {versions?.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('history.none')}</p>
        )}
      </DialogContent>
    </Dialog>
  );
}
