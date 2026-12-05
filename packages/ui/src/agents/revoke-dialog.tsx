import type { IdentityId, ShareId, SpaceId } from '@wikistow/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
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
import { revokeAgent } from '../commands/agent-commands';
import { requirementsHere } from '../commands/ui-commands';
import { refreshAccess, treeQuery } from '../data/queries';
import { shareNameById } from '../sharing/names';
import { useOwnerStanding } from '../sharing/owner-standing';
import { ErrorLine, HoldOpen, useAction, useHoldOpen } from '@/components/use-action';
import { useT } from '../i18n';
import { useClient } from '../vault/store';
import { agentMessage } from './messages';

type ShareRef = { spaceId: SpaceId; shareId: ShareId };

/**
 * Revoke an agent (protocol section 9.7), saying what it means first: its
 * token ends now, but keys it already holds stay with it. Afterwards, each
 * share it could read is listed: one in a space this person owns can get
 * new keys at once (`onRotate`); the owners of any other are offered it.
 */
export function RevokeDialog({
  agent,
  paused = false,
  rotated,
  onClose,
  onRotate,
}: {
  agent: { agentId: IdentityId; name: string; shares: readonly ShareRef[] } | null;
  /** Hidden for now, keeping where it was, while a share gets new keys. */
  paused?: boolean;
  /** Shares given new keys since it opened. */
  rotated: ReadonlySet<string>;
  onClose: () => void;
  onRotate: (share: ShareRef) => void;
}) {
  const ctx = useClient();
  const queryClient = useQueryClient();
  const { locked, hold } = useHoldOpen();
  const [revoked, setRevoked] = useState(false);
  const close = () => {
    setRevoked(false);
    onClose();
  };
  return (
    <Dialog
      open={agent !== null && !paused}
      // Pausing closes the native dialog too, which isn't the person closing it.
      onOpenChange={(open) => !open && !paused && close()}
    >
      <DialogContent dialogClassName="sm:max-w-lg" locked={locked}>
        <HoldOpen value={hold}>
          {agent && (
            <RevokeBody
              agent={agent}
              revoked={revoked}
              onRevoke={async () => {
                await runCommand(
                  revokeAgent,
                  { agentId: agent.agentId },
                  { satisfies: requirementsHere(), ctx },
                );
                setRevoked(true);
                await refreshAccess(queryClient, ctx);
              }}
              rotated={rotated}
              onClose={close}
              onRotate={onRotate}
            />
          )}
        </HoldOpen>
      </DialogContent>
    </Dialog>
  );
}

function RevokeBody({
  agent,
  revoked,
  rotated,
  onRevoke,
  onClose,
  onRotate,
}: {
  agent: { name: string; shares: readonly ShareRef[] };
  revoked: boolean;
  rotated: ReadonlySet<string>;
  onRevoke: () => Promise<void>;
  onClose: () => void;
  onRotate: (share: ShareRef) => void;
}) {
  const { t } = useT('settings');
  const { busy, error, run } = useAction(agentMessage);
  return (
    <div className="grid gap-4">
      <DialogHeader>
        <DialogTitle>
          <Trans
            t={t}
            i18nKey={revoked ? 'agents.revoke.revokedTitle' : 'agents.revoke.title'}
            components={{ name: <Name>{agent.name}</Name> }}
          />
        </DialogTitle>
        <DialogDescription>
          {revoked ? t('agents.revoke.revokedNote') : t('agents.revoke.note')}
        </DialogDescription>
      </DialogHeader>
      {agent.shares.length > 0 && (
        <section aria-label={t('agents.revoke.folders')} className="grid gap-2 text-sm">
          <p>{revoked ? t('agents.revoke.keysAfter') : t('agents.revoke.keysBefore')}</p>
          <ul className="grid gap-1">
            {agent.shares.map((share) => (
              <ShareRow
                key={share.shareId}
                share={share}
                revoked={revoked}
                rotated={rotated.has(share.shareId)}
                onRotate={() => onRotate(share)}
              />
            ))}
          </ul>
        </section>
      )}
      <ErrorLine error={error} />
      {busy && (
        <p role="status" className="text-sm font-bold">
          {t('agents.revoke.revoking')}
        </p>
      )}
      <DialogFooter>
        {revoked ? (
          <Button autoFocus onClick={onClose}>
            {t('agents.revoke.done')}
          </Button>
        ) : (
          <>
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              {t('row.cancel')}
            </Button>
            <Button variant="destructive" disabled={busy} onClick={() => void run(onRevoke)}>
              {t('agents.card.revoke')}
            </Button>
          </>
        )}
      </DialogFooter>
    </div>
  );
}

/** A share the agent could read: rotate it here if this person may, else its owners will be asked. */
function ShareRow({
  share,
  revoked,
  rotated,
  onRotate,
}: {
  share: ShareRef;
  revoked: boolean;
  rotated: boolean;
  onRotate: () => void;
}) {
  const { t } = useT('settings');
  const ctx = useClient();
  const { data: tree } = useQuery(treeQuery(ctx, share.spaceId));
  const standing = useOwnerStanding(share.spaceId);
  const note = (text: string) => <span className="text-xs text-muted-foreground">{text}</span>;
  return (
    <li className="flex flex-wrap items-center gap-2 rounded-row bg-muted px-3 py-1.5">
      <span className="min-w-0 flex-1 truncate font-bold">
        <Name>{shareNameById(tree, share.shareId)}</Name>
      </span>
      {rotated
        ? note(t('agents.revoke.rotated'))
        : standing === 'owner'
          ? revoked && (
              <Button size="xs" variant="outline" onClick={onRotate}>
                {t('agents.card.rotate')}
              </Button>
            )
          : standing === 'unconfirmed'
            ? note(t('agents.revoke.unconfirmed'))
            : standing === 'checking'
              ? null
              : note(t('agents.revoke.owners'))}
    </li>
  );
}
