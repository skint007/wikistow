import type { PluginApproval } from '@wikistow/client';
import type { pluginRoutes } from '@wikistow/contracts';

// Plugins as tests give them. Loads none of the app, for a test that sets the desktop's bridge first.

type LibraryVersion = pluginRoutes.LibraryVersion;

/** A hash made of one hex digit. */
export const hashOf = (digit: string) => digit.repeat(64);

export const manifestOf = (id: string, more: Partial<LibraryVersion['manifest']> = {}) =>
  ({
    id,
    name: id,
    version: '1.0.0',
    api: 1,
    styles: [],
    themes: [],
    access: 'none',
    blocks: [],
    ...more,
  }) as LibraryVersion['manifest'];

export const approvalOf = (id: string, digit: string, enabled = true): PluginApproval => ({
  id,
  hash: hashOf(digit),
  enabled,
  ownParts: [],
  access: [],
  settings: {},
});
