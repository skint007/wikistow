// What replacing keys does to the spaces a person owns (protocol section 4.6,
// #327): named before they confirm, and after it lands, the shares left to
// move and a copy of each space they own alone.
import {
  CryptoError,
  keyHash,
  rotatedShareOperations,
  sharingOperations,
  spaceKeys,
  spaceOperations,
  type ClientContext,
  type SpaceId,
} from '@wikistow/client';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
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
import { spacesQuery } from '../data/queries';
import { ConfirmCopy } from '../page/confirm-copy';
import { finishingQuery, FinishRotationDialog, leftToFinish } from '../sharing/finish-rotation';
import { nameOf } from '../sharing/names';
import { ErrorLine, HoldOpen, useAction, useHoldOpen } from '@/components/use-action';
import { sharingMessage } from '../sharing/messages';
import { PLAIN, useClient } from '../vault/store';
import { i18n, useT } from '../i18n';
import { listedInText } from './listed-nodes';

/**
 * A space this person owns: alone or with other owners, whether anyone
 * else is in one of its shared folders, and, owned with others, whether it
 * waits for another owner to add them again at their current key, as no
 * owner statement but their own names it yet.
 */
type Owned = rotatedShareOperations.OwnedSpace & {
  sharing: boolean;
  waitsForReAdd: boolean;
  /**
   * Past key version 1, a space where this app takes no owner action until
   * the person confirms who added them, as after a co-owner added them
   * again: finishing skips it until then (`planFinishing`).
   */
  confirmFirst: boolean;
};

/** The spaces this person owns, alone or with other owners. */
export const ownedQuery = (ctx: ClientContext | null) =>
  queryOptions({
    queryKey: [PLAIN, 'owned-spaces', ctx?.identity.public.keyVersion ?? null],
    enabled: ctx !== null,
    queryFn: async (): Promise<Owned[]> => {
      if (!ctx) return [];
      const self = ctx.identity.public;
      const owned = await rotatedShareOperations.ownedSpaces(ctx);
      return Promise.all(
        owned.map(async (space) => {
          // Unknown counts as shared, and as not waiting: named, never hidden.
          let sharing = true;
          let waitsForReAdd = false;
          let confirmFirst = false;
          if (self.keyVersion > 1) {
            try {
              await sharingOperations.ownerKeys(ctx, space.spaceId);
            } catch (error) {
              // Only where an adder waits to be confirmed, which opening the space asks.
              if (error instanceof CryptoError && error.code === 'unaccepted-owner') {
                const { owners } = await spaceKeys(ctx, space.spaceId).catch(() => ({
                  owners: null,
                }));
                confirmFirst =
                  !!owners && (owners.adderToConfirm !== null || owners.adder !== null);
              }
            }
          }
          try {
            const shares = await sharingOperations.listShares(ctx, space.spaceId);
            sharing = !space.alone || shares.some((share) => share.members.length > 0);
            // Past key version 1, other apps accept this person as an owner
            // only once another owner's statement names their current key.
            if (!space.alone && space.earlierKey && self.keyVersion > 1) {
              const { statements } = await spaceKeys(ctx, space.spaceId);
              const hash = keyHash(self);
              waitsForReAdd = !statements.some(
                (s) => s.owner.id === self.id && s.owner.keyHash === hash && s.signerId !== self.id,
              );
            }
          } catch {
            // Left as unknown.
          }
          return { ...space, sharing, waitsForReAdd, confirmFirst };
        }),
      );
    },
  });

function useOwned(ctx: ClientContext) {
  const { data: owned, isPending, isError, refetch } = useQuery(ownedQuery(ctx));
  const { data: spaces } = useQuery(spacesQuery(ctx));
  const named = (owned ?? []).map((space) => ({
    ...space,
    name:
      nameOf(spaces?.find((s) => s.id === space.spaceId)?.metadata ?? null) ??
      i18n.t('rotated.aSpace'),
  }));
  return {
    isPending,
    isError,
    refetch,
    // A space owned alone that nobody else is in changes for nobody.
    alone: named.filter((space) => space.checked && space.alone && space.sharing),
    shared: named.filter((space) => space.checked && !space.alone),
    // Its owners couldn't be read: named, as either.
    unchecked: named.filter((space) => !space.checked),
  };
}

/** Spaces' names, each in its own style, joined as the language shown joins a list. */
const list = (spaces: readonly { spaceId: string; name: string }[]) =>
  listedInText(spaces.map((space) => <Name key={space.spaceId}>{space.name}</Name>));

/** A sentence of the catalog with spaces' names in it, at its `<spaces/>`. */
function WithSpaces({
  i18nKey,
  spaces,
}: {
  i18nKey:
    | 'rotated.before.shared'
    | 'rotated.before.alone'
    | 'rotated.before.unchecked'
    | 'rotated.after.confirm'
    | 'rotated.after.waiting';
  spaces: readonly { spaceId: string; name: string }[];
}) {
  const { t } = useT('settings');
  // The names are elements, never values: Trans reads tags in its values.
  return <Trans t={t} i18nKey={i18nKey} components={{ spaces: <>{list(spaces)}</> }} />;
}

/**
 * Before the person confirms: what happens in each space they own (item 7
 * of #327). A rotation doesn't carry ownership, so co-owners add them again;
 * where they own a space alone nobody can, and its members keep what they
 * had but open nothing new.
 */
export function SpacesBeforeRotation({ ctx }: { ctx: ClientContext }) {
  const { t } = useT('settings');
  const { isPending, isError, refetch, alone, shared, unchecked } = useOwned(ctx);
  if (isPending) return <p className="text-muted-foreground">{t('rotated.before.checking')}</p>;
  if (isError) {
    return (
      <p className="flex flex-wrap items-center gap-2 text-destructive">
        {t('rotated.before.failed')}
        <Button size="xs" variant="outline" onClick={() => void refetch()}>
          {t('rotated.retry')}
        </Button>
      </p>
    );
  }
  if (alone.length === 0 && shared.length === 0 && unchecked.length === 0) return null;
  return (
    <div className="grid gap-2" data-testid="rotation-spaces">
      <p className="font-bold">{t('rotated.before.title')}</p>
      <p>{t('rotated.before.intro')}</p>
      {shared.length > 0 && (
        <p>
          <WithSpaces i18nKey="rotated.before.shared" spaces={shared} />
        </p>
      )}
      {alone.length > 0 && (
        <p>
          <WithSpaces i18nKey="rotated.before.alone" spaces={alone} />
        </p>
      )}
      {unchecked.length > 0 && (
        <p>
          <WithSpaces i18nKey="rotated.before.unchecked" spaces={unchecked} />
        </p>
      )}
    </div>
  );
}

/**
 * After a rotation landed: the shares still to move, with Finish, and each
 * space owned alone with Copy into a new space.
 */
export function SpacesAfterRotation({ ctx }: { ctx: ClientContext }) {
  const { t } = useT('settings');
  const owned = useOwned(ctx);
  // A space made since the rotation, at the new key, needs no copy.
  const alone = owned.alone.filter((space) => space.earlierKey);
  const { shared } = owned;
  const { data: finishing, isError: finishingFailed, refetch } = useQuery(finishingQuery(ctx));
  const toFinish = leftToFinish(finishing);
  const failed = (finishing ?? []).some((space) => space.failed.length > 0);
  const waiting = shared.filter((space) => space.waitsForReAdd);
  const confirming = [...owned.alone, ...shared].filter((space) => space.confirmFirst);
  const [finishOpen, setFinishOpen] = useState(false);
  const [copying, setCopying] = useState<{ spaceId: SpaceId; name: string } | null>(null);
  // The new space made for each, so trying again copies into it rather than making another.
  const [made, setMade] = useState<ReadonlyMap<SpaceId, { spaceId: SpaceId; name: string }>>(
    new Map(),
  );
  return (
    <div className="grid gap-3" data-testid="rotation-after">
      {finishingFailed ? (
        <p className="flex flex-wrap items-center gap-2 text-destructive">
          {t('rotated.after.failedCheck')}
          <Button size="xs" variant="outline" onClick={() => void refetch()}>
            {t('rotated.retry')}
          </Button>
        </p>
      ) : toFinish === null ? (
        <p className="text-muted-foreground">{t('rotated.after.checking')}</p>
      ) : toFinish > 0 ? (
        <div className="grid gap-2">
          <p>{t('rotated.after.toFinish', { count: toFinish })}</p>
          <Button size="sm" className="justify-self-start" onClick={() => setFinishOpen(true)}>
            {t('rotated.after.finish')}
          </Button>
        </div>
      ) : waiting.length === 0 && confirming.length === 0 ? (
        <p>{t('rotated.after.done')}</p>
      ) : null}
      {confirming.length > 0 && (
        <p data-testid="rotation-confirm-owner">
          <WithSpaces i18nKey="rotated.after.confirm" spaces={confirming} />
        </p>
      )}
      {failed && <p className="text-destructive">{t('rotated.after.failed')}</p>}
      {waiting.length > 0 && (
        <p data-testid="rotation-waits-for-owner">
          <WithSpaces i18nKey="rotated.after.waiting" spaces={waiting} />
        </p>
      )}
      {alone.length > 0 && (
        <div className="grid gap-2">
          <p>{t('rotated.after.alone')}</p>
          <ul className="grid gap-1">
            {alone.map((space) => (
              <li key={space.spaceId} className="flex flex-wrap items-center gap-2">
                <Name>{space.name}</Name>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => setCopying({ spaceId: space.spaceId, name: space.name })}
                >
                  {t('rotated.after.copy')}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <FinishRotationDialog open={finishOpen} onClose={() => setFinishOpen(false)} />
      {copying && (
        <CopyAloneDialog
          spaceId={copying.spaceId}
          name={copying.name}
          made={made.get(copying.spaceId) ?? null}
          onMade={(into) => setMade((all) => new Map(all).set(copying.spaceId, into))}
          onClose={() => setCopying(null)}
        />
      )}
    </div>
  );
}

/**
 * Copy a space owned alone into a new space (protocol section 4.6, **A
 * space the person owns alone**): the new space first, shared with nobody,
 * then everything in the old one copied into it, with the copy's notes.
 */
function CopyAloneDialog({
  spaceId,
  name,
  made,
  onMade,
  onClose,
}: {
  spaceId: SpaceId;
  name: string;
  /** The new space made on an earlier try, if any. */
  made: { spaceId: SpaceId; name: string } | null;
  onMade: (into: { spaceId: SpaceId; name: string }) => void;
  onClose: () => void;
}) {
  const { t } = useT('settings');
  const ctx = useClient();
  const queryClient = useQueryClient();
  const [newName, setNewName] = useState(() => t('rotated.copy.name', { name }));
  const { busy, error, run } = useAction(sharingMessage);
  // Held open while the copy runs, so it is seen through.
  const { locked, hold } = useHoldOpen();
  const make = () =>
    run(async () => {
      const trimmed = newName.trim() || t('rotated.copy.name', { name });
      const created = await spaceOperations.createSpace(ctx, { name: trimmed });
      await queryClient.invalidateQueries({ queryKey: spacesQuery(ctx).queryKey });
      onMade({ spaceId: created, name: trimmed });
    });
  return (
    <Dialog open onOpenChange={(next) => !next && !busy && !locked && onClose()}>
      <DialogContent dialogClassName="sm:max-w-xl" locked={busy || locked}>
        <HoldOpen value={hold}>
          <DialogHeader>
            <DialogTitle>
              <Trans
                t={t}
                i18nKey="rotated.copy.title"
                components={{ name: <Name>{name}</Name> }}
              />
            </DialogTitle>
            <DialogDescription>{t('rotated.copy.description')}</DialogDescription>
          </DialogHeader>
          {made ? (
            <ConfirmCopy
              sourceSpaceId={spaceId}
              node={null}
              copy
              chosen={{
                spaceId: made.spaceId,
                spaceName: made.name,
                place: { parentId: null, path: [] },
              }}
              onDone={onClose}
            />
          ) : (
            <form
              className="grid gap-3 text-sm"
              onSubmit={(event) => {
                event.preventDefault();
                void make();
              }}
            >
              <label className="grid gap-1">
                <span className="font-bold">{t('rotated.copy.label')}</span>
                <input
                  className="rounded-control border border-input bg-background px-3 py-2"
                  value={newName}
                  onChange={(event) => setNewName(event.target.value)}
                />
              </label>
              <ErrorLine error={error} />
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
                  {t('row.cancel')}
                </Button>
                <Button type="submit" disabled={busy}>
                  {t('rotated.copy.make')}
                </Button>
              </div>
            </form>
          )}
        </HoldOpen>
      </DialogContent>
    </Dialog>
  );
}
