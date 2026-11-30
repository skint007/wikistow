import { searchOperations, type ClientContext } from '@wikistow/client';
import type { PluginScope } from '@wikistow/contracts';
import type { PageAccess } from '@wikistow/plugin-sdk';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { FormMessage } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import { Picker } from '@/components/ui/picker';
import { sharedWithMeQuery, spacesQuery, treeQuery } from '../data/queries';
import { useVault } from '../vault/store';
import { useAppPlugins } from './app-plugins';
import { PaneCard } from './installed-parts';
import { usePlugins } from './runtime';
import type { PluginRef } from './store';

const message = (error: unknown) =>
  error instanceof Error ? error.message : 'Something went wrong.';

type Place = { value: string; label: string; spaceId: string; folderId: string | null };

/** Every space and folder this person can choose for a plugin, by path. */
function usePlaces(ctx: ClientContext): Place[] {
  const { data: spaces = [] } = useQuery(spacesQuery(ctx));
  const { data: shared = [] } = useQuery(sharedWithMeQuery(ctx));
  const spaceIds = [
    ...new Set([...spaces.map((space) => space.id), ...shared.map((item) => item.share.spaceId)]),
  ];
  const trees = useQueries({ queries: spaceIds.map((spaceId) => treeQuery(ctx, spaceId)) });
  return spaceIds.flatMap((spaceId, at) => {
    const space = spaces.find((held) => held.id === spaceId);
    const top = space ? (searchOperations.nameOf(space.metadata) ?? 'Unnamed space') : null;
    const folders = trees[at]?.data?.folders ?? [];
    const byId = new Map<string, (typeof folders)[number]>(
      folders.map((folder) => [folder.id, folder]),
    );
    const path = (id: string) => {
      const names: string[] = [];
      for (let at: string | null = id; at !== null; at = byId.get(at)?.parentId ?? null) {
        names.unshift(searchOperations.nameOf(byId.get(at)?.metadata ?? null) ?? 'Unnamed');
        if (names.length > 50) break;
      }
      return [...(top ? [top] : []), ...names].join(' / ');
    };
    return [
      ...(top
        ? [{ value: `${spaceId}:`, label: `${top} (whole space)`, spaceId, folderId: null }]
        : []),
      ...folders.map((folder) => ({
        value: `${spaceId}:${folder.id}`,
        label: path(folder.id),
        spaceId,
        folderId: folder.id,
      })),
    ];
  });
}

/**
 * Where one plugin may read or write, for the open account, in its pane
 * in Settings → Installed: each place it was given with **Remove**, then a
 * space or folder to add, with **Read** or **Read and write** where its
 * manifest asks for writing. `most` is the most its manifest asks for.
 */
export function PageAccessEditor({ plugin, most }: { plugin: PluginRef; most: PageAccess }) {
  const vault = useVault();
  usePlugins();
  return (
    <PaneCard title="Page access">
      {vault.status === 'unlocked' ? (
        <PageAccessList ctx={vault.ctx} plugin={plugin} most={most} />
      ) : (
        <p className="text-muted-foreground">Unlock your vault to choose its pages.</p>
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
      ?.label ?? 'A place you can no longer open';
  const chosen = places.find((option) => option.value === place);
  return (
    <>
      {scopes.length === 0 ? (
        <p className="text-muted-foreground">No pages yet.</p>
      ) : (
        <ul className="grid gap-1.5" aria-label="Page access">
          {scopes.map((scope, at) => (
            <li
              key={`${scope.spaceId}:${scope.folderId}`}
              className="flex flex-wrap items-center gap-2"
            >
              <span className="min-w-40 flex-1 wrap-anywhere">
                {labelOf(scope)}: {scope.access === 'write' ? 'read and write' : 'read'}
              </span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void save(scopes.filter((_, other) => other !== at))}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Picker
          label="Where"
          className="w-auto min-w-48 flex-1"
          value={place}
          placeholder="Choose a space or folder"
          options={places.map(({ value, label }) => ({ value, label }))}
          onChange={setPlace}
        />
        {most === 'write' && (
          <Picker
            label="Access"
            className="w-auto"
            value={access}
            options={[
              { value: 'read', label: 'Read' },
              { value: 'write', label: 'Read and write' },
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
          Add
        </Button>
      </div>
      {error && <FormMessage>{error}</FormMessage>}
    </>
  );
}
