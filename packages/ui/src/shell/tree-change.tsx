import { ApiError } from '@wikistow/client/api';
import { useCallback, useState, type ReactNode } from 'react';
import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useAction } from '@/components/use-action';
import { useT } from '../i18n';
import { errorMessage } from '../errors';

const isStale = (error: unknown) => error instanceof ApiError && error.code === 'stale-head';

/**
 * Run a change to a space's or folder's name and look, read from the tree.
 * Someone else changing it meanwhile refuses the change (`stale-head`),
 * which `stale` says. Then `reload` shows what they made it, to choose
 * again from: the refusal shows, and the dialog may close, at once, but
 * `busy` lasts until it has reloaded, so a save is based on what it shows.
 * Otherwise as `useAction`.
 */
export function useTreeChange({
  stale,
  reload,
}: {
  stale: string;
  reload: () => Promise<unknown>;
}) {
  const action = useAction(
    useCallback((caught: unknown) => (isStale(caught) ? stale : errorMessage(caught)), [stale]),
  );
  const [reloading, setReloading] = useState(false);
  const { run: runAction } = action;
  const run = useCallback(
    async (change: () => Promise<void>) => {
      let refused = false;
      const done = await runAction(async () => {
        try {
          await change();
        } catch (caught) {
          refused = isStale(caught);
          throw caught;
        }
      });
      if (refused) {
        setReloading(true);
        try {
          await reload();
        } finally {
          setReloading(false);
        }
      }
      return done;
    },
    [runAction, reload],
  );
  return { ...action, busy: action.busy || reloading, run };
}

/**
 * What a dialog changing a space or folder (`what`) shows when this app
 * can't open it (`kind` of its opened metadata): saved by a newer version
 * of WikiStow, or unreadable (`unreadable`).
 */
export function CantChange({
  title,
  what,
  kind,
  unreadable,
}: {
  title: ReactNode;
  what: 'space' | 'folder';
  kind: string | undefined;
  unreadable: string;
}) {
  const { t } = useT('shell');
  return (
    <DialogHeader>
      <DialogTitle>{title}</DialogTitle>
      <DialogDescription>
        {kind === 'newer-format'
          ? t(what === 'space' ? 'treeChange.newerSpace' : 'treeChange.newerFolder')
          : unreadable}
      </DialogDescription>
    </DialogHeader>
  );
}
