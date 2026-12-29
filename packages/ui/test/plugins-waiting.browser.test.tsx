import type { ClientContext, UnlockedVault } from '@wikistow/client';
import {
  installedPlugin,
  libraryInstall,
  type DesktopBridge,
  type LibraryApproval,
} from '@wikistow/contracts';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { approvalOf, hashOf, manifestOf } from './plugin-given.ts';

// The library plugins while the contacts record a session opened offline
// goes by is out of date (#1560): one may have been turned off, removed or
// given fewer pages since, so none runs till the session is confirmed.

const main = {
  /** What main was asked to match its copies to: it deletes those not named. */
  synced: [] as LibraryApproval[][],
  offHere: ['shelf'] as readonly string[],
};
window.wikistowDesktop = {
  plugins: async () => ({
    safeMode: false,
    plugins: [
      installedPlugin({
        manifest: manifestOf('mine'),
        key: 'folder',
        development: null,
        library: false,
        enabled: true,
      }),
    ],
  }),
  pluginAccess: async () => ({}),
  pluginSettings: async () => ({}),
  pluginsOffHere: async () => main.offHere,
  setPluginsOffHere: async (_account: string, ids: string[]) => void (main.offHere = ids),
  libraryPlugins: async (approved: LibraryApproval[]) => {
    main.synced.push(approved);
    return {
      plugins: approved.map(({ id, hash, enabled }) =>
        libraryInstall(manifestOf(id), hash, enabled),
      ),
      problems: {},
    };
  },
} as unknown as DesktopBridge;

const { generateIdentity, IdentityId, InstallationId, newContactsPayloads, TrustStore } =
  await import('@wikistow/client');
const { startAppPlugins } = await import('../src/plugins/app-plugins.ts');
const { browserStore, uploadAndInstall } = await import('../src/plugins/library.ts');
const { vaultStore } = await import('../src/vault/store.ts');

const vault = {
  accountId: 'account',
  identity: generateIdentity({ kind: 'human', id: IdentityId.parse('me') }),
  retired: [],
  vaultKey: new Uint8Array(32),
} as unknown as UnlockedVault;

const recordOf = (approvals: ReturnType<typeof approvalOf>[]) => {
  const payloads = newContactsPayloads();
  payloads.private.extensions = { 'wikistow.plugins': { plugins: approvals } } as never;
  return { mark: null, payloads };
};

/** A session opened offline by the record kept here: `tally` and `dusk` on, `shelf` not approved yet. */
function outdated() {
  const trust = new TrustStore(InstallationId.parse('test'));
  trust.goByOwn([]);
  const ctx = {
    trust,
    keyring: { wipe() {} },
    revisions: { close() {} },
    spaces: new Map(),
    contacts: { book: recordOf([approvalOf('tally', 'a'), approvalOf('dusk', 'b')]), pending: [] },
  } as unknown as ClientContext;
  // As `confirmSession`: a store by the record served, then whoever listens is told.
  const confirm = (approvals: ReturnType<typeof approvalOf>[]) => {
    ctx.contacts.book = recordOf(approvals) as never;
    const next = new TrustStore(InstallationId.parse('test'));
    next.carryOver(ctx.trust);
    ctx.trust = next;
    next.narrow();
  };
  return { ctx, confirm };
}

beforeEach(() => {
  main.synced = [];
  main.offHere = ['shelf'];
});
afterEach(() => vi.unstubAllGlobals());

it('runs none on the desktop, and lets go of nothing, till the session is confirmed', async () => {
  const { ctx, confirm } = outdated();
  const { runtime, store } = startAppPlugins(new QueryClient());
  const running = () =>
    runtime
      .get()
      .plugins.filter(({ plugin }) => plugin.enabled)
      .map(({ plugin }) => plugin.manifest.id);
  await expect.poll(running).toEqual(['mine']);
  vaultStore.unlock(ctx, vault);
  await runtime.refresh();
  // This computer's own install stays: it is approved in the computer's own file.
  expect(running()).toEqual(['mine']);
  expect(main.synced).toEqual([]);
  expect(main.offHere).toEqual(['shelf']);
  // Nor does it say what is installed, or install one, which may be already.
  expect(store.approvals()).toEqual([]);
  await expect(
    store.approve({ id: 'tally', hash: hashOf('d'), manifest: manifestOf('tally') } as never),
  ).rejects.toThrow('Plugins from the library wait');
  // Nor is one shared first, only to say then that it can't be installed.
  const sent = vi.fn(async () => Response.json({}));
  vi.stubGlobal('fetch', sent);
  const upload = { files: [], manifest: manifestOf('tally'), hash: hashOf('d') };
  await expect(
    uploadAndInstall(store, upload, { visibility: 'shared', chosen: false }),
  ).rejects.toThrow('Plugins from the library wait');
  expect(sent).not.toHaveBeenCalled();

  // Turned off elsewhere since: `tally`. Installed since, and off here: `shelf`.
  confirm([approvalOf('tally', 'a', false), approvalOf('dusk', 'b'), approvalOf('shelf', 'c')]);
  await expect.poll(running).toEqual(['mine', 'dusk']);
  expect(store.approvals()).toHaveLength(3);
  expect(main.synced).toEqual([
    [
      { id: 'tally', hash: hashOf('a'), enabled: false },
      { id: 'dusk', hash: hashOf('b'), enabled: true },
      { id: 'shelf', hash: hashOf('c'), enabled: false },
    ],
  ]);
  expect(main.offHere).toEqual(['shelf']);
});

it('runs none in a browser either, though the server answers before the session is confirmed', async () => {
  const { ctx } = outdated();
  const asked = vi.fn(async () => Response.json({ plugins: [] }));
  vi.stubGlobal('fetch', asked);
  vaultStore.unlock(ctx, vault);
  const { plugins, access } = await browserStore().list();
  expect(plugins).toBeNull();
  expect(access).toEqual({});
  expect(asked).not.toHaveBeenCalled();
});
