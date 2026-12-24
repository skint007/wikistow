import type { pageOperations, RevisionId } from '@wikistow/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId } from 'react';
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
import { runCommand } from '../commands/command';
import { unpublishPage } from '../commands/page-commands';
import { requirementsHere } from '../commands/ui-commands';
import { contentChanged } from '../data/content-changed';
import { publishedCopiesQuery, type ListedCopy } from '../data/queries';
import { useT } from '../i18n';
import { PLAIN, useClient } from '../vault/store';
import { ErrorLine, HoldOpen, useAction, useHoldOpen } from '@/components/use-action';
import { availability, waitingOf } from '../shell/availability';
import { PublishFirst, unpublishMessage } from './messages';
import { Place, usePlaces } from './published-copies';
import { Named } from './named';

/**
 * Unpublish a page (protocol section 11), for someone who can publish it:
 * readers lose it and its history, but not what they already have. Its
 * copies in other spaces are other pages, which stay as they are (section
 * 13), and the dialog lists them. It waits for a Publish of the page still
 * to be sent from this device.
 */
export function UnpublishDialog({
  page,
  title,
  publishedHead,
  permissionVersion,
  copy,
  open,
  onOpenChange,
  onDone,
}: {
  page: pageOperations.PageRef;
  title: string;
  /** The publication the person sees: unpublishing anything newer is refused. */
  publishedHead: RevisionId;
  /** The page's permission version the person sees: a change of access since refuses it too. */
  permissionVersion: number;
  /** A copy of another page, which has no draft here (section 13). */
  copy: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => Promise<void> | void;
}) {
  const ctx = useClient();
  const queryClient = useQueryClient();
  const { locked, hold } = useHoldOpen();
  // Who can unpublish a page can learn where it is published.
  const { data, isError, isFetching } = useQuery({
    ...publishedCopiesQuery(ctx, page),
    enabled: open,
  });
  const copies = isError ? null : data;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent locked={locked}>
        <HoldOpen value={hold}>
          <Confirm
            title={title}
            copy={copy}
            copies={copies}
            checking={isFetching}
            onCancel={() => onOpenChange(false)}
            unpublish={async () => {
              // One pressed since the dialog opened, in another tab too, would
              // publish it again after (#1313). Read strictly: one that can't
              // be read for now stops this, never counting as none.
              const entries = (await ctx.keptContent?.queue.waitingNow(page.pageId)) ?? [];
              const now = availability('unpublish', {
                offline: false,
                waiting: waitingOf(entries),
              });
              if (!now.allowed) throw new PublishFirst(now.hint);
              try {
                await runCommand(
                  unpublishPage,
                  { ...page, publishedHead, permissionVersion },
                  { satisfies: requirementsHere({ editor: true }), ctx },
                );
              } catch (caught) {
                // Shown as it is now, should the person look again.
                await queryClient.invalidateQueries({ queryKey: [PLAIN, 'page'] });
                throw caught;
              }
              await contentChanged(queryClient, ctx, page);
              onOpenChange(false);
              await onDone();
            }}
          />
        </HoldOpen>
      </DialogContent>
    </Dialog>
  );
}

const NONE: ListedCopy[] = [];

function Confirm({
  title,
  copy,
  copies,
  checking,
  onCancel,
  unpublish,
}: {
  title: string;
  copy: boolean;
  /** Where the page is published in other spaces: undefined while loading, null if that failed. */
  copies: ListedCopy[] | null | undefined;
  /** Whether it is being checked, even with a list already shown. */
  checking: boolean;
  onCancel: () => void;
  unpublish: () => Promise<void>;
}) {
  const { busy, error, run } = useAction(unpublishMessage);
  const { t } = useT('page');
  const id = useId();
  const places = usePlaces(copies ?? NONE, true);
  return (
    <div className="grid gap-4">
      <DialogHeader>
        <DialogTitle>
          <Trans t={t} i18nKey="unpublish.title" components={{ name: <Named text={title} /> }} />
        </DialogTitle>
        <DialogDescription>{t('unpublish.description')}</DialogDescription>
      </DialogHeader>
      <p role="note" className="rounded-control bg-muted p-3 text-sm">
        <Trans t={t} i18nKey="unpublish.noRecall" components={{ strong: <strong /> }} />
      </p>
      {checking || places === null ? (
        <p className="text-sm text-muted-foreground">{t('unpublish.checking')}</p>
      ) : (
        copies === null && (
          <p className="text-sm text-muted-foreground">{t('unpublish.checkFailed')}</p>
        )
      )}
      {copies && places && copies.length > 0 && (
        <section aria-labelledby={`${id}-copies`} className="grid gap-2">
          <h3 id={`${id}-copies`} className="text-sm font-bold text-subtle-foreground">
            {t('unpublish.publishedIn', { count: copies.length })}
          </h3>
          <ul className="grid list-disc gap-1 pl-5 text-sm">
            {copies.map((published) => (
              <li key={published.spaceId}>
                {published.copy.state === 'blocked' ? (
                  <Trans
                    t={t}
                    i18nKey="unpublish.blocked"
                    components={{
                      place: <Place steps={places.get(published.spaceId)?.steps ?? []} />,
                    }}
                  />
                ) : (
                  <Place steps={places.get(published.spaceId)?.steps ?? []} />
                )}
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">{t('unpublish.copiesNote')}</p>
        </section>
      )}
      <p className="text-sm text-muted-foreground">
        {copy ? t('unpublish.keep.copy') : t('unpublish.keep.page')}
      </p>
      <ErrorLine error={error} />
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={onCancel}>
          {t('unpublish.cancel')}
        </Button>
        <Button variant="destructive" disabled={busy} onClick={() => void run(unpublish)}>
          {t('unpublish.button')}
        </Button>
      </DialogFooter>
    </div>
  );
}
