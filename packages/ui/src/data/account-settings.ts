import {
  accountSettings,
  type AccountSettingsChange,
  type AccountSettingsNow,
  type ClientContext,
} from '@wikistow/client';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { desktop } from '../desktop';
import { connection, useConnection } from './connection';
import { persist } from './offline-changes';

// The settings that follow the person's account to every device, as their
// favourites and where daily notes go (protocol section 8.6, **Account
// settings**), as the web and the desktop app read, change and send them.

/** The settings now, changes made here and not sent yet included. */
export function useAccountSettings(ctx: ClientContext): AccountSettingsNow {
  const settings = accountSettings(ctx);
  return useSyncExternalStore(
    useCallback((listener) => settings.subscribe(listener), [settings]),
    () => settings.get(),
  );
}

/**
 * Make `change`, online or not: resolved, it shows, and is sent when the
 * server answers. Fails with nothing changed: `FavouritesFull`, or this
 * device couldn't keep it.
 */
export async function changeAccountSettings(
  ctx: ClientContext,
  change: AccountSettingsChange,
): Promise<void> {
  if (!connection.get().online) persist();
  await accountSettings(ctx).change(change);
}

// How tabs tell each other that what waits on this device changed: nothing but that.
const CHANNEL = 'wikistow-account-settings';

/**
 * While the vault is open: follow the changes the browser's other tabs make,
 * and send those waiting while the app is online and its session confirmed.
 */
export function useSendAccountSettings(ctx: ClientContext | null, confirmed: boolean) {
  const { online } = useConnection();
  useEffect(() => {
    if (!ctx || desktop || typeof BroadcastChannel === 'undefined') return;
    const settings = accountSettings(ctx);
    const channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = () => void settings.heard();
    const stop = settings.onKept(() => channel.postMessage(null));
    return () => {
      stop();
      channel.close();
    };
  }, [ctx]);
  useEffect(() => {
    if (ctx && online && confirmed) return accountSettings(ctx).sendWhile();
  }, [ctx, online, confirmed]);
}
