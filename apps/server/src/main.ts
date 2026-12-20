import { serve } from '@hono/node-server';
import {
  connect,
  DatabaseLockedError,
  fileBlobStore,
  filePluginStore,
  followCatalog,
  listenForTreeChanges,
  lockDatabase,
  MIGRATIONS_DIR,
  rerenderCopies,
  sweepBlobs,
  sweepDrafts,
  sweepPasswordBudgets,
  sweepPluginDevelopment,
  sweepPlugins,
  sweepPublicLinks,
  sweepTrash,
  sweepLive,
} from '@wikistow/server';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { stdoutLog } from './http/logger.ts';
import { scheduleSweep } from './sweep.ts';

/** How long a connection may go without sending or taking a byte. */
const IDLE_TIMEOUT_MS = 60_000;

const config = loadConfig();
// Held for as long as the server runs, before anything touches the database,
// so a restore can't start under it, nor it under a restore. Losing it means
// a restore may have begun, so stop rather than serve on: whatever restarts
// the server takes it again first (see docs/operations.md). Migrations run
// under it too, as a restore between them and serving would bring back the
// backup's older schema.
const lock = await lockDatabase(config.databaseUrl, {
  onLost: () => {
    stdoutLog({ level: 'error', event: 'database-lock-lost' });
    process.exit(1);
  },
}).catch((error: unknown) => {
  if (!(error instanceof DatabaseLockedError)) throw error;
  stdoutLog({ level: 'error', event: 'database-locked', message: error.message });
  process.exit(1);
});
await lock.migrate(config.migrationsDir ?? MIGRATIONS_DIR);
stdoutLog({ level: 'info', event: 'migrated' });
const { db, close } = connect(config.databaseUrl);
const blobs = fileBlobStore(config.blobDir);
const { app, treeChanges, commentChanges, contactsChanges, live, renderer } = createApp({
  db,
  config,
  log: stdoutLog,
  blobs,
});
// Should the database go away, losing the lock above stops the server too.
const treeListener = await listenForTreeChanges(config.databaseUrl, treeChanges.changed, {
  onComment: commentChanges.changed,
  onContacts: contactsChanges.changed,
  onContactsMissed: contactsChanges.missed,
  onLive: (payload) => live.notified(payload),
});

// Each sweep on its own, so one failing doesn't stop the others: attachment
// data nothing uses, and publications into another space nobody finished
// (see sweepBlobs); library plugin files no version lists (see
// sweepPlugins), and development builds nobody reloaded for a week (see
// sweepPluginDevelopment); old draft checkpoints nothing needs (see sweepDrafts);
// password allowances that are full again (see sweepPasswordBudgets);
// public copies nobody finished, or whose sharer or uploader can no
// longer publish their page (see sweepPublicLinks), every 10 minutes; and
// whatever has been in the trash for 30 days (see sweepTrash); and live
// sessions everyone has left whose changes are saved, or that were kept
// for the draft retention, every 15 seconds, saying so only when one went
// (see sweepLive).
const sweeps = [
  scheduleSweep(stdoutLog, 'blob-sweep', () => sweepBlobs(db, blobs)),
  scheduleSweep(stdoutLog, 'plugin-sweep', async () => ({
    versions: await sweepPlugins(db, filePluginStore(config.blobDir)),
    development: await sweepPluginDevelopment(db),
  })),
  scheduleSweep(stdoutLog, 'draft-sweep', async () => ({
    drafts: await sweepDrafts(db, { retentionMs: config.draftRetentionMs }),
  })),
  scheduleSweep(stdoutLog, 'password-budget-sweep', async () => ({
    deleted: await sweepPasswordBudgets(db),
  })),
  scheduleSweep(stdoutLog, 'public-link-sweep', () => sweepPublicLinks(db), 10 * 60 * 1000),
  scheduleSweep(stdoutLog, 'trash-sweep', () => sweepTrash(db, blobs)),
  // The public plugin catalog, every hour, unless PLUGIN_CATALOG is off
  // (see followCatalog).
  ...(config.pluginCatalog
    ? [
        scheduleSweep(stdoutLog, 'plugin-catalog', () =>
          followCatalog(db, filePluginStore(config.blobDir), { url: config.pluginCatalog ?? '' }),
        ),
      ]
    : []),
  scheduleSweep(
    stdoutLog,
    'live-sweep',
    async () => ({ sessions: await sweepLive(db, { retentionMs: config.draftRetentionMs }) }),
    15_000,
    { quiet: true },
  ),
];

// Public copies a release's reader renders differently are rendered again,
// in the background; until then their pages say they are being updated.
rerenderCopies(db, renderer).then(
  (done) => stdoutLog({ level: 'info', event: 'public-rerender', ...done }),
  (error: unknown) =>
    stdoutLog({
      level: 'error',
      event: 'public-rerender-failed',
      name: error instanceof Error ? error.name : 'unknown',
    }),
);

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  stdoutLog({ level: 'info', event: 'listening', port: info.port });
});
// Close a connection that has sent and taken nothing for a minute, such as
// a client that stopped reading a large file, which would otherwise hold its
// socket forever. A quiet AI reply sends blank lines to stay inside it (see
// `routes.stream`).
server.setTimeout(IDLE_TIMEOUT_MS);

// Stop taking connections, end the tree change streams, let in-flight
// requests finish, then close the pool.
const shutdown = () => {
  for (const sweep of sweeps) clearInterval(sweep);
  server.close(() => {
    void Promise.all([close(), treeListener.close(), renderer.close()])
      .then(() => lock.release())
      .then(() => process.exit(0));
  });
  treeChanges.close();
  commentChanges.close();
  contactsChanges.close();
  live.close();
};
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
