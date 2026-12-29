import {
  agentOperations,
  appAgentOperations,
  followOperations,
  ownerWorkOperations,
  type ClientContext,
  type DirectoryEntry,
  type IdentityId,
  type SpaceId,
} from '@wikistow/client';
import { queryOptions, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useEffect, useState } from 'react';
import { Trans } from 'react-i18next';
import { Name, NameTag } from '@/components/name';
import { OVER_EDITOR } from '../page/covering';
import { cn } from '@/lib/utils';
import { addingHere } from '../agents/adding-here';
import { agentMessage } from '../agents/messages';
import { useOffline } from '../data/connection';
import { fetchLatest, invalidateAfresh, spacesQuery } from '../data/queries';
import { useT } from '../i18n';
import { useSessionConfirmed } from '../vault/confirm';
import { PLAIN, useClient } from '../vault/store';
import { AddAgainDialog } from './add-again-dialog';
import { finishingQuery, FinishRotationDialog, leftToFinish } from './finish-rotation';
import { followsQuery } from './follow-notice';
import { followsNow } from '@wikistow/client/sharing-model';
import { GiveAccessDialog } from './give-access-dialog';
import { OwnerDialog } from './owner-dialog';
import { nameOf } from './names';
import { askAgain } from './owner-standing';
import { peopleQuery } from './people';
import { Named } from './text';

// Each kind of work is `pending.work.<kind>` in the catalog.

/**
 * What each owned space still waits on from this person (protocol sections
 * 6.5, 7.6 and 7.9), worked out once per unlock (`pendingOwnerWork`), with
 * each space's name, and how many spaces couldn't be checked. It keeps the
 * follows it was worked out under, and so does its failure, to be worked
 * out again once they change (`useWorkAfterFollows`).
 */
export const pendingOwnerWorkQuery = (ctx: ClientContext, queryClient: QueryClient) =>
  queryOptions({
    queryKey: [PLAIN, 'pending-owner-work'],
    queryFn: async () => {
      // Read first: a follow landing meanwhile, the work's own lookups'
      // included, makes it out of date.
      const followed = followedNow(ctx);
      // The spaces load again as the app opens (`useTreeChanges`).
      const spaces = await fetchLatest(queryClient, spacesQuery(ctx)).catch((error: unknown) => {
        if (typeof error === 'object' && error !== null) failedUnder.set(error, followed);
        throw error;
      });
      const found = await ownerWorkOperations.pendingOwnerWork(ctx, spaces);
      return {
        spaces: found.spaces.map((space) => ({
          ...space,
          name: nameOf(spaces.find((s) => s.id === space.spaceId)?.metadata),
        })),
        unchecked: found.unchecked,
        followed,
      };
    },
    staleTime: Infinity,
  });

// The follows the person's record holds now, seen or not, as one string.
const followedNow = (ctx: ClientContext) => followsNow(followOperations.followsOf(ctx));

// The follows each failure of the owner work was worked out under. Its error
// is the space list's own, kept as it is: a lost session still reads as one.
const failedUnder = new WeakMap<object, string>();

/** Works the owner work out again, even while it is first worked out. */
const workOutAgain = (queryClient: QueryClient) =>
  invalidateAfresh(queryClient, [PLAIN, 'pending-owner-work']);

/**
 * Work the owner work out again when the follows the person's record holds
 * aren't those it was worked out under (protocol section 8.4): an owner who
 * replaced their keys is one to add again only once this app follows them,
 * and a lookup may follow them while the work is worked out, or after, or
 * while nothing shows it. Heard as the record is read again
 * (`followsQuery`); seeing a follow's notice changes nothing. Work that
 * failed, as when the space list didn't load, is worked out again the same
 * way, as its failure keeps the follows too (#854).
 */
export function useWorkAfterFollows(
  ctx: ClientContext,
  work: { data: { followed: string } | undefined; error: unknown },
) {
  const queryClient = useQueryClient();
  // Only to hear of a change: the record itself is compared.
  const { data: follows } = useQuery(followsQuery(ctx));
  const now = follows === undefined ? undefined : followedNow(ctx);
  const { error } = work;
  const workedOut =
    work.data?.followed ??
    (typeof error === 'object' && error !== null ? failedUnder.get(error) : undefined);
  useEffect(() => {
    if (now === undefined || workedOut === undefined || now === workedOut) return;
    void workOutAgain(queryClient);
  }, [now, workedOut, queryClient]);
}

/**
 * At every unlock (protocol section 9.4): the client's `agentWork`, which
 * seals to this person's agents the key versions they lack and counts what
 * the note shows. A failure is kept as this app's message, for the note to
 * show; it is tried again at the next unlock, or sooner if it was `early`:
 * run after the owner work had failed (`useAgentWork`). First it takes back
 * the assistants left unfinished as the app locked or closed (#1419), so
 * nothing is sealed to them: `unfinished` names them.
 */
const agentWorkQuery = (ctx: ClientContext, queryClient: QueryClient, early: boolean) =>
  queryOptions({
    queryKey: [PLAIN, 'agent-work'],
    queryFn: async () => {
      const unfinished = await appAgentOperations.removeUnfinishedAgents(
        ctx,
        undefined,
        addingHere,
      );
      if (unfinished.length > 0) {
        // Shown already, perhaps, as agents, and in the folders they had.
        for (const kind of ['agents', 'agent-groups', 'shares'])
          void queryClient.invalidateQueries({ queryKey: [PLAIN, kind] });
      }
      try {
        const done = await agentOperations.agentWork(ctx);
        return { failed: null, early, unfinished, ...done };
      } catch (error) {
        const failed = agentMessage(error);
        return { failed, early, unfinished, offRecord: 0, toConfirm: 0 };
      }
    },
    staleTime: Infinity,
  });

/**
 * The agent work, once the owner work `work` has settled, whether it
 * succeeded or not (#1390): one after the other, and never while the owner
 * work is worked out again after failing. Only when `ready`, as a
 * connection that dropped fails the owner work, and would fail this one
 * for the rest of the unlock. What failed them both may pass, as a server
 * error does: failed after the owner work failed, it is tried once more
 * when that succeeds.
 */
export function useAgentWork(
  ctx: ClientContext,
  ready: boolean,
  work: { isFetched: boolean; isFetching: boolean; isSuccess: boolean },
) {
  const queryClient = useQueryClient();
  const settled = ready && work.isFetched && !work.isFetching;
  const { data, refetch } = useQuery({
    ...agentWorkQuery(ctx, queryClient, !work.isSuccess),
    enabled: settled,
  });
  const again = settled && work.isSuccess && !!data?.failed && data.early;
  useEffect(() => {
    if (again) void refetch({ cancelRefetch: false });
  }, [again, refetch]);
  return data;
}

/**
 * After unlocking, a note listing the spaces whose ownership work isn't
 * finished, with Give access where people wait for keys. It is read out
 * politely, and on a narrow screen it folds to one line, so it doesn't sit
 * on the page.
 */
export function PendingOwnerWork() {
  const { t } = useT('sharing');
  const ctx = useClient();
  const queryClient = useQueryClient();
  // A vault opened offline waits for the server, and for what that unlock
  // skipped (ADR 0009, decision 5), rather than finding every space unchecked.
  const confirmed = useSessionConfirmed(ctx);
  const offline = useOffline();
  const ready = confirmed && !offline;
  const work = useQuery({ ...pendingOwnerWorkQuery(ctx, queryClient), enabled: ready });
  const { data } = work;
  useWorkAfterFollows(ctx, work);
  const agents = useAgentWork(ctx, ready, work);
  // Shares still at keys the person's old key opens, after they replaced theirs.
  const { data: finishing } = useQuery({
    ...finishingQuery(ctx),
    enabled: data !== undefined && ctx.identity.public.keyVersion > 1,
  });
  const toFinish = leftToFinish(finishing) ?? 0;
  const [finishOpen, setFinishOpen] = useState(false);
  // The owner to add again, with where.
  const [adding, setAdding] = useState<{
    spaceId: SpaceId;
    name: string | null;
    owner: DirectoryEntry;
  } | null>(null);
  // An owner who replaced their keys, removed rather than added again.
  const [removing, setRemoving] = useState<{ spaceId: SpaceId; ownerId: IdentityId } | null>(null);
  const addIds = (data?.spaces ?? []).flatMap((s) => s.addAgain.map((o) => o.identity.id));
  const { data: people } = useQuery({
    ...peopleQuery(ctx, addIds),
    enabled: addIds.length > 0,
  });
  const [dismissed, setDismissed] = useState(false);
  const [unfolded, setUnfolded] = useState(false);
  // The space whose waiting people are shown, named as it was when opened.
  const [giving, setGiving] = useState<{ spaceId: SpaceId; name: string | null } | null>(null);
  const spaces = data?.spaces ?? [];
  const unchecked = data?.unchecked ?? 0;
  const agentNote = agents?.failed
    ? t('pending.agentsFailed', { message: agents.failed })
    : agents && agents.offRecord > 0
      ? t('pending.agentsOffRecord')
      : agents && agents.toConfirm > 0
        ? t('pending.agentsToConfirm')
        : null;
  const unfinished = agents?.unfinished ?? [];
  const shown =
    !dismissed &&
    (spaces.length > 0 ||
      unchecked > 0 ||
      agentNote !== null ||
      unfinished.length > 0 ||
      toFinish > 0);
  const givingIn = spaces.find((space) => space.spaceId === giving?.spaceId);
  return (
    // Always there, so what appears in it is announced; over an expanded editor too.
    <div aria-live="polite" {...OVER_EDITOR}>
      {shown && (
        <aside
          aria-label={t('pending.title')}
          className="fixed right-4 bottom-4 z-40 grid max-w-sm gap-2 rounded-card bg-card p-4 text-sm shadow-card max-[899px]:left-4 max-[899px]:max-w-none max-[899px]:p-3"
        >
          <div className="flex items-center gap-2">
            <h2 className="flex-1 font-extrabold">{t('pending.title')}</h2>
            <button
              type="button"
              aria-expanded={unfolded}
              onClick={() => setUnfolded((open) => !open)}
              className="rounded-control px-2 py-1 text-xs font-bold text-primary-ink underline decoration-current/40 underline-offset-2 hover:tint active:tint-strong min-[900px]:hidden"
            >
              {unfolded ? t('pending.hide') : t('pending.show')}
            </button>
            <button
              type="button"
              aria-label={t('pending.dismiss')}
              onClick={() => setDismissed(true)}
              className="grid size-7 place-items-center rounded-control hover:tint active:tint-strong"
            >
              <X className="size-4" strokeWidth={1.75} />
            </button>
          </div>
          <div className={cn('grid gap-1', !unfolded && 'max-[899px]:hidden')}>
            {toFinish > 0 && (
              <p className="flex flex-wrap items-baseline gap-x-1">
                <span>{t('pending.toFinish', { count: toFinish })}</span>
                <Button
                  size="xs"
                  variant="outline"
                  className="ml-auto"
                  onClick={() => setFinishOpen(true)}
                >
                  {t('pending.finish')}
                </Button>
              </p>
            )}
            <ul className="grid gap-1">
              {spaces.map(({ spaceId, name, work, addAgain }) => (
                <li key={spaceId} className="flex flex-wrap items-baseline gap-x-1">
                  <Link
                    to={work.includes('confirm-owner') ? '/s/$spaceId' : '/s/$spaceId/members'}
                    params={{ spaceId }}
                    // Asks again, even if the person put the question off.
                    onClick={() => work.includes('confirm-owner') && askAgain(ctx, spaceId)}
                    className="font-bold text-primary-ink hover:underline"
                  >
                    <Name>{name ?? t('pending.aSpace')}</Name>
                  </Link>
                  <span>
                    {t('pending.workList', {
                      work: work.map((w) => t(`pending.work.${w}`)).join(t('pending.separator')),
                    })}
                  </span>
                  {addAgain.map((owner) => (
                    <Button
                      key={owner.identity.id}
                      size="xs"
                      variant="outline"
                      className="ml-auto"
                      onClick={() => setAdding({ spaceId, name, owner })}
                    >
                      <Trans
                        t={t}
                        i18nKey="pending.addAgain"
                        components={{
                          name: <Named text={people?.get(owner.identity.id)?.name ?? owner.name} />,
                        }}
                      />
                    </Button>
                  ))}
                  {work.includes('give-access') && (
                    <Button
                      size="xs"
                      variant="outline"
                      className="ml-auto"
                      onClick={() => setGiving({ spaceId, name })}
                    >
                      {t('pending.giveAccess')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            {unfinished.map((name, index) => (
              <p key={index}>
                <Trans
                  t={t}
                  i18nKey="pending.unfinished"
                  components={{ name: <NameTag text={name} /> }}
                />
              </p>
            ))}
            {agentNote && (
              <p>
                <Link to="/agents" className="font-bold text-primary-ink hover:underline">
                  {t('pending.agents')}
                </Link>
                {t('pending.agentsNote', { note: agentNote })}
              </p>
            )}
            {unchecked > 0 && (
              <p className="text-muted-foreground">
                {unchecked === 1
                  ? t('pending.uncheckedOne')
                  : t('pending.unchecked', { count: unchecked })}
              </p>
            )}
          </div>
        </aside>
      )}
      {/* Kept outside the note, so dismissing it doesn't end the dialog. */}
      <FinishRotationDialog open={finishOpen} onClose={() => setFinishOpen(false)} />
      {adding && (
        <AddAgainDialog
          spaceId={adding.spaceId}
          spaceName={adding.name ?? t('names.thisSpace')}
          owner={adding.owner}
          name={people?.get(adding.owner.identity.id)?.name ?? adding.owner.name}
          onRemove={() => {
            setRemoving({ spaceId: adding.spaceId, ownerId: adding.owner.identity.id });
            setAdding(null);
          }}
          onClose={() => setAdding(null)}
          onDone={() => {
            setAdding(null);
            void workOutAgain(queryClient);
          }}
        />
      )}
      {removing && (
        <OwnerDialog
          spaceId={removing.spaceId}
          action={{ kind: 'remove', ownerId: removing.ownerId, retry: false }}
          onAction={() => {}}
          onClose={() => {
            setRemoving(null);
            void workOutAgain(queryClient);
          }}
        />
      )}
      {giving && (
        <GiveAccessDialog
          spaceId={giving.spaceId}
          spaceName={giving.name ?? t('names.thisSpace')}
          waiting={givingIn?.waiting ?? []}
          open
          onClose={() => setGiving(null)}
        />
      )}
    </div>
  );
}
