import type { pageOperations } from '@wikistow/client';
import { useQueryClient } from '@tanstack/react-query';
import { Trans } from 'react-i18next';
import { Name } from '@/components/name';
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
import { detachPage } from '../commands/page-commands';
import { requirementsHere } from '../commands/ui-commands';
import { contentChanged } from '../data/content-changed';
import { ErrorLine, HoldOpen, useAction, useHoldOpen } from '@/components/use-action';
import { useT } from '../i18n';
import { useClient } from '../vault/store';
import { detachMessage } from './messages';

/**
 * Detach a page published from another page (protocol section 13), for
 * someone who can publish it: it becomes a page of its own, with a draft
 * made from its latest publication, and its source can't send it versions
 * any more.
 */
export function DetachDialog({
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
  onDone: () => Promise<void> | void;
}) {
  const ctx = useClient();
  const queryClient = useQueryClient();
  const { locked, hold } = useHoldOpen();
  const { busy, error, run } = useAction(detachMessage);
  const { t } = useT('page');
  const detach = () =>
    run(async () => {
      try {
        await runCommand(detachPage, page, {
          satisfies: requirementsHere({ editor: true }),
          ctx,
        });
      } finally {
        // Shown as it is now, whether or not it went through.
        await contentChanged(queryClient, ctx, page);
      }
      onOpenChange(false);
      await onDone();
    });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent locked={locked}>
        <HoldOpen value={hold}>
          <div className="grid gap-4">
            <DialogHeader>
              <DialogTitle>
                <Trans t={t} i18nKey="detach.title" components={{ name: <Name>{title}</Name> }} />
              </DialogTitle>
              <DialogDescription>{t('detach.description')}</DialogDescription>
            </DialogHeader>
            <p className="text-sm text-muted-foreground">{t('detach.note')}</p>
            <ErrorLine error={error} />
            <DialogFooter>
              <Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
                {t('detach.cancel')}
              </Button>
              <Button disabled={busy} onClick={() => void detach()}>
                {t('detach.button')}
              </Button>
            </DialogFooter>
          </div>
        </HoldOpen>
      </DialogContent>
    </Dialog>
  );
}
