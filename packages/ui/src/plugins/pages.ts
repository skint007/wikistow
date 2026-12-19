import {
  pagesFor as sharedPagesFor,
  type EditingCaller,
  type HostPages,
} from '@wikistow/client/plugin-host';
import { pluginFailure, type ClientContext } from '@wikistow/client';
import { PluginError } from '@wikistow/plugin-sdk';
import { DraftConflict } from '../page/draft-session';
import { treeLabels } from '../shell/tree-order';
import { vaultStore } from '../vault/store';

// The page operations the web's plugins get (#1270): every app's
// (`@wikistow/client/plugin-host`), in this window's session, with its
// draft view's conflicts and the sidebar's names.

export {
  batchTurn,
  batchTurns,
  BATCH_INTERVAL_MS,
  changedFor,
  payloadChanges,
  readPage,
  readShown,
  saveOn,
  writeLimit,
  type Caller,
  type EditingCaller,
  type HostPages,
} from '@wikistow/client/plugin-host';

/** The open session, or `locked`. */
export function session(): ClientContext {
  const vault = vaultStore.get();
  if (vault.status !== 'unlocked') throw new PluginError('locked', 'The vault is locked');
  return vault.ctx;
}

/** A client failure as a plugin is told of it: a code and a short message, no detail. */
export function pluginError(error: unknown): PluginError {
  if (error instanceof DraftConflict) return new PluginError('conflict', error.message);
  return pluginFailure(error);
}

/** The page operations for one plugin, in this window's session. */
export const pagesFor = (caller: EditingCaller): HostPages =>
  sharedPagesFor(caller, { session, failure: pluginError, labels: treeLabels });
