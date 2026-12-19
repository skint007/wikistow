import type { ClientContext } from '@wikistow/client';
import { removable as mayRemove } from '@wikistow/client/plugin-manage';
import { MANIFEST_FILE } from '@wikistow/plugin-sdk/manifest';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Trans } from 'react-i18next';
import { FormMessage } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { aiStatusQuery } from '../ai/session';
import { meQuery } from '../api';
import { errorMessage } from '../errors';
import { useT } from '../i18n';
import { useNewDraft } from '../workshop/drafts';
import { useAppPlugins } from './app-plugins';
import { Approval } from './approval';
import { daysAgo } from './catalog-model';
import { CatalogNote } from './catalog-note';
import { installedOf, libraryFrom, paneSearch, standingOf } from './installed';
import { StandingBadge } from './installed-parts';
import {
  catalogQuery,
  LIBRARY_KEY,
  LIBRARY_LIST_KEY,
  libraryQuery,
  libraryRequest,
  privatePluginsQuery,
  type LibraryPlugin,
} from './library';
import { useLibraryRemoval } from './library-removal';
import { PluginFacts, PluginVersions } from './plugin-facts';
import { Readme, readmeOf } from './readme';
import { usePlugins } from './runtime';
import type { LibraryRequest } from './store';
import { ErrorLine } from '@/components/use-action';
import { day } from '../lib/format';

/**
 * The dialog that describes one plugin of the server's library (#794),
 * `pluginId`, or none while that is null: its name, who it is by, when it
 * was updated and its version; its kind, what it asks for, the devices it
 * works on and where it is from; its read me and its versions. Kind and
 * From show one short value each, with the longer text behind an info
 * button. It takes a plugin from the public plugin catalog or one people
 * on this server uploaded, and says which under From.
 *
 * Install… and Update… open the approval dialog, which shows the full
 * trust text before the person confirms. An installed plugin has Manage,
 * which opens it under Installed. Whoever may remove it from the library
 * can from here, and change it with the assistant where it carries its
 * source. A plugin that leaves the library closes it.
 *
 * Its facts are the ones an installed plugin's pane shows under About this
 * plugin (`PluginFacts`).
 */
export function AboutPlugin({
  ctx,
  pluginId,
  onClose,
}: {
  ctx: ClientContext;
  pluginId: string | null;
  onClose: () => void;
}) {
  const { data: library } = useQuery(libraryQuery(ctx));
  const plugin = pluginId === null ? null : (library?.find((each) => each.id === pluginId) ?? null);
  // Gone from the library, or the library can't be listed now: closed for
  // good, not until the plugin is listed again.
  const gone = pluginId !== null && plugin === null;
  useEffect(() => {
    if (gone) onClose();
  }, [gone, onClose]);
  return (
    <Dialog open={plugin !== null} onOpenChange={(open) => !open && onClose()}>
      {/* Kept while closed, so closing it gives the focus back to what opened it. */}
      {/* One column no wider than the dialog, whatever long word a plugin's text holds. */}
      <DialogContent
        dialogClassName="sm:max-w-2xl"
        className="grid grid-cols-[minmax(0,1fr)] gap-4 wrap-anywhere"
      >
        {plugin && <About key={plugin.id} plugin={plugin} />}
      </DialogContent>
    </Dialog>
  );
}

function About({ plugin }: { plugin: LibraryPlugin }) {
  const { t } = useT('plugins');
  const { store: pluginStore, runtime: pluginRuntime } = useAppPlugins();
  const queryClient = useQueryClient();
  const { data: catalog, isError: catalogUnknown } = useQuery(catalogQuery);
  // Which of the person's own plugins are Only me: nobody else's is theirs to ask about.
  const { data: onlyMe } = useQuery({ ...privatePluginsQuery, enabled: plugin.mine });
  const { data: me } = useQuery(meQuery);
  const { data: ai } = useQuery(aiStatusQuery);
  const { plugins: running, unavailable, offHere, safeMode } = usePlugins();
  const newDraft = useNewDraft();
  const navigate = useNavigate();
  const [request, setRequest] = useState<LibraryRequest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const main = useRef<HTMLElement>(null);

  /**
   * Run a change, then show the library and the runtime afresh. `shown` is
   * called once the plugins are listed afresh, before the library's other
   * queries, as its catalog details, and the runtime, which may take a while
   * to load what changed.
   */
  const act = async (run: () => Promise<unknown>, shown?: () => void) => {
    setError(null);
    newDraft.clear();
    try {
      await run();
    } catch (failure) {
      setError(errorMessage(failure));
    }
    await queryClient.invalidateQueries({ queryKey: LIBRARY_LIST_KEY });
    shown?.();
    await queryClient.invalidateQueries({
      queryKey: LIBRARY_KEY,
      predicate: ({ queryKey }) => queryKey[1] !== LIBRARY_LIST_KEY[1],
    });
    await pluginRuntime.refresh();
  };
  const removal = useLibraryRemoval({ act, say: setError });
  // A check still pending as the dialog goes is dropped.
  const dropRemoval = removal.drop;
  useEffect(() => dropRemoval, [dropRemoval]);

  // A dialog over this one takes the focus with it as it goes. The button
  // that opened it gets the focus back, or where that has gone too, as
  // Install… has once the plugin is installed, this dialog's main action.
  const opener = useRef<HTMLElement | null>(null);
  const over = request !== null || removal.open || newDraft.busy;
  useEffect(() => {
    if (over || document.activeElement !== document.body) return;
    const back = opener.current?.isConnected ? opener.current : main.current;
    back?.focus({ preventScroll: true });
  }, [over]);

  // Why a change failed, said under the head and brought into view: the
  // button pressed may be a read me's length below it.
  const failure = error ?? newDraft.error;
  const failed = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (failure) failed.current?.scrollIntoView({ block: 'nearest' });
  }, [failure]);

  const [newest] = plugin.versions;
  if (!newest) return null;
  const { manifest } = newest;
  const from = libraryFrom(plugin.id, plugin, catalog, onlyMe);
  const listed = from.kind === 'catalog' ? from.listed : null;
  // Until the app knows which plugins are the catalog's, a plugin not the
  // person's own is neither called an upload nor offered for removal.
  const known = from.kind !== 'library';
  const removable = mayRemove(plugin, from, me?.account.role === 'admin');
  const installed = installedOf(plugin, {
    running,
    approvals: pluginStore.approvals(),
    catalog,
    onlyMe,
    unavailable,
    offHere,
  });
  // What they installed, or null where its version is gone and no copy runs.
  const mine = installed?.plugin?.manifest ?? null;
  const pulled = installed?.pulled;
  const change = ai?.enabled && !safeMode && newest.files.includes(`source/${MANIFEST_FILE}`);
  const by = listed
    ? listed.author && t('about.by', { name: listed.author.name })
    : from.kind === 'server' &&
      t(from.mine ? 'about.uploadedByMe' : 'about.uploadedBy', { owner: from.owner });

  return (
    <>
      {/* Laid out as the dialog's own children. It notes the button pressed, for the focus. */}
      <div
        className="contents"
        onClickCapture={(event) => {
          opener.current =
            event.target instanceof Element ? event.target.closest<HTMLElement>('button') : null;
        }}
      >
        <div className="flex flex-wrap items-start gap-x-3.5 gap-y-2.5 pr-7">
          <div className="min-w-0 flex-1 basis-56">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <DialogTitle className="px-0 text-left text-[23px] leading-tight wrap-anywhere">
                {manifest.name}
              </DialogTitle>
              {installed && <StandingBadge standing={standingOf(installed)} />}
            </div>
            <DialogDescription className="pt-0.5 text-[13.5px]">
              {by && `${by} · `}
              <Trans
                t={t}
                i18nKey="about.updated"
                values={{ version: manifest.version }}
                components={{
                  1: (
                    <time dateTime={newest.uploadedAt} title={day(newest.uploadedAt)}>
                      {daysAgo(t, Date.parse(newest.uploadedAt), Date.now())}
                    </time>
                  ),
                }}
              />
            </DialogDescription>
          </div>
          {installed ? (
            <Button asChild variant="outline">
              <Link
                ref={(link) => {
                  main.current = link;
                }}
                to="/settings/installed/$pluginId"
                params={{ pluginId: plugin.id }}
                // The library's install, where one from a folder runs here in its place.
                search={paneSearch(installed)}
              >
                {t('about.manage')}
              </Link>
            </Button>
          ) : (
            <Button
              ref={(button) => {
                main.current = button;
              }}
              onClick={() => setRequest(libraryRequest(newest))}
            >
              {t('about.install')}
            </Button>
          )}
        </div>
        {failure && (
          <div ref={failed}>
            <FormMessage>{failure}</FormMessage>
          </div>
        )}
        {manifest.description && <p className="text-[15px]">{manifest.description}</p>}
        {installed && mine === null && (
          <Notice
            action={
              <Button size="sm" onClick={() => setRequest(libraryRequest(newest))}>
                {t('notices.install', { version: manifest.version })}
              </Button>
            }
          >
            {t('about.gone')}
            {pulled && ` ${t('about.pulledIt', { why: pulled })}`}
          </Notice>
        )}
        <ErrorLine error={mine && installed?.problem} />
        {mine && pulled && <p className="text-sm">{t('about.pulled', { why: pulled })}</p>}
        {mine && installed?.update && (
          <Notice
            action={
              <Button
                size="sm"
                onClick={() =>
                  installed.update && setRequest(libraryRequest(installed.update, mine))
                }
              >
                {t('notices.update')}
              </Button>
            }
          >
            {t(listed ? 'about.newerCatalog' : 'about.newerLibrary', {
              version: installed.update.manifest.version,
              mine: mine.version,
            })}
          </Notice>
        )}
        <PluginFacts
          manifest={manifest}
          from={from}
          provenance={catalog ? 'known' : catalogUnknown ? 'unavailable' : 'checking'}
          hash={newest.hash}
        />
        {readmeOf(newest) && (
          <section
            aria-labelledby={`${plugin.id}-read-me`}
            className="grid grid-cols-[minmax(0,1fr)] gap-2"
          >
            <h3
              id={`${plugin.id}-read-me`}
              className="text-xs font-extrabold tracking-wider text-muted-foreground uppercase"
            >
              {t('about.readMe')}
            </h3>
            <Readme pluginId={plugin.id} version={newest} />
          </section>
        )}
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">
            {t('about.versions', { count: plugin.versions.length })}
          </summary>
          <div className="mt-2">
            <PluginVersions
              plugin={plugin}
              installed={installed?.version?.hash ?? null}
              onRemove={removable ? (version) => void removal.confirm(plugin, version) : null}
            />
          </div>
        </details>
        {(change || removable) && (
          <div className="flex flex-wrap gap-2">
            {change && (
              <Button
                size="sm"
                variant="outline"
                // Kept while a draft is being made, so the focus can come back to it.
                aria-disabled={newDraft.busy || undefined}
                onClick={() =>
                  void (async () => {
                    if (newDraft.busy) return;
                    setError(null);
                    const made = { pluginId: plugin.id, hash: newest.hash };
                    if (await newDraft.start({ from: made })) await navigate({ to: '/workshop' });
                  })()
                }
              >
                {t('about.change')}
              </Button>
            )}
            {removable && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void removal.confirm(plugin, null)}
              >
                {listed ? t('about.removeFromServer') : t('about.removeFromLibrary')}
              </Button>
            )}
          </div>
        )}
      </div>
      {newDraft.dialog}
      <Approval
        candidate={request}
        onDone={() => setRequest(null)}
        onApprove={(chosen) => act(() => pluginStore.approve(chosen))}
      >
        {request && listed && <CatalogNote plugin={listed} hash={request.hash} />}
        {request && !known && (
          <p className="text-sm text-muted-foreground">
            {catalogUnknown ? t('approval.catalogUnknown') : t('approval.catalogChecking')}
          </p>
        )}
      </Approval>
      {removal.dialog}
    </>
  );
}

/** One line about the plugin as the person has it, with what to do about it. */
function Notice({ action, children }: { action: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-control bg-muted px-3 py-2 text-sm">
      <p className="min-w-48 flex-1">{children}</p>
      {action}
    </div>
  );
}
