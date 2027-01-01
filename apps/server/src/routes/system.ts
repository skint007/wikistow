import { systemRoutes } from '@wikistow/contracts';
import { readSettings, setupOpen, type Database } from '@wikistow/server';
import type { Config } from '../config.ts';
import type { Routes } from '../http/mount.ts';

export function mountSystemRoutes(
  routes: Routes,
  {
    db,
    publicOrigin,
    identityRotation,
    limits,
  }: {
    db: Database;
    publicOrigin: string;
    identityRotation: boolean;
    limits: Config['limits'];
  },
): void {
  routes.public(systemRoutes.health, () => ({ status: 'ok' as const }));

  routes.public(systemRoutes.installation, async () => {
    const { installationId, publicRegistration, restoredAt, backupTakenAt } =
      await readSettings(db);
    const restore = restoredAt && {
      restoredAt: restoredAt.toISOString(),
      backupTakenAt: backupTakenAt?.toISOString() ?? null,
    };
    return {
      installationId,
      publicRegistration,
      setup: await setupOpen(db),
      origin: publicOrigin,
      restore,
      importBatches: true,
      identityRotation,
      now: new Date().toISOString(),
      maxUploadBytes: limits.uploadBytes,
    };
  });
}
