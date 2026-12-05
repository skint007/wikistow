import { searchOperations, type ClientContext } from '@wikistow/client';
import type { PluginScope } from '@wikistow/contracts';
import type { PageAccess } from '@wikistow/plugin-sdk';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { FormMessage } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import { Picker } from '@/components/ui/picker';
import { sharedWithMeQuery, spacesQuery, treeQuery } from '../data/queries';
import { i18n, useT } from '../i18n';
import { useVault } from '../vault/store';
import { accessPlaces, type AccessPlace } from './access-places';
import { useAppPlugins } from './app-plugins';
import { PaneCard } from './installed-parts';
import { usePlugins } from './runtime';
import type { PluginRef } from './store';

const message = (error: unknown) =>
  error instanceof Error ? error.message : i18n.t('pageAccess.failed', { ns: 'plugins' });

/** Every space and folder this person can choose for a plugin, by path. */
function usePlaces(ctx: ClientContext): AccessPlace[] {
  const { t } = useT('plugins');
  const { data: spaces = [] } = useQuery(spacesQuery(ctx));
  const { data: shared = [] } = useQuery(sharedWithMeQuery(ctx));
  const spaceIds = [
    ...new Set([...spaces.map((space) => space.id), ...shared.map((item) => item.share.spaceId)]),
  ];
  const trees = useQueries({ queries: spaceIds.map((spaceId) => treeQuery(ctx, spaceId)) });
  return accessPlaces(
    spaceIds.map((spaceId, at) => {
      const space = spaces.find((held) => held.id === spaceId);
      return {
        spaceId,
        top: space ? (searchOperations.nameOf(space.metadata) ?? t('pageAccess.unnamed')) : null,
        folders: (trees[at]?.data?.folders ?? []).map((f) => ({
          id: f.id,
          parentId: f.parentId,
          name: searchOperations.nameOf(f.metadata),
        })),
      };
    }),
  );
}

/**
 * Where one plugin may read or write, for the open account, in its pane
 * in Settings → Installed: each place it was given with **Remove**, then a
 * space or folder to add, with **Read** or **Read and write** where its
 * manifest asks for writing. `most` is the most its manifest asks for.
 */
export function PageAccessEditor({ plugin, most }: { plugin: PluginRef; most: PageAccess }) {
  const { t } = useT('plugins');
  const vault = useVault();
  usePlugins();
  return (
    <PaneCard title={t('pageAccess.title')}>
      {vault.status === 'unlocked' ? (
        <PageAccessList ctx={vault.ctx} plugin={plugin} most={most} />
      ) : (
        <p className="text-muted-foreground">{t('pageAccess.locked')}</p>
      )}
    </PaneCard>
  );
}

function PageAccessList({
  ctx,
  plugin,
  most,
}: {
  ctx: ClientContext;
  plugin: PluginRef;
  most: PageAccess;
}) {
  const { t } = useT('plugins');
  const { runtime: pluginRuntime } = useAppPlugins();
  const places = usePlaces(ctx);
  const scopes = pluginRuntime.access(plugin.id);
  const [place, setPlace] = useState<string | null>(null);
  const [access, setAccess] = useState<PluginScope['access']>('read');
  const [error, setError] = useState<string | null>(null);
  const save = (next: readonly PluginScope[]) =>
    pluginRuntime.setAccess(plugin, next).catch((failure: unknown) => setError(message(failure)));
  const labelOf = (scope: PluginScope) =>
    places.find((option) => option.spaceId === scope.spaceId && option.folderId === scope.folderId)
      ?.label ?? t('pageAccess.gone');
  const chosen = places.find((option) => option.value === place);
  return (
    <>
      {scopes.length === 0 ? (
        <p className="text-muted-foreground">{t('pageAccess.none')}</p>
      ) : (
        <ul className="grid gap-1.5" aria-label={t('pageAccess.title')}>
          {scopes.map((scope, at) => (
            <li
              key={`${scope.spaceId}:${scope.folderId}`}
              className="flex flex-wrap items-center gap-2"
            >
              <span className="min-w-40 flex-1 wrap-anywhere">
                {t(scope.access === 'write' ? 'pageAccess.lineWrite' : 'pageAccess.lineRead', {
                  place: labelOf(scope),
                })}
              </span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void save(scopes.filter((_, other) => other !== at))}
              >
                {t('pageAccess.remove')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Picker
          label={t('pageAccess.where')}
          className="w-auto min-w-48 flex-1"
          value={place}
          placeholder={t('pageAccess.choose')}
          options={places.map(({ value, label }) => ({ value, label }))}
          onChange={setPlace}
        />
        {most === 'write' && (
          <Picker
            label={t('pageAccess.access')}
            className="w-auto"
            value={access}
            options={[
              { value: 'read', label: t('pageAccess.read') },
              { value: 'write', label: t('pageAccess.write') },
            ]}
            onChange={setAccess}
          />
        )}
        <Button
          size="sm"
          disabled={!chosen}
          onClick={() => {
            if (!chosen) return;
            const scope: PluginScope = {
              spaceId: chosen.spaceId,
              folderId: chosen.folderId,
              access: most === 'write' ? access : 'read',
            };
            const others = scopes.filter(
              (other) => other.spaceId !== scope.spaceId || other.folderId !== scope.folderId,
            );
            void save([...others, scope]);
            setPlace(null);
          }}
        >
          {t('pageAccess.add')}
        </Button>
      </div>
      {error && <FormMessage>{error}</FormMessage>}
    </>
  );
}
