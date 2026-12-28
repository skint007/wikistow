// The settings that follow the person's account to every device, as their
// favourites and where daily notes go (protocol section 8.6, **Account
// settings**), as the phone reads, changes and sends them: the client
// library's (`accountSettings`), through the phone's library, as it loads
// only once its crypto is ready. Not the name, look and email under You →
// Account (`account-settings.ts`), which the server reads.
import type { AccountSettingsNow, ClientContext } from '@wikistow/client';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { Connection } from './connection';
import type { PagesLibrary } from './pages';

type Tools = { ctx: ClientContext; library: Pick<PagesLibrary, 'accountSettings'> };

/**
 * The settings now, changes made here and not sent yet included. Make one
 * with `library.accountSettings(ctx).change(…)`, online or not.
 */
export function useSyncedSettings({ ctx, library }: Tools): AccountSettingsNow {
  const settings = library.accountSettings(ctx);
  return useSyncExternalStore(
    useCallback((listener) => settings.subscribe(listener), [settings]),
    () => settings.get(),
  );
}

/** Send the changes waiting on this phone while it is online and its session confirmed. */
export function useSendSyncedSettings(
  { ctx, library, connection }: Tools & { connection: Connection },
  confirmed: boolean,
) {
  const online = useSyncExternalStore(connection.subscribe, () => connection.get().online);
  useEffect(() => {
    if (online && confirmed) return library.accountSettings(ctx).sendWhile();
  }, [ctx, library, online, confirmed]);
}
