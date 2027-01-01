import { z } from 'zod';
import { InstallationId } from '../records/ids.ts';
import type { RouteDef } from '../route.ts';

export const health = {
  method: 'GET',
  path: '/api/health',
  response: z.object({ status: z.literal('ok') }),
} as const satisfies RouteDef;

/** Public facts about this installation that clients need before signing in. */
export const installation = {
  method: 'GET',
  path: '/api/installation',
  response: z.object({
    installationId: InstallationId,
    publicRegistration: z.boolean(),
    /**
     * True while the server has no accounts. The app then offers to create
     * the first one, its administrator (`createFirstAccount`). Missing from
     * servers older than it.
     */
    setup: z.boolean().optional(),
    /**
     * Where the server is reached, as clients outside the browser should
     * name it. Missing from servers older than the desktop app.
     */
    origin: z.url().optional(),
    /**
     * When an operator last restored a backup (`scripts/restore.sh`), and
     * when that backup was taken, if known; null if never. Clients take what
     * a server serves after a restore they haven't seen as their new
     * starting point, not as a rollback (`unseenRestore`). Missing from
     * servers older than it.
     */
    restore: z
      .object({ restoredAt: z.iso.datetime(), backupTakenAt: z.iso.datetime().nullable() })
      .nullable()
      .optional(),
    /**
     * True when the server takes imports in batches (`importRoutes.batch`).
     * Missing from servers older than it, which an import then writes to a
     * request a change.
     */
    importBatches: z.boolean().optional(),
    /**
     * True when the server takes `identityRoutes.rotate`: on unless the
     * server sets `IDENTITY_ROTATION=off` (#327).
     * Missing from servers older than it, which never take it.
     */
    identityRotation: z.boolean().optional(),
    /**
     * The server's time as it answered, for what must not go by a device's
     * clock, which may be wrong by days (`UnreadCount`, #1613). Missing from
     * servers older than it.
     */
    now: z.iso.datetime().optional(),
    /**
     * The largest attachment the server takes, in bytes as it is stored, so
     * encrypted (`MAX_UPLOAD_MIB`). Apps refuse a larger one before they
     * encrypt and send it; the server refuses it all the same. Missing from
     * servers older than it, which only the upload itself tells.
     */
    maxUploadBytes: z.number().int().positive().optional(),
  }),
} as const satisfies RouteDef;
