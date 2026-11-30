import { pluginRoutes } from '@wikistow/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { api } from '../api';
import {
  CATALOG_READ_MS,
  catalogQuery,
  readCatalogInfo,
  type LibraryPlugin,
  type LibraryVersion,
} from './library';

/** What removing from the library takes away: a whole plugin, or one version. */
type Removal = {
  plugin: LibraryPlugin;
  version: LibraryVersion | null;
  /** From the public plugin catalog: removed from this server only. */
  catalog: boolean;
  /** The removal attempt that opened it (`confirm`). */
  attempt: number;
};

/**
 * Removing a plugin, or one version of it, from the server's library, for
 * everyone: `confirm` asks whether the plugin is the catalog's afresh, then
 * shows `dialog`, the confirmation, which says what removing it does.
 * `act` runs the removal and shows the library afresh; `say` shows why
 * nothing was removed, or with null takes back what was said. `drop` gives
 * up a check under way and any confirmation open, as when the place that
 * asked goes from the screen.
 */
export function useLibraryRemoval({
  act,
  say,
}: {
  act: (run: () => Promise<unknown>) => Promise<void>;
  say: (error: string | null) => void;
}): {
  confirm: (plugin: LibraryPlugin, version: LibraryVersion | null) => Promise<void>;
  drop: () => void;
  /** Whether the confirmation shows. */
  open: boolean;
  dialog: ReactNode;
} {
  const queryClient = useQueryClient();
  const [removal, setRemoval] = useState<Removal | null>(null);
  const attempts = useRef(0);
  /** The removal attempt under way, from its check to its confirmation's end, or null. */
  const owner = useRef<number | null>(null);

  /**
   * Ask whether `plugin` is the catalog's afresh, then confirm its removal:
   * what removing does hangs on it, as a catalog plugin removed here isn't
   * taken from the catalog again, and a cached answer may predate it.
   */
  const confirm = async (plugin: LibraryPlugin, version: LibraryVersion | null) => {
    // One removal at a time, from its check to its confirmation's end: a
    // click meanwhile isn't taken, so the confirmation shown is always for
    // the plugin it was opened for.
    if (owner.current !== null) return;
    // `drop` moves this on, and the answer is dropped.
    const attempt = ++attempts.current;
    owner.current = attempt;
    /** Let the next removal start, if this one still holds the way. */
    const release = () => {
      if (owner.current === attempt) owner.current = null;
    };
    say(null);
    try {
      // A request of its own: one already on its way may predate the import.
      // Within a deadline of its own, which covers reading the answer too,
      // so one that stalls frees the way rather than holding it.
      // Aborting gives the request up, body and connection with it. Longer
      // than the API's own wait for an answer to start (READ_MS), so this
      // only ever gives up on one that began and stalled.
      const fresh = await readCatalogInfo(AbortSignal.timeout(CATALOG_READ_MS));
      if (attempt !== attempts.current) {
        // Moved on from: nothing opens, and another may start.
        release();
        return;
      }
      queryClient.setQueryData(catalogQuery.queryKey, fresh);
      // Held until this confirmation is dismissed or its removal finishes.
      setRemoval({
        plugin,
        version,
        catalog: fresh.plugins.some((each) => each.id === plugin.id),
        attempt,
      });
    } catch {
      release();
      if (attempt !== attempts.current) return;
      say(
        'This server couldn’t say whether it comes from the public plugin catalog, so nothing was removed. Try again.',
      );
    }
  };
  /** The confirmation `closed` is over: the next removal may start. */
  const over = (closed: Removal) => {
    if (owner.current === closed.attempt) owner.current = null;
    setRemoval((open) => (open === closed ? null : open));
  };
  const drop = useCallback(() => {
    attempts.current += 1;
    owner.current = null;
    setRemoval(null);
  }, []);

  return {
    confirm,
    drop,
    open: removal !== null,
    dialog: (
      <RemoveFromLibrary
        removal={removal}
        onCancel={over}
        // Only the confirmation whose removal finished closes, not a newer one.
        onDone={over}
        onRemove={({ plugin, version }) =>
          act(async () => {
            const params = { pluginId: plugin.id };
            if (version) {
              await api.call(pluginRoutes.removeVersion, {
                params: { ...params, hash: version.hash },
              });
            } else await api.call(pluginRoutes.removePlugin, { params });
          })
        }
      />
    ),
  };
}

/** Confirm removing a plugin, or one version, from the library: for everyone, not only here. */
function RemoveFromLibrary({
  removal,
  onCancel,
  onDone,
  onRemove,
}: {
  removal: Removal | null;
  /** The confirmation `closed` was dismissed. */
  onCancel: (closed: Removal) => void;
  /** The removal `closed` asked for finished. */
  onDone: (closed: Removal) => void;
  onRemove: (removal: Removal) => Promise<void>;
}) {
  const name = removal?.plugin.versions[0]?.manifest.name;
  return (
    <Dialog open={removal !== null} onOpenChange={(open) => !open && removal && onCancel(removal)}>
      {removal && (
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {removal.version
                ? `Remove version ${removal.version.manifest.version} of ${name}?`
                : removal.catalog
                  ? `Remove ${name} from this server?`
                  : `Remove ${name} from the library?`}
            </DialogTitle>
            <DialogDescription>
              Its files are deleted from the server for everyone. Browsers that installed it stop
              loading it; desktop apps keep their copy. Pages keep its blocks.
              {removal.catalog &&
                ' The public plugin catalog keeps it, but this server won’t take it from the catalog again.'}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => onCancel(removal)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => void onRemove(removal).then(() => onDone(removal))}
            >
              Remove
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}
