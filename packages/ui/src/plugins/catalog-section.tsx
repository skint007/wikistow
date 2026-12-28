import type { ClientContext } from '@wikistow/client';
import type { Device } from '@wikistow/plugin-sdk/manifest';
import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { memo, useDeferredValue, useEffect, useId, useMemo, useState } from 'react';
import { Trans } from 'react-i18next';
import { FormMessage } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Picker } from '@/components/ui/picker';
import { Switch } from '@/components/ui/switch';
import { meQuery } from '../api';
import { errorMessage } from '../errors';
import { useT } from '../i18n';
import { SettingsPage, useKeptInSettings } from '../settings/rows';
import { useVault } from '../vault/store';
import { AboutPlugin } from './about-plugin';
import { useAppPlugins } from './app-plugins';

import {
  catalogEntries,
  daysAgo,
  forOtherDevices,
  shownEntries,
  type CatalogEntry,
  type CatalogKind,
  type CatalogSort,
  type CatalogView,
} from './catalog-model';
import { CatalogConflicts } from './catalog-note';
import { useDevice } from './devices';
import { installedOf, standingOf, type Standing } from './installed';
import { StandingBadge } from './installed-parts';
import { catalogQuery, libraryQuery } from './library';
import { usePlugins } from './runtime';
import { day } from '../lib/format';

/** What the grid shows until the person chooses otherwise. */
const VIEW: CatalogView = { query: '', kind: 'all', here: false, sort: 'updated' };

const KINDS: readonly CatalogKind[] = ['all', 'theme', 'script', 'app'];

const SORTS: readonly CatalogSort[] = ['updated', 'name'];

const NOTE = 'text-sm text-muted-foreground';

/**
 * Settings' Catalog section (#794): the plugins the server took from the
 * public plugin catalog, as a grid of small cards, searched, narrowed by
 * kind and by the device in use, and sorted. A card opens the dialog that
 * describes its plugin (`AboutPlugin`), where it is installed from. Plugins
 * that people on this server uploaded aren't listed here. Which plugins
 * are installed is in the encrypted contacts record, so the grid shows only
 * while the vault is open.
 */
export function CatalogSection() {
  const { t } = useT('plugins');
  const vault = useVault();
  // Drawn again as the plugins that waited are listed.
  usePlugins();
  return (
    <SettingsPage id="catalog" wide>
      <p className={`-mt-2 px-1.5 ${NOTE}`}>{t('catalog.signed')}</p>
      {vault.status === 'unlocked' && vault.ctx.trust.byOwnOnly ? (
        // Which are installed isn't known, so none is offered (#1560).
        <p className={`px-1.5 ${NOTE}`}>{t('installed.waiting')}</p>
      ) : vault.status === 'unlocked' ? (
        <Catalog ctx={vault.ctx} />
      ) : (
        <p className={`px-1.5 ${NOTE}`}>{t('catalog.locked')}</p>
      )}
    </SettingsPage>
  );
}

function Catalog({ ctx }: { ctx: ClientContext }) {
  const { t } = useT('plugins');
  const { store: pluginStore, runtime: pluginRuntime } = useAppPlugins();
  const { data: library, error: listError } = useQuery(libraryQuery(ctx));
  const {
    data: catalog,
    isError: catalogUnknown,
    isFetching: asking,
    refetch: askAgain,
  } = useQuery(catalogQuery);
  const { data: me } = useQuery(meQuery);
  const { plugins: running, listed, unavailable, offHere } = usePlugins();
  // The runtime lists the library at unlock; if that failed, the library
  // shown here means the server answers again.
  useEffect(() => {
    if (library && !listed) void pluginRuntime.refresh();
  }, [library, listed, pluginRuntime]);
  // Kept while Settings stays open, so opening a plugin under Installed
  // and coming back finds the search as it was.
  const [view, setView] = useKeptInSettings('catalog', VIEW);
  const [open, setOpen] = useState<string | null>(null);
  const device = useDevice();
  const entries = useMemo(
    () => (library && catalog ? catalogEntries(library, catalog) : null),
    [library, catalog],
  );
  // The field shows each key at once; the grid follows as soon as it can.
  const query = useDeferredValue(view.query);
  const { kind, here, sort } = view;
  const { shown, counts } = useMemo(
    () => shownEntries(entries ?? [], { query, kind, here, sort }, device),
    [entries, query, kind, here, sort, device],
  );
  const known = { running, approvals: pluginStore.approvals(), catalog, unavailable, offHere };
  /** How a plugin the person installed stands, or null where they haven't. */
  const standing = ({ plugin }: CatalogEntry): Standing | null => {
    const installed = installedOf(plugin, known);
    return installed && standingOf(installed);
  };
  // Read here, not in a card, which is drawn again only when what it shows changes.
  const now = Date.now();
  const admin = me?.account.role === 'admin';

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
      {listError && <FormMessage>{errorMessage(listError)}</FormMessage>}
      {!catalog &&
        (catalogUnknown ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-1.5">
            <p className={NOTE}>{t('catalog.unknown')}</p>
            <Button size="sm" variant="outline" disabled={asking} onClick={() => void askAgain()}>
              {t('catalog.tryAgain')}
            </Button>
          </div>
        ) : (
          <p className={`px-1.5 ${NOTE}`}>{t('catalog.asking')}</p>
        ))}
      {admin && <CatalogConflicts catalog={catalog} />}
      {catalog && !library && !listError && (
        <p className={`px-1.5 ${NOTE}`}>{t('catalog.reading')}</p>
      )}
      {catalog && entries?.length === 0 && (
        <p className={`px-1.5 ${NOTE}`}>
          {catalog.following ? t('catalog.empty') : t('catalog.notFollowing')}
        </p>
      )}
      {catalog && entries && entries.length > 0 && (
        <>
          {!catalog.following && <p className={`px-1.5 ${NOTE}`}>{t('catalog.stopped')}</p>}
          <div className="grid gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <label className="relative min-w-44 flex-1">
                <Search
                  aria-hidden
                  className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                  strokeWidth={1.75}
                />
                <Input
                  type="search"
                  aria-label={t('catalog.search')}
                  placeholder={t('catalog.search')}
                  value={view.query}
                  onChange={(event) => setView({ ...view, query: event.target.value })}
                  className="rounded-control border-border bg-card pl-9 shadow-none dark:bg-card"
                />
              </label>
              <Picker
                label={t('catalog.sort')}
                className="w-auto bg-card"
                value={view.sort}
                options={SORTS.map((value) => ({ value, label: t(`catalog.sorts.${value}`) }))}
                onChange={(chosen) => setView({ ...view, sort: chosen })}
              />
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <div role="group" aria-label={t('catalog.kind')} className="flex flex-wrap gap-0.5">
                {KINDS.map((each) => (
                  <button
                    key={each}
                    type="button"
                    aria-pressed={view.kind === each}
                    onClick={() => setView({ ...view, kind: each })}
                    className="group inline-flex h-8 items-center gap-1.5 rounded-row px-2.5 text-sm font-bold whitespace-nowrap text-subtle-foreground outline-offset-[-2px] hover:tint active:tint-strong aria-pressed:bg-primary-soft aria-pressed:text-primary-ink aria-pressed:hover:bg-none aria-pressed:active:bg-none"
                  >
                    {t(`catalog.kinds.${each}`)}
                    <span className="rounded-full bg-muted px-[7px] text-xs leading-[18px] text-muted-foreground group-aria-pressed:bg-transparent group-aria-pressed:px-0 group-aria-pressed:text-primary-ink">
                      <span className="sr-only">, </span>
                      {counts[each]}
                    </span>
                  </button>
                ))}
              </div>
              <label className="flex items-center gap-2 text-sm">
                <Switch
                  checked={view.here}
                  onCheckedChange={(on) => setView({ ...view, here: on })}
                />
                {t(`catalog.worksHere.${device}`)}
              </label>
              <p role="status" className="ml-auto px-1 text-[13px] text-muted-foreground">
                {t('catalog.showing', { count: shown.length })}
              </p>
            </div>
          </div>
          {shown.length === 0 ? (
            <p className={`px-1.5 py-4 ${NOTE}`}>
              {view.here ? t(`catalog.noneHere.${device}`) : t('catalog.noMatch')}
            </p>
          ) : (
            <ul
              aria-label={t('catalog.list')}
              className="grid grid-cols-[repeat(auto-fill,minmax(min(14.75rem,100%),1fr))] gap-3"
            >
              {shown.map((entry) => (
                <CatalogCard
                  key={entry.plugin.id}
                  entry={entry}
                  standing={standing(entry)}
                  device={device}
                  updated={daysAgo(t, entry.updated, now)}
                  onOpen={setOpen}
                />
              ))}
            </ul>
          )}
        </>
      )}
      <AboutPlugin ctx={ctx} pluginId={open} onClose={() => setOpen(null)} />
    </div>
  );
}

/**
 * One catalog plugin as a small card: its name, with a badge when the
 * person installed it; who it is by; when this server received its newest
 * version; its description, cut off after four lines; and its kind, with
 * the devices it is for where it says it doesn't work on this one. The
 * whole card is one button, named by the plugin and described by the rest.
 */
const CatalogCard = memo(function CatalogCard({
  entry,
  standing,
  device,
  updated,
  onOpen,
}: {
  entry: CatalogEntry;
  standing: Standing | null;
  device: Device;
  /** How long ago this server received its newest version, as `daysAgo` says it. */
  updated: string;
  onOpen: (pluginId: string) => void;
}) {
  const { t } = useT('plugins');
  const name = useId();
  const rest = useId();
  const { manifest } = entry.newest;
  const elsewhere = forOtherDevices(t, manifest, device);
  return (
    <li className="grid">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-labelledby={name}
        aria-describedby={rest}
        onClick={(event) => {
          // Safari leaves a clicked button unfocused: the dialog gives the focus back to this one.
          event.currentTarget.focus({ preventScroll: true });
          onOpen(entry.plugin.id);
        }}
        className="flex min-h-[9.25rem] flex-col rounded-card border border-border bg-card px-4 pt-3.5 pb-[15px] text-left outline-ring hover:border-primary/60 focus-visible:outline-2 focus-visible:outline-offset-2 max-[899px]:min-h-0"
      >
        <span id={name} className="mb-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-[17px] leading-tight font-extrabold wrap-anywhere">
            {manifest.name}
          </span>
          {standing && (
            <>
              <span className="sr-only">, </span>
              <StandingBadge standing={standing} />
            </>
          )}
        </span>
        <span id={rest} className="flex flex-1 flex-col">
          <span className="text-[13px] wrap-anywhere text-muted-foreground">
            {entry.from.author && (
              <>
                {t('about.by', { name: entry.from.author.name })}
                <br />
              </>
            )}
            <Trans
              t={t}
              i18nKey="catalog.updated"
              components={{
                1: (
                  <time dateTime={entry.newest.uploadedAt} title={day(entry.updated)}>
                    {updated}
                  </time>
                ),
              }}
            />
          </span>
          {manifest.description && (
            <span className="mt-2 line-clamp-4 text-sm leading-snug wrap-anywhere">
              {manifest.description}
            </span>
          )}
          <span className="mt-auto pt-2 text-xs text-muted-foreground">
            {t(`levels.${entry.kind}.label`)}
            {elsewhere && ` · ${elsewhere}`}
          </span>
        </span>
      </button>
    </li>
  );
});
