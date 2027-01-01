import type { ClientContext } from '@wikistow/client';

/**
 * The vault version of a session on keys this device replaced: equal to
 * none, itself included, so `confirmSession` never confirms it, whatever
 * version the server serves. It locks once the server answers.
 */
export const NO_VERSION = NaN;

/**
 * Whether `ctx` opened, offline, with keys this device replaced (#1948).
 * Nothing signed with them is sent, also while the server answers again and
 * the session hasn't locked yet: changes wait in the queue, which is sealed
 * again under the new keys.
 */
export const onReplacedKeys = (ctx: Pick<ClientContext, 'unconfirmed'>): boolean =>
  Number.isNaN(ctx.unconfirmed?.vaultVersion);
