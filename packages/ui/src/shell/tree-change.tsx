import { ApiError } from '@wikistow/client/api';
import { useCallback, type ReactNode } from 'react';
import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useAction } from '@/components/use-action';
import { errorMessage } from '../errors';

const isStale = (error: unknown) => error instanceof ApiError && error.code === 'stale-head';

/**
 * Run a change to a space's or folder's name and look, read from the tree.
 * Someone else changing it meanwhile refuses the change (`stale-head`):
 * then `reload` shows what they made it, to choose again from, and `stale`
 * says so. Otherwise as `useAction`.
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
  const { run: runAction } = action;
  const run = useCallback(
    (change: () => Promise<void>) =>
      runAction(async () => {
        try {
          await change();
        } catch (caught) {
          if (isStale(caught)) await reload();
          throw caught;
        }
      }),
    [runAction, reload],
  );
  return { ...action, run };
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
  return (
    <DialogHeader>
      <DialogTitle>{title}</DialogTitle>
      <DialogDescription>
        {kind === 'newer-format'
          ? `This ${what} was saved by a newer version of WikiStow. Update the app to change it.`
          : unreadable}
      </DialogDescription>
    </DialogHeader>
  );
}
