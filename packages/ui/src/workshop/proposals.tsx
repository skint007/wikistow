import { pluginProposalRoutes } from '@wikistow/contracts';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useState, useSyncExternalStore } from 'react';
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
import { FormMessage } from '@/components/layout/auth-card';
import { useAction } from '@/components/use-action';
import { LineDiff, Text } from '../ai/line-diff';
import { api } from '../api';
import { errorMessage } from '../errors';
import { useT } from '../i18n';
import { day } from '../lib/format';
import { PROPOSALS_KEY, useNewDraft } from './drafts';
import type { Workshop } from './workshop';

/*
 * Plugin proposals (#315): a copy of someone else's plugin, sent back to
 * its owner, who reads what changed by file and opens it as a draft of
 * their own under the plugin's ID, or declines it.
 */

type ProposalSummary = pluginProposalRoutes.ProposalSummary;

/** Proposals for the person's plugins, newest first. */
const proposalsQuery = queryOptions({
  queryKey: PROPOSALS_KEY,
  queryFn: async () => (await api.call(pluginProposalRoutes.listProposals)).proposals,
});

/** Whom a draft would be proposed to, and the proposal sent from it, if any. */
const draftProposalQuery = (draftId: string) =>
  queryOptions({
    queryKey: [...PROPOSALS_KEY, 'draft', draftId],
    queryFn: () => api.call(pluginProposalRoutes.getDraftProposal, { params: { draftId } }),
    // A server from before proposals answers 404: there's nothing to offer.
    retry: false,
  });

/** When something was sent, as a list says it: "just now", "5 min ago", "on 3 Dec 2026". */
function when(t: TFunction<'plugins'>, iso: string) {
  const minutes = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return t('when.justNow');
  if (minutes < 60) return t('when.minutes', { count: minutes });
  if (minutes < 24 * 60) return t('when.hours', { count: Math.floor(minutes / 60) });
  if (minutes < 7 * 24 * 60) return t('when.days', { count: Math.floor(minutes / (24 * 60)) });
  return t('when.on', { date: day(iso) });
}

/**
 * **Propose to *owner*…** on a copy of someone else's plugin: its files go
 * to the plugin's owner, under its ID again, for them to open and publish
 * or decline. Nothing shows on another draft, on a draft shared with the
 * person (only its owner proposes it), or on a server without proposals.
 */
export function Propose({ workshop }: { workshop: Workshop }) {
  const { t } = useT('plugins');
  const queryClient = useQueryClient();
  const { copy, phase } = useSyncExternalStore(workshop.subscribe, workshop.state);
  const query = draftProposalQuery(workshop.draftId);
  const { data } = useQuery({ ...query, enabled: copy !== null && workshop.sharedBy === null });
  const [asking, setAsking] = useState(false);
  const { busy, error, run } = useAction();
  if (!copy || workshop.sharedBy !== null || phase !== 'ready' || !data?.to) return null;
  const to = data.to.name;
  const propose = async () => {
    await run(async () => {
      await api.call(pluginProposalRoutes.proposeDraft, {
        params: { draftId: workshop.draftId },
        body: {},
      });
      setAsking(false);
    });
    await queryClient.invalidateQueries({ queryKey: query.queryKey });
  };
  return (
    <section aria-label={t('propose.label')} className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <p className="flex-1">
          {data.sent ? (
            <>
              {/* One proposal per plugin: it may have gone from another copy draft of it. */}
              <Trans
                t={t}
                i18nKey="propose.sent"
                values={{ when: when(t, data.sent.createdAt) }}
                components={{ 1: <strong>{copy.from}</strong>, 2: <Name>{to}</Name> }}
              />
            </>
          ) : (
            <Trans
              t={t}
              i18nKey="propose.copy"
              components={{ 1: <strong>{copy.from}</strong>, 2: <Name>{to}</Name> }}
            />
          )}
        </p>
        <Button size="sm" variant="outline" onClick={() => setAsking(true)}>
          {data.sent ? (
            t('propose.again')
          ) : (
            // One span: the button spaces out each child.
            <span>
              <Trans t={t} i18nKey="propose.to" components={{ 2: <Name>{to}</Name> }} />
            </span>
          )}
        </Button>
      </div>
      <Dialog open={asking} onOpenChange={(open) => !open && setAsking(false)}>
        <DialogContent locked={busy}>
          <DialogHeader>
            <DialogTitle>
              <Trans t={t} i18nKey="propose.title" components={{ 2: <Name>{to}</Name> }} />
            </DialogTitle>
            <DialogDescription>
              <Trans
                t={t}
                i18nKey="propose.note"
                components={{ 1: <strong>{copy.from}</strong>, 2: <Name>{to}</Name> }}
              />
            </DialogDescription>
          </DialogHeader>
          {error && <FormMessage>{error}</FormMessage>}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setAsking(false)}>
              {t('propose.cancel')}
            </Button>
            <Button disabled={busy} onClick={() => void propose()}>
              {t('propose.propose')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

/**
 * Proposals for the person's plugins, on the workshop page, each with
 * **Review**. Nothing shows without any, or on a server without proposals.
 */
export function ProposalsList() {
  const { t } = useT('plugins');
  const { data: proposals } = useQuery({ ...proposalsQuery, retry: false });
  const [reviewing, setReviewing] = useState<ProposalSummary | null>(null);
  // The review stays open while it says why its proposal went, as when declined on another device.
  if ((!proposals || proposals.length === 0) && !reviewing) return null;
  return (
    <section aria-label={t('proposals.label')} className="grid gap-3">
      <h2 className="text-sm font-bold">{t('proposals.title')}</h2>
      <ul className="grid gap-2">
        {proposals?.map((proposal) => (
          <li
            key={proposal.id}
            aria-label={proposal.name}
            className="flex flex-wrap items-center gap-2 rounded-control border p-3 text-sm"
          >
            <strong className="min-w-0 truncate">
              <Name>{proposal.name}</Name>
            </strong>
            <span className="flex-1 text-xs text-muted-foreground">
              <Trans
                t={t}
                i18nKey="proposals.from"
                values={{ when: when(t, proposal.createdAt) }}
                components={{ 1: <Name>{proposal.from.name}</Name> }}
              />
            </span>
            <Button size="sm" variant="outline" onClick={() => setReviewing(proposal)}>
              {t('proposals.review')}
            </Button>
          </li>
        ))}
      </ul>
      <Review proposal={reviewing} onClose={() => setReviewing(null)} />
    </section>
  );
}

/**
 * One proposal, with what changed by file against the version it started
 * from, and **Decline** or **Open as a draft**, which opens the workshop
 * on it as the person's own draft, asking first at 10 drafts.
 */
function Review({ proposal, onClose }: { proposal: ProposalSummary | null; onClose: () => void }) {
  const { t } = useT('plugins');
  const queryClient = useQueryClient();
  const newDraft = useNewDraft();
  const { data, error: readError } = useQuery({
    queryKey: [...PROPOSALS_KEY, 'one', proposal?.id],
    queryFn: () =>
      api.call(pluginProposalRoutes.getProposal, {
        params: { proposalId: proposal?.id ?? '' },
      }),
    enabled: proposal !== null,
  });
  const { busy: declining, error, setError, run } = useAction();
  const busy = declining || newDraft.busy;
  const close = () => {
    setError(null);
    newDraft.clear();
    onClose();
  };
  const decline = async () => {
    if (!proposal) return;
    await run(async () => {
      await api.call(pluginProposalRoutes.declineProposal, {
        params: { proposalId: proposal.id },
      });
      close();
    });
    await queryClient.invalidateQueries({ queryKey: PROPOSALS_KEY, exact: true });
  };
  const open = async () => {
    if (!proposal) return;
    setError(null);
    if (await newDraft.start({ proposal: proposal.id })) close();
  };
  const shown = newDraft.error ?? error ?? (readError ? errorMessage(readError) : null);
  return (
    <>
      <Dialog open={proposal !== null} onOpenChange={(next) => !next && close()}>
        <DialogContent
          dialogClassName="max-h-[calc(100dvh-2rem)] open:flex open:flex-col sm:max-w-2xl"
          className="grid min-h-0 gap-4 overflow-y-auto"
          locked={busy}
        >
          <DialogHeader>
            <DialogTitle>
              <Trans
                t={t}
                i18nKey="review.title"
                components={{
                  1: <Name>{proposal?.name ?? ''}</Name>,
                  2: <Name>{proposal?.from.name ?? ''}</Name>,
                }}
              />
            </DialogTitle>
            <DialogDescription>
              <Trans
                t={t}
                i18nKey="review.note"
                components={{ 1: <strong>{proposal?.pluginId}</strong> }}
              />
            </DialogDescription>
          </DialogHeader>
          {data && (
            <div className="grid gap-3 text-sm">
              <p className="text-muted-foreground">{t(`review.base.${data.base}`)}</p>
              {data.changes.length === 0 ? (
                <p>{t('review.noChanges')}</p>
              ) : (
                <ul aria-label={t('review.changed')} className="grid gap-2">
                  {data.changes.map((change) => (
                    <li key={change.path} aria-label={change.path}>
                      <details open={data.changes.length <= 3} className="grid gap-1.5">
                        <summary className="cursor-default">
                          <span className="font-mono text-xs">{change.path}</span>{' '}
                          <span className="text-xs text-muted-foreground">
                            {t(`review.change.${change.change}`)}
                          </span>
                        </summary>
                        <FileChange change={change} />
                      </details>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {shown && <FormMessage>{shown}</FormMessage>}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => void decline()}>
              {t('review.decline')}
            </Button>
            <Button disabled={busy || !data} onClick={() => void open()}>
              {t('review.open')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {newDraft.dialog}
    </>
  );
}

/** One file's change: a line diff of its text, its text whole, or a font or image's note. */
function FileChange({ change }: { change: pluginProposalRoutes.ProposalChange }) {
  const { t } = useT('plugins');
  const { before, after } = change;
  if (before !== null && after !== null) return <LineDiff before={before} after={after} />;
  const text = after ?? before;
  if (text !== null) return <Text>{text}</Text>;
  return <p className="text-xs text-muted-foreground">{t('review.binary')}</p>;
}
