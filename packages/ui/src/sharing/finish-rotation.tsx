import {
  rotatedShareOperations,
  spaceKeys,
  type ClientContext,
  type SpaceId,
} from '@wikistow/client';
import { queryOptions, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { leftToFinish } from '@wikistow/client/sharing-model';
import { useEffect, useState } from 'react';
import { Trans } from 'react-i18next';
import { Name } from '@/components/name';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { runCommand } from '../commands/command';
import { requirementsHere } from '../commands/ui-commands';
import { finishShareRotation } from '../commands/sharing-commands';
import { refreshAccess, spacesQuery, treeQuery } from '../data/queries';
import { PLAIN, useClient } from '../vault/store';
import { useKeyReview } from './key-change';
import { nameOf, shareNameById } from './names';
import { RotationConfirm } from './rotation-confirm';
import type { LabelledPlan } from './rotation-review';
import { useTicks } from './ticks';
import { HoldOpen, useHoldOpen } from '@/components/use-action';
import { useT } from '../i18n';
import { listedIn, Nodes, sharingT } from './text';

/**
 * What is left of moving this person's shares to the keys they replaced
 * theirs with (protocol section 4.6): every share of every space they own
 * whose current version they don't write under. Empty once it is done, and
 * for someone who never replaced their keys. Worked out once per unlock,
 * and again after finishing.
 */
export const finishingQuery = (ctx: ClientContext | null) =>
  queryOptions({
    queryKey: [PLAIN, 'rotation-finishing', ctx?.identity.public.keyVersion ?? null],
    queryFn: () => (ctx ? rotatedShareOperations.planFinishing(ctx) : Promise.resolve([])),
    enabled: ctx !== null,
    staleTime: Infinity,
  });

// Where finishing couldn't work out new keys: a space, or a folder in it.
async function failedNames(
  ctx: ClientContext,
  queryClient: QueryClient,
  finishing: readonly rotatedShareOperations.Finishing[],
): Promise<string[]> {
  const spaces = await queryClient.fetchQuery(spacesQuery(ctx));
  const out: string[] = [];
  for (const { spaceId, failed } of finishing) {
    if (failed.length === 0) continue;
    const space =
      nameOf(spaces.find((s) => s.id === spaceId)?.metadata ?? null) ?? sharingT()('finish.aSpace');
    const tree = await queryClient.fetchQuery(treeQuery(ctx, spaceId)).catch(() => undefined);
    for (const { shareId } of failed) {
      out.push(
        shareId === null
          ? space
          : sharingT()('finish.where', { space, folder: shareNameById(tree, shareId) }),
      );
    }
  }
  return out;
}

/** One share's rotation with where it is, for the review. */
type Labelled = LabelledPlan & { spaceId: SpaceId };

// Each plan named by its space and its folder.
async function labelled(
  ctx: ClientContext,
  queryClient: QueryClient,
  finishing: readonly rotatedShareOperations.Finishing[],
): Promise<Labelled[]> {
  const spaces = await queryClient.fetchQuery(spacesQuery(ctx));
  const out: Labelled[] = [];
  for (const { spaceId, rotations } of finishing) {
    const tree = await queryClient.fetchQuery(treeQuery(ctx, spaceId)).catch(() => undefined);
    const space =
      nameOf(spaces.find((s) => s.id === spaceId)?.metadata ?? null) ?? sharingT()('finish.aSpace');
    for (const planned of rotations) {
      const folder = shareNameById(tree, planned.plan.shareId);
      out.push({
        spaceId,
        label: sharingT()('finish.where', { space, folder }),
        plan: planned.plan,
      });
    }
  }
  return out;
}

/**
 * **Finish replacing your keys**: one dialog for every share left, showing
 * who keeps each (protocol section 4.6). Members who got their access only
 * through the person's earlier key are listed unticked: ticked, they keep
 * it, as readers unless raised; left so, they wait. One confirm rotates
 * every share in turn. Shown again at each unlock until it is done.
 */
export function FinishRotationDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useT('sharing');
  const ctx = useClient();
  const queryClient = useQueryClient();
  const { panel, review, labels } = useKeyReview(open);
  const { locked, hold } = useHoldOpen();
  const { ticks, onTick, chosen, reset } = useTicks();
  // The owners the server lists in each space, shown as owners in its plans.
  const [owners, setOwners] = useState<ReadonlyMap<SpaceId, ReadonlySet<string>>>(new Map());
  // Each time it is shown, everyone offered starts unticked.
  useEffect(() => {
    if (open) reset();
  }, [open]);
  type Made = {
    finishing: rotatedShareOperations.Finishing[];
    plans: Labelled[];
    /** Where new keys couldn't be worked out, by name. */
    failed: string[];
  };
  const make = async (): Promise<Made> => {
    const finishing = await rotatedShareOperations.planFinishing(ctx);
    const owners = new Map<SpaceId, ReadonlySet<string>>();
    // Only to mark owners in the list: a space that can't be read is named among the failures.
    for (const { spaceId, rotations } of finishing) {
      if (rotations.length === 0) continue;
      const here = new Set<string>([ctx.identity.public.id]);
      try {
        for (const { identity } of (await spaceKeys(ctx, spaceId)).listed) here.add(identity.id);
      } catch {
        // Its rotations show without its other owners marked.
      }
      owners.set(spaceId, here);
    }
    const plans = await labelled(ctx, queryClient, finishing);
    const failed = await failedNames(ctx, queryClient, finishing);
    // With the plans they are for: if naming those fails, the ones shown keep theirs.
    setOwners(owners);
    return { finishing, plans, failed };
  };
  const apply = async ({ finishing }: Made) => {
    const all = finishing.flatMap(({ rotations }) => rotations);
    const tick = chosen(all);
    for (const planned of all) {
      await runCommand(
        finishShareRotation,
        { planned, tick: tick.get(planned.plan.shareId) ?? [] },
        { satisfies: requirementsHere(), ctx },
      );
    }
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent dialogClassName="sm:max-w-xl" {...labels} locked={locked}>
        <HoldOpen value={hold}>
          {panel}
          <div className="grid gap-4" hidden={panel !== null}>
            <DialogHeader>
              <DialogTitle>{t('finish.title')}</DialogTitle>
              <DialogDescription>{t('finish.about')}</DialogDescription>
            </DialogHeader>
            {open && (
              <RotationConfirm
                title={t('common.whoKeeps')}
                intro={<p className="text-sm">{t('finish.intro')}</p>}
                confirmLabel={t('common.rotateKeys')}
                // Where some couldn't be worked out, some are left.
                none={({ failed }) => (failed.length > 0 ? null : t('finish.none'))}
                make={make}
                plansOf={(made) => made.plans}
                summary={({ failed }) =>
                  failed.length > 0 && (
                    <p className="text-sm text-destructive">
                      <Trans
                        t={t}
                        i18nKey="finish.failed"
                        components={{
                          names: (
                            <Nodes
                              nodes={listedIn(failed.map((name, i) => <Name key={i}>{name}</Name>))}
                            />
                          ),
                        }}
                      />
                    </p>
                  )
                }
                apply={apply}
                ownerIds={(spaceId) => owners.get(spaceId) ?? new Set([ctx.identity.public.id])}
                review={review}
                ticks={ticks}
                onTick={onTick}
                onCancel={onClose}
                onDone={async () => {
                  await queryClient.invalidateQueries({ queryKey: finishingQuery(ctx).queryKey });
                  await refreshAccess(queryClient, ctx);
                  onClose();
                }}
              />
            )}
          </div>
        </HoldOpen>
      </DialogContent>
    </Dialog>
  );
}

/** The folders left to finish, counted, for a note: `null` while unknown (in the client). */
export { leftToFinish };
