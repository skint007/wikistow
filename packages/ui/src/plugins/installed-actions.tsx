import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { FormMessage } from '@/components/layout/auth-card';
import { errorMessage } from '../errors';
import { useVault } from '../vault/store';
import { useAppPlugins } from './app-plugins';
import { catalogQuery, LIBRARY_KEY } from './library';
import { CatalogNote } from './library-settings';
import { Approval } from './plugin-settings';
import type { LibraryRequest } from './store';

/**
 * What changing an installed plugin needs, for the Installed list and a
 * plugin's pane alike: `act` runs a change, then shows the running plugins
 * afresh and asks for the library again, `said` is how it went, and `ask` opens the
 * approval dialog for a library version, to update to it or install it in
 * place of one that left the library.
 */
export function useInstalledActions() {
  const { store: pluginStore, runtime: pluginRuntime } = useAppPlugins();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [request, setRequest] = useState<LibraryRequest | null>(null);
  // A library version is the open account's to approve. Locked, the dialog
  // goes at once, and stays gone: it names a plugin the account installed.
  const unlocked = useVault().status === 'unlocked';
  useEffect(() => {
    if (!unlocked) setRequest(null);
  }, [unlocked]);

  /** Run a change. A string it returns is said. Resolves whether it went through. */
  const act = async (run: () => Promise<unknown>) => {
    setError(null);
    setNotice(null);
    let done = true;
    try {
      const said = await run();
      if (typeof said === 'string') setNotice(said);
    } catch (failure) {
      setError(errorMessage(failure));
      done = false;
    }
    // The running plugins first, which a switch or Reload shows at once. The
    // library is asked again beside it, not waited for: a server slow to
    // answer would hold up a change that is only this device's.
    void queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
    await pluginRuntime.refresh();
    return done;
  };

  return {
    act,
    ask: setRequest,
    said: (
      <>
        {error && <FormMessage>{error}</FormMessage>}
        {notice && <FormMessage tone="notice">{notice}</FormMessage>}
      </>
    ),
    dialog: (
      <LibraryApproval
        request={unlocked ? request : null}
        onDone={() => setRequest(null)}
        onApprove={(chosen) => act(() => pluginStore.approve(chosen)).then(() => {})}
      />
    ),
  };
}

export type InstalledActions = ReturnType<typeof useInstalledActions>;

/**
 * The approval dialog for a library version, saying where it comes from
 * as the Library does: for a plugin from the public plugin catalog its
 * author, who signed this version and its source, or that the server
 * hasn't said yet whether it is the catalog's.
 */
function LibraryApproval({
  request,
  onDone,
  onApprove,
}: {
  request: LibraryRequest | null;
  onDone: () => void;
  onApprove: (request: LibraryRequest) => Promise<void>;
}) {
  // Asked only once there is a version to approve, which a locked vault never has.
  const { data: catalog, isError } = useQuery({ ...catalogQuery, enabled: request !== null });
  const from = request && catalog?.plugins.find((plugin) => plugin.id === request.id);
  return (
    <Approval candidate={request} onDone={onDone} onApprove={onApprove}>
      {request && from && <CatalogNote plugin={from} hash={request.hash} />}
      {request && !catalog && (
        <p className="text-sm text-muted-foreground">
          {isError
            ? 'This server couldn’t say whether it comes from the public plugin catalog.'
            : 'Checking whether it comes from the public plugin catalog…'}
        </p>
      )}
    </Approval>
  );
}
