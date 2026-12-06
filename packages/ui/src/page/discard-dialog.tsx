import { pageOperations, type ClientContext, type RevisionId } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { draftLive } from '@wikistow/client/live';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ErrorLine, HoldOpen, useAction, useHoldOpen } from '@/components/use-action';
import { errorMessage } from '../errors';
import { i18n, textLocale, useT } from '../i18n';
import { peopleQuery } from '../sharing/people';
import { PLAIN } from '../vault/store';
import { draftWriters, type DraftWriters } from './discard-model';
import { useRestoreAsDraft, type RestoreSteps } from './restore-draft';

/** The page as the confirmation describes it: what goes back, and whose changes go. */
type Described = {
  draftHead: RevisionId;
  publishedHead: RevisionId;
  /** The publication's number, as the Published pill gives it. */
  version: number;
  writers: DraftWriters;
};

/** The page changed after the confirmation described it. */
class ChangedMeanwhile extends Error {}

/** What a failed discard says, in this app's words for a page changed meanwhile. */
function discardMessage(error: unknown): string {
  if (
    error instanceof ChangedMeanwhile ||
    (error instanceof ApiError && error.code === 'stale-head')
  )
    return i18n.t('discard.changed', { ns: 'page' });
  return errorMessage(error);
}

/** Names joined as the text around them is written: "Sam and Rita". */
const joined = (names: readonly string[]) =>
  new Intl.ListFormat(textLocale(), { type: 'conjunction' }).format(names);

/**
 * **Discard changes** (#945): the page's published version made the draft
 * again, as History's Restore as draft makes an older one, once the person
 * confirms. It says which version comes back, whose changes go, others'
 * named, and that History can't bring them back, as it lists published
 * versions only. While others edit the page in its live session it is
 * refused, as their typing would go too (`editingToo`).
 */
export function DiscardDialog({
  ctx,
  page,
  open,
  onOpenChange,
  editingToo,
  flush,
  ...steps
}: {
  ctx: ClientContext;
  page: pageOperations.PageRef;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Who else is in the page's live session, as Publish says it; null alone. */
  editingToo: string | null;
  /** Saves what the person typed, so the draft described is all of it. */
  flush: () => Promise<void>;
} & RestoreSteps) {
  const { locked, hold } = useHoldOpen();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent locked={locked}>
        <HoldOpen value={hold}>
          <Confirm
            ctx={ctx}
            page={page}
            editingToo={editingToo}
            flush={flush}
            steps={steps}
            onClose={() => onOpenChange(false)}
          />
        </HoldOpen>
      </DialogContent>
    </Dialog>
  );
}

function Confirm({
  ctx,
  page,
  editingToo,
  flush,
  steps,
  onClose,
}: {
  ctx: ClientContext;
  page: pageOperations.PageRef;
  editingToo: string | null;
  flush: () => Promise<void>;
  steps: RestoreSteps;
  onClose: () => void;
}) {
  const { t } = useT('page');
  const { busy, error, run } = useAction(discardMessage);
  const restore = useRestoreAsDraft(ctx, page, steps);
  // Described afresh each time the dialog opens: dropped once it closes.
  const described = useQuery({
    queryKey: [PLAIN, 'discard', page.pageId],
    queryFn: async (): Promise<Described | null> => {
      await flush();
      const { heads } = await pageOperations.loadPage(ctx, page.pageId);
      const { draftHead, publishedHead } = heads;
      if (!heads.draftChanges || !draftHead || !publishedHead) return null;
      const published = await pageOperations.openRevisionOf(ctx, page, 'published', publishedHead);
      const writers = await draftWriters({
        head: draftHead,
        until: published.record.basedOn,
        me: ctx.identity.public.id,
        open: async (revisionId) => {
          const draft = await pageOperations.openRevisionOf(ctx, page, 'draft', revisionId);
          const live =
            draft.opened.kind === 'current' ? draftLive(draft.opened.payload, revisionId) : null;
          return {
            authorId: draft.record.authorId,
            basedOn: draft.record.basedOn,
            with: live?.kind === 'live' ? live.extension.with : [],
          };
        },
      });
      return { draftHead, publishedHead, version: heads.publishedCount, writers };
    },
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const shown = described.data;
  const others = shown?.writers.others ?? [];
  const { data: named, isPending: naming } = useQuery({
    ...peopleQuery(ctx, others),
    enabled: others.length > 0,
  });
  const names = others.map((id) => named?.get(id)?.name ?? t('discard.someone'));
  const ready = !!shown && (others.length === 0 || !naming);

  const discard = async (shown: Described) => {
    if (editingToo) throw new Error(t('discard.othersEditing'));
    // Nothing goes that the person wasn't told of.
    const { heads } = await pageOperations.loadPage(ctx, page.pageId);
    if (heads.draftHead !== shown.draftHead || heads.publishedHead !== shown.publishedHead)
      throw new ChangedMeanwhile();
    await restore(shown.publishedHead);
    onClose();
  };

  return (
    <div className="grid gap-4">
      <DialogHeader>
        <DialogTitle>{t('discard.title')}</DialogTitle>
        <DialogDescription>
          {shown ? t('discard.description', { n: shown.version }) : t('discard.checking')}
        </DialogDescription>
      </DialogHeader>
      {described.isError && <ErrorLine error={discardMessage(described.error)} />}
      {described.isSuccess && shown === null && (
        <p className="text-sm text-muted-foreground">{t('discard.nothing')}</p>
      )}
      {shown && others.length > 0 && (
        <p className="text-sm font-bold">
          {/* The verb agrees with one name or several, never the list's length. */}
          {t('discard.byOthers', { count: others.length === 1 ? 1 : 2, names: joined(names) })}
        </p>
      )}
      {shown && !shown.writers.complete && <p className="text-sm">{t('discard.unknownWriters')}</p>}
      {editingToo && <p className="text-sm font-bold">{t('discard.othersEditing')}</p>}
      {shown && (
        <p role="note" className="rounded-control bg-muted p-3 text-sm">
          {t('discard.noWayBack')}
        </p>
      )}
      <ErrorLine error={error} />
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          {t('discard.cancel')}
        </Button>
        <Button
          variant="destructive"
          disabled={busy || !ready || editingToo !== null}
          onClick={() => shown && void run(() => discard(shown))}
        >
          {busy ? t('discard.discarding') : t('discard.button')}
        </Button>
      </DialogFooter>
    </div>
  );
}
