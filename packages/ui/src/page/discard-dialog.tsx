import { pageOperations, type ClientContext, type RevisionId } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { draftLive } from '@wikistow/client/live';
import { useQuery } from '@tanstack/react-query';
import { useRef } from 'react';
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
import { queueOf } from '../data/queries';
import { availability, waitingOf } from '../shell/availability';
import { draftWriters, readsAsPublished, type DraftWriters } from './discard-model';
import { useRestoreAsDraft, type RestoreSteps } from './restore-draft';

/** The page as the confirmation describes it: what goes back, and whose changes go. */
type Described = {
  draftHead: RevisionId;
  publishedHead: RevisionId;
  /** The publication's number, as the Published pill gives it. */
  version: number;
  writers: DraftWriters;
  /** The draft is of a newer format: this app must not write over it (protocol section 3.2). */
  newerFormat: boolean;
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
  othersNow,
  waits,
  flush,
  ...steps
}: {
  ctx: ClientContext;
  page: pageOperations.PageRef;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Who else is in the page's live session, as Publish says it; null alone. */
  editingToo: string | null;
  /** Whether anyone else is in the page's live session at this moment, as its participant says. */
  othersNow: () => boolean;
  /** Why it can't go now (offline, or a change waiting on this device), as History's restore says; null if it can. */
  waits: string | null;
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
            othersNow={othersNow}
            waits={waits}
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
  othersNow,
  waits,
  flush,
  steps,
  onClose,
}: {
  ctx: ClientContext;
  page: pageOperations.PageRef;
  editingToo: string | null;
  othersNow: () => boolean;
  waits: string | null;
  flush: () => Promise<void>;
  steps: RestoreSteps;
  onClose: () => void;
}) {
  const { t } = useT('page');
  const { busy, error, run } = useAction(discardMessage);
  const restore = useRestoreAsDraft(ctx, page, steps);
  // As it is now, for the check made as the restore is written.
  const waitsNow = useRef(waits);
  waitsNow.current = waits;
  // Described afresh each time the dialog opens: dropped once it closes.
  const described = useQuery({
    queryKey: [PLAIN, 'discard', page.pageId],
    queryFn: async (): Promise<Described | null> => {
      await flush();
      const { heads } = await pageOperations.loadPage(ctx, page.pageId);
      const { draftHead, publishedHead } = heads;
      if (!heads.draftChanges || !draftHead || !publishedHead) return null;
      const version = heads.publishedCount;
      // A draft this app can't read is never written over: an update discards it.
      const head = await pageOperations.openRevisionOf(ctx, page, 'draft', draftHead);
      if (head.opened.kind !== 'current') {
        const writers = { others: [], complete: true };
        return { draftHead, publishedHead, version, writers, newerFormat: true };
      }
      const published = await pageOperations.openRevisionOf(ctx, page, 'published', publishedHead);
      const readers = published.opened.kind === 'current' ? published.opened.payload : null;
      const writers = await draftWriters({
        head: draftHead,
        until: published.record.basedOn,
        me: ctx.identity.public.id,
        open: async (revisionId) => {
          const draft = await pageOperations.openRevisionOf(ctx, page, 'draft', revisionId);
          const live =
            draft.opened.kind === 'current' ? draftLive(draft.opened.payload, revisionId) : null;
          const payload = draft.opened.kind === 'current' ? draft.opened.payload : null;
          return {
            authorId: draft.record.authorId,
            basedOn: draft.record.basedOn,
            with: live?.kind === 'live' ? live.extension.with : [],
            asPublished: !!payload && !!readers && readsAsPublished(payload, readers),
          };
        },
      });
      return { draftHead, publishedHead, version, writers, newerFormat: false };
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
  const ready = !!shown && !shown.newerFormat && (others.length === 0 || !naming);

  // Checked again as the restore is written: someone may join, and the
  // connection or this device's queue may change, while it is on its way.
  // Who is in the session, and what waits here, are read as they are now.
  const allowed = async (basedOn: RevisionId, draftHead: RevisionId) => {
    if (waitsNow.current) throw new Error(waitsNow.current);
    if (othersNow()) throw new Error(t('discard.othersEditing'));
    if (basedOn !== draftHead) throw new ChangedMeanwhile();
    const entries = (await queueOf(ctx)?.waiting(page.pageId)) ?? [];
    const now = availability('restore', { offline: false, waiting: waitingOf(entries) });
    if (!now.allowed) throw new Error(now.hint);
  };
  const discard = async ({ draftHead, publishedHead }: Described) => {
    await allowed(draftHead, draftHead);
    // Nothing goes that the person wasn't told of: the publication restored
    // is still the one readers see, and it goes on top of the draft described.
    const { heads } = await pageOperations.loadPage(ctx, page.pageId);
    if (heads.draftHead !== draftHead || heads.publishedHead !== publishedHead)
      throw new ChangedMeanwhile();
    const went = await restore(publishedHead, {
      basedOn: draftHead,
      guard: (basedOn) => allowed(basedOn, draftHead),
    });
    // Through the session the draft view goes on, but what it chose itself,
    // such as a banner, still shows: opened again, it shows the draft as it is.
    if (went === 'live') await steps.onRestored?.();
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
        <p className="text-sm font-bold">{t('discard.byOthers', { names: joined(names) })}</p>
      )}
      {shown?.newerFormat && <p className="text-sm font-bold">{t('discard.newerFormat')}</p>}
      {shown && !shown.writers.complete && <p className="text-sm">{t('discard.unknownWriters')}</p>}
      {editingToo && <p className="text-sm font-bold">{t('discard.othersEditing')}</p>}
      {waits && <p className="text-sm font-bold">{waits}</p>}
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
          disabled={busy || !ready || editingToo !== null || waits !== null}
          onClick={() => shown && void run(() => discard(shown))}
        >
          {busy ? t('discard.discarding') : t('discard.button')}
        </Button>
      </DialogFooter>
    </div>
  );
}
