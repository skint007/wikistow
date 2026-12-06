import {
  pageOperations,
  type ClientContext,
  type PagePayload,
  type RevisionId,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { LIVE_NAMESPACE, LiveExtension, liveRoutes } from '@wikistow/contracts';
import { useQuery } from '@tanstack/react-query';
import { Fragment, useRef, type ReactNode } from 'react';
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
import { ErrorLine, HoldOpen, useAction, useHoldOpen } from '@/components/use-action';
import { errorMessage } from '../errors';
import { i18n, textLocale, useT } from '../i18n';
import { peopleQuery } from '../sharing/people';
import { PLAIN } from '../vault/store';
import { queueOf } from '../data/queries';
import { availability, waitingOf } from '../shell/availability';
import { AgentName } from '../agents/agent-name';
import { draftWriters, readsAsPublished, type DraftWriters } from './discard-model';
import { showsDraftChanges } from './view-model';
import { Named } from './named';
import type { DraftEditorHandle } from './draft-editor';
import { RestoreUnknown, useRestoreAsDraft, type RestoreSteps } from './restore-draft';

/** The page as the confirmation describes it: what goes back, and whose changes go. */
type Described = {
  draftHead: RevisionId;
  publishedHead: RevisionId;
  /** The publication's number, as the Published pill gives it. */
  version: number;
  writers: DraftWriters;
  /** Those of `writers.others` whose pinned key is an agent's, signed so. */
  agents: ReadonlySet<string>;
  /** The draft is of a newer format: this app must not write over it (protocol section 3.2). */
  newerFormat: boolean;
};

/** The page changed after the confirmation described it. */
class ChangedMeanwhile extends Error {}

/** What a failed discard says, in this app's words for a page changed meanwhile. */
function discardMessage(error: unknown): string {
  if (error instanceof RestoreUnknown) return i18n.t('discard.unknown', { ns: 'page' });
  if (
    error instanceof ChangedMeanwhile ||
    (error instanceof ApiError && error.code === 'stale-head')
  )
    return i18n.t('discard.changed', { ns: 'page' });
  return errorMessage(error);
}

/** Names joined as the text around them is written: "Sam and Rita", each its own element. */
function NameList({ names }: { names: readonly ReactNode[] }) {
  const parts = new Intl.ListFormat(textLocale(), { type: 'conjunction' }).formatToParts(
    names.map((_, i) => String(i)),
  );
  return (
    <>
      {parts.map((part, i) =>
        part.type === 'element' ? (
          <Fragment key={i}>{names[Number(part.value)]}</Fragment>
        ) : (
          part.value
        ),
      )}
    </>
  );
}

/**
 * Who a live session's draft says edited it (`wikistow.live`'s `with`),
 * read here without loading the live module; none from one that doesn't
 * name this draft, or of a format this app doesn't know.
 */
function liveWith(payload: PagePayload, revisionId: RevisionId): readonly string[] {
  const parsed = LiveExtension.safeParse(payload.extensions[LIVE_NAMESPACE]);
  return parsed.success && parsed.data.revision === revisionId ? parsed.data.with : [];
}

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
  editor,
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
  /**
   * The draft editor in front of the person, if any, asked at this moment
   * whether anyone else is in the page's live session (`othersLive`).
   */
  editor: () => Pick<DraftEditorHandle, 'othersLive'> | null | undefined;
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
            othersNow={() => {
              // No draft editor, no session; one whose stream is down can't say (null).
              const shown = editor();
              return shown ? shown.othersLive() : false;
            }}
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
  othersNow: () => boolean | null;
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
      const { heads } = await pageOperations.loadPage(ctx, page.pageId, { restored: true });
      const { draftHead, publishedHead } = heads;
      if (!showsDraftChanges(heads) || !draftHead || !publishedHead) return null;
      const version = heads.publishedCount;
      // A draft this app can't read is never written over: an update discards it.
      const head = await pageOperations.openRevisionOf(ctx, page, 'draft', draftHead);
      if (head.opened.kind !== 'current') {
        const writers = { others: [], complete: true };
        return { draftHead, publishedHead, version, writers, agents: new Set(), newerFormat: true };
      }
      // Signers whose pinned key is an agent's: named as agents, never by the server's word.
      const agents = new Set<string>();
      const published = await pageOperations.openRevisionOf(ctx, page, 'published', publishedHead);
      const readers = published.opened.kind === 'current' ? published.opened.payload : null;
      const writers = await draftWriters({
        head: draftHead,
        until: published.record.basedOn,
        me: ctx.identity.public.id,
        open: async (revisionId) => {
          const draft = await pageOperations.openRevisionOf(ctx, page, 'draft', revisionId);
          const payload = draft.opened.kind === 'current' ? draft.opened.payload : null;
          const { authorId, authorKeyVersion } = draft.record;
          // Opened, so its signer is pinned.
          if (ctx.trust.requireForOpening(authorId, authorKeyVersion).identity.kind === 'agent')
            agents.add(authorId);
          return {
            authorId,
            basedOn: draft.record.basedOn,
            with: payload ? liveWith(payload, revisionId) : [],
            asPublished: !!payload && !!readers && readsAsPublished(payload, readers),
          };
        },
      });
      return { draftHead, publishedHead, version, writers, agents, newerFormat: false };
    },
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const shown = described.data;
  const others = shown?.writers.others ?? [];
  const people = others.filter((id) => !shown?.agents.has(id));
  const { data: named, isPending: naming } = useQuery({
    ...peopleQuery(ctx, people),
    enabled: people.length > 0,
  });
  // An agent as the app names one: the person's own by their name for it, any other as "an agent".
  const names = others.map((id) =>
    shown?.agents.has(id) ? (
      <AgentName ctx={ctx} agentId={id} serverName="" person={null} told />
    ) : (
      <Named text={named?.get(id)?.name ?? t('discard.someone')} />
    ),
  );
  const ready = !!shown && !shown.newerFormat && (people.length === 0 || !naming);

  // Checked again as the restore is written: someone may join, and the
  // connection or this device's queue may change, while it is on its way.
  // Who is in the session, and what waits here, are read as they are now.
  // `first` is the check as Discard is pressed, before the restore picks its way.
  const allowed = async (
    basedOn: RevisionId,
    { draftHead, publishedHead }: Described,
    where: 'first' | 'live' | 'outside',
  ) => {
    const now = () => {
      if (waitsNow.current) throw new Error(waitsNow.current);
      const others = othersNow();
      if (others) throw new Error(t('discard.othersEditing'));
      // With the session's stream down, who is in it isn't known: through
      // it, that refuses it. Outside it, the server's list says (below).
      if (others === null && where === 'live') throw new Error(t('discard.unsure'));
    };
    now();
    if (basedOn !== draftHead) throw new ChangedMeanwhile();
    const entries = (await queueOf(ctx)?.waiting(page.pageId)) ?? [];
    const queued = availability('restore', { offline: false, waiting: waitingOf(entries) });
    if (!queued.allowed) throw new Error(queued.hint);
    // Nothing goes that the person wasn't told of: the publication restored
    // is still the one readers see. Outside the session the draft is the one
    // described too; in it, the session's own head (`basedOn`) says so, as
    // the server's may lag behind its stream.
    const { heads } = await pageOperations.loadPage(ctx, page.pageId);
    if (heads.publishedHead !== publishedHead) throw new ChangedMeanwhile();
    if (where !== 'live' && heads.draftHead !== draftHead) throw new ChangedMeanwhile();
    // The server says who has the draft open, asked last, nearest the write:
    // outside a session this app is in, and in one too, where its own list
    // counts a join only once a message from it is verified.
    if (where !== 'first' && (await othersInSession())) throw new Error(t('discard.othersEditing'));
    // Again after every wait above: someone may have joined meanwhile, or
    // the stream dropped, leaving the list it gave stale.
    now();
  };
  // Anyone else present in the page's open live session, as the server
  // lists joins; none from a server without sessions.
  const othersInSession = async () => {
    try {
      const { open } = await ctx.api.call(liveRoutes.getLive, { params: { pageId: page.pageId } });
      const me = ctx.identity.public.id;
      return !!open && open.joins.some((join) => join.present && join.senderId !== me);
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'not-found') return false;
      throw caught;
    }
  };
  const discard = async (told: Described) => {
    const { draftHead, publishedHead } = told;
    await allowed(draftHead, told, 'first');
    const went = await restore(publishedHead, {
      basedOn: draftHead,
      guard: (basedOn, where) => allowed(basedOn, told, where),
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
        <p className="text-sm font-bold">
          <Trans
            t={t}
            i18nKey="discard.byOthers"
            components={{ names: <NameList names={names} /> }}
          />
        </p>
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
