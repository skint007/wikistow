import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { pluginOperations, type ClientContext } from '@wikistow/client';
import { useId, type ReactNode, type Ref } from 'react';
import { cn } from '@/lib/utils';
import { useT } from '../i18n';
import { installedEntries, needsAttention } from '../plugins/installed';
import { catalogQuery, libraryQuery } from '../plugins/library';
import { usePlugins } from '../plugins/runtime';
import { useVault } from '../vault/store';
import { SECTION_GROUPS, type SectionId } from './sections';
import { useShownSettings } from './shown';
import { useSettingsText } from './text';
import { SettingsSearch } from './settings-search';

const LINK =
  'flex min-h-[34px] items-center gap-2.5 rounded-row px-2.5 py-1 text-[14.5px] font-semibold text-subtle-foreground outline-offset-[-2px] hover:tint active:tint-strong max-[899px]:min-h-11 aria-[current=page]:bg-primary-soft aria-[current=page]:font-bold aria-[current=page]:text-primary-ink aria-[current=page]:hover:bg-none aria-[current=page]:active:bg-none';

/**
 * Settings' sidebar: a search box (`SettingsSearch`), then every section,
 * under You, This app and Plugins, in a card. The section shown is marked
 * as the current page. Typing in the box replaces the sections with what
 * it finds. On a phone the list is a screen of its own
 * (`routes/_app/settings/route.tsx`).
 */
export function SettingsNav({
  current,
  ref,
  className,
}: {
  /** The section the pane shows, or null where the list is all there is. */
  current: SectionId | null;
  ref?: Ref<HTMLElement>;
  className?: string;
}) {
  const { t } = useT('settings');
  const sections = useShownSettings();
  const text = useSettingsText();
  return (
    <nav
      ref={ref}
      aria-label={t('nav.title')}
      className={cn(
        'grid content-start rounded-card bg-card px-2.5 pt-4 pb-3 shadow-card min-[900px]:overflow-y-auto',
        className,
      )}
    >
      <h1 className="px-2 text-[22px] leading-tight font-extrabold">{t('nav.title')}</h1>
      <SettingsSearch>
        {SECTION_GROUPS.map((group) => (
          <SectionGroup key={group.id} title={text.group(group.id)}>
            {sections
              .filter((section) => section.group === group.id)
              .map((section) => (
                <li key={section.id}>
                  <Link
                    to={section.to}
                    data-section={section.id}
                    aria-current={section.id === current ? 'page' : undefined}
                    className={LINK}
                  >
                    <section.icon className="size-4 shrink-0" strokeWidth={1.75} />
                    <span className="min-w-0 flex-1 truncate">{section.title}</span>
                    {section.id === 'installed' && <InstalledCount />}
                    {(section.id === 'catalog' || section.id === 'this-server') && (
                      <LibraryCount of={section.id} />
                    )}
                  </Link>
                </li>
              ))}
          </SectionGroup>
        ))}
      </SettingsSearch>
    </nav>
  );
}

function SectionGroup({ title, children }: { title: string; children: ReactNode }) {
  const heading = useId();
  return (
    <>
      <p
        id={heading}
        className="px-2.5 pt-4 pb-1 text-xs font-bold tracking-wide text-muted-foreground uppercase"
      >
        {title}
      </p>
      <ul aria-labelledby={heading} className="grid gap-0.5">
        {children}
      </ul>
    </>
  );
}

/** A count beside a section's name. Read after the name, set off by a comma. */
function Count({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-full bg-muted px-[7px] text-xs leading-[18px] font-bold text-muted-foreground">
      <span className="sr-only">, </span>
      {children}
    </span>
  );
}

/** What is installed, known only with the vault open: which library plugins are is encrypted. */
function InstalledCount() {
  const vault = useVault();
  return vault.status === 'unlocked' ? <InstalledCountOf ctx={vault.ctx} /> : null;
}

/**
 * How many plugins are installed, with a dot when one needs attention, by
 * the rule the Installed list marks its rows with (`needsAttention`), read
 * from what that list reads. Nothing until the plugins are listed.
 */
function InstalledCountOf({ ctx }: { ctx: ClientContext }) {
  const { t } = useT('settings');
  const { listed, plugins, unavailable, offHere } = usePlugins();
  const { data: library } = useQuery(libraryQuery(ctx));
  const { data: catalog } = useQuery(catalogQuery);
  // Nor while the choices kept here are out of date (`openApprovals`, #1560).
  if (!listed || ctx.trust.byOwnOnly) return null;
  const approvals = pluginOperations.listPluginApprovals(ctx);
  const entries = installedEntries({
    running: plugins,
    approvals,
    library,
    catalog,
    // Who sees a plugin changes nothing here.
    onlyMe: undefined,
    unavailable,
    offHere,
  });
  // One the library hasn't said what it is yet is installed all the same.
  const installed = new Set([
    ...entries.map((entry) => entry.ref.id),
    ...approvals.map((approval) => approval.id),
  ]).size;
  const troubled = new Set([
    ...entries.filter(needsAttention).map((entry) => entry.ref.id),
    // What the runtime couldn't load needs attention before the library has
    // said what it is, and where the library can't be asked.
    ...Object.keys(unavailable),
  ]).size;
  const attention = t('nav.attention', { count: troubled });
  return (
    <>
      {troubled > 0 && (
        <span title={attention} className="size-[7px] shrink-0 rounded-full bg-destructive">
          <span className="sr-only">, {attention}</span>
        </span>
      )}
      {installed > 0 && <Count>{installed}</Count>}
    </>
  );
}

/** A count of the server's library, known only with the vault open. */
function LibraryCount({ of }: { of: 'catalog' | 'this-server' }) {
  const vault = useVault();
  return vault.status === 'unlocked' ? <LibraryCountOf ctx={vault.ctx} of={of} /> : null;
}

/**
 * How many of the library's plugins are the public plugin catalog's, or
 * how many people on this server uploaded. Nothing until the server has
 * said both what the library holds and which of it is the catalog's, nor
 * once it could no longer say.
 */
function LibraryCountOf({ ctx, of }: { ctx: ClientContext; of: 'catalog' | 'this-server' }) {
  const { data: library } = useQuery(libraryQuery(ctx));
  const { data: catalog, isError: unknown } = useQuery(catalogQuery);
  // An answer from before its last asking failed may not place what the library lists now.
  if (!library || !catalog || unknown) return null;
  const catalogs = new Set(catalog.plugins.map((plugin) => plugin.id));
  const fromCatalog = library.filter((plugin) => catalogs.has(plugin.id)).length;
  const count = of === 'catalog' ? fromCatalog : library.length - fromCatalog;
  return count > 0 ? <Count>{count}</Count> : null;
}
