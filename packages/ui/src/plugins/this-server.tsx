import type { ClientContext } from '@wikistow/client';
import { pluginRoutes } from '@wikistow/contracts';
import { trustLevel } from '@wikistow/plugin-sdk/manifest';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { FormMessage } from '@/components/layout/auth-card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Picker } from '@/components/ui/picker';
import { api, meQuery } from '../api';
import { errorMessage } from '../errors';
import { SettingsPage, useKeptInSettings } from '../settings/rows';
import { useVault } from '../vault/store';
import { AboutPlugin } from './about-plugin';
import { useAppPlugins } from './app-plugins';
import { Approval, LEVELS } from './approval';
import { daysAgo, forOtherDevices } from './catalog-model';
import { CatalogConflicts } from './catalog-note';
import { ChooseFolder, folderFiles } from './choose-folder';
import { ConfirmUpload, VISIBILITY } from './confirm-upload';
import { useDevice } from './devices';
import { installedOf, matches, standingOf, type Standing } from './installed';
import { StandingBadge } from './installed-parts';
import {
  catalogQuery,
  LIBRARY_KEY,
  libraryQuery,
  libraryRequest,
  privatePluginsQuery,
  readFolder,
  readUpload,
  uploadAndInstall,
  type LibraryPlugin,
  type PluginUpload,
} from './library';
import { usePlugins } from './runtime';
import type { LibraryRequest } from './store';
import { perLocale } from '../i18n/format';

type Visibility = pluginRoutes.PluginVisibility;

const NOTE = 'px-1.5 text-sm text-muted-foreground';

const byName = perLocale(
  (locale) => new Intl.Collator(locale, { sensitivity: 'base', numeric: true }),
);

/**
 * How much later than the catalog's answer the library's listing may have
 * come and still be of the same asking: the two are read together, and
 * either may come first.
 */
const SAME_ASKING_MS = 10_000;

/** No plugin placed yet. One value, as `useKeptInSettings` needs. */
const NONE_PLACED: ReadonlySet<string> = new Set();

/**
 * Settings' This server section (#795): the plugins people on this server
 * uploaded to its library, and none from the public plugin catalog, which
 * has a section of its own (`CatalogSection`). A row is a plugin's name,
 * kind, how it stands if the person installed it, who uploaded it, when,
 * and what it does; it opens the dialog that describes the plugin
 * (`AboutPlugin`), where it is removed from the library. The person's own
 * plugins have **Who sees it** in the row, and one not installed **Install…**.
 *
 * A computer's browser uploads a built plugin folder from here, which
 * installs it; the desktop app, which installs from folders itself, shares
 * one it installed instead, from that plugin's page. Which plugins are installed is in the
 * encrypted contacts record, so the section shows only while the vault is open.
 */
export function ThisServerSection() {
  const vault = useVault();
  if (vault.status === 'unlocked') return <ThisServer ctx={vault.ctx} />;
  return (
    <SettingsPage id="this-server">
      <p className={NOTE}>
        Unlock your vault to see the plugins on this server. Which ones you installed is encrypted.
      </p>
    </SettingsPage>
  );
}

function ThisServer({ ctx }: { ctx: ClientContext }) {
  const { store: pluginStore, runtime: pluginRuntime } = useAppPlugins();
  const queryClient = useQueryClient();
  const {
    data: library,
    error: listError,
    dataUpdatedAt: listedAt,
    isPlaceholderData: listedBefore,
  } = useQuery(libraryQuery(ctx));
  const { data: onlyMe } = useQuery(privatePluginsQuery);
  const {
    data: catalog,
    isError: catalogUnknown,
    isFetching: asking,
    refetch: askAgain,
    dataUpdatedAt: catalogAt,
  } = useQuery(catalogQuery);
  const { data: me } = useQuery(meQuery);
  const { plugins: running, listed, unavailable, offHere } = usePlugins();
  // The runtime lists the library at unlock; if that failed, the library
  // shown here means the server answers again.
  useEffect(() => {
    if (library && !listed) void pluginRuntime.refresh();
  }, [library, listed, pluginRuntime]);
  // Kept while Settings stays open, as Installed's filter is.
  const [query, setQuery] = useKeptInSettings('this-server-filter', '');
  const [open, setOpen] = useState<string | null>(null);
  const [request, setRequest] = useState<LibraryRequest | null>(null);
  const [upload, setUpload] = useState<PluginUpload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const device = useDevice();
  const list = useRef<HTMLUListElement>(null);

  /** Run a change, then show the library and the runtime afresh. A string it returns is said. */
  const act = async (run: () => Promise<unknown>) => {
    setError(null);
    setNotice(null);
    try {
      const done = await run();
      if (typeof done === 'string') setNotice(done);
    } catch (failure) {
      setError(errorMessage(failure));
    }
    await queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
    await pluginRuntime.refresh();
  };

  // An approval takes the focus with it as it closes. The button that
  // opened it gets the focus back, or where that went too, as Install…
  // does once its plugin is installed, the plugin's row.
  const opener = useRef<HTMLElement | null>(null);
  const asked = useRef<string | null>(null);
  const over = request !== null || upload !== null;
  useEffect(() => {
    if (over || document.activeElement !== document.body) return;
    const row =
      asked.current === null
        ? null
        : [...(list.current?.querySelectorAll<HTMLElement>('button[data-plugin]') ?? [])].find(
            (button) => button.dataset['plugin'] === asked.current,
          );
    (opener.current?.isConnected ? opener.current : row)?.focus({ preventScroll: true });
  }, [over]);

  const catalogs = catalog && new Set(catalog.plugins.map((plugin) => plugin.id));
  // The catalog's answer places every plugin the library lists now only
  // if it is no older than that listing: a plugin listed since may be one
  // the server has just taken from the catalog. One asking reads both, in
  // either order, so a listing a little newer still counts, unless the
  // catalog's last asking failed, which leaves its answer from an earlier one.
  // The listing shown while another is read, as after an install, has no
  // time of its own: it places nothing more than it did.
  const fresh =
    catalog !== undefined &&
    !listedBefore &&
    catalogAt >= listedAt - (catalogUnknown ? 0 : SAME_ASKING_MS);
  // The plugins a fresh answer has placed, kept while Settings stays open:
  // what they are doesn't change, so they stay listed while a newer answer
  // is on its way, and on the way back from another section.
  const [placed, setPlaced] = useKeptInSettings<ReadonlySet<string>>(
    'this-server-placed',
    NONE_PLACED,
  );
  useEffect(() => {
    if (!fresh || !library) return;
    const listed = new Set(library.map((plugin) => plugin.id));
    if (listed.size !== placed.size || [...listed].some((id) => !placed.has(id))) setPlaced(listed);
  }, [fresh, library, placed, setPlaced]);
  /** Whether the app can say now that `plugin` is an upload: the person's own always is. */
  const sure = (plugin: LibraryPlugin) => plugin.mine || fresh || placed.has(plugin.id);
  // What people here uploaded is whatever the catalog doesn't list. Until
  // the server has said which plugins those are, only the person's own are
  // sure to be uploads, so only those show.
  const theirs = library?.filter((plugin) => (catalogs ? !catalogs.has(plugin.id) : plugin.mine));
  const uploads = theirs
    ?.filter((plugin) => !catalogs || sure(plugin))
    .toSorted(
      (a, b) =>
        byName().compare(
          a.versions[0]?.manifest.name ?? a.id,
          b.versions[0]?.manifest.name ?? b.id,
        ) || (a.id < b.id ? -1 : 1),
    );
  // Listed, and in neither section yet: the catalog's answer is older than its listing.
  const withheld = catalogs !== undefined && (theirs ?? []).some((plugin) => !sure(plugin));
  // Nobody is asking for the answer that would place them: ask. One that
  // fails waits for Try again.
  useEffect(() => {
    if (withheld && !asking && !catalogUnknown) void askAgain();
  }, [withheld, asking, catalogUnknown, askAgain]);
  const shown = uploads?.filter((plugin) => {
    const manifest = plugin.versions[0]?.manifest;
    return (
      manifest &&
      matches(query, `${manifest.name} ${manifest.description ?? ''} ${plugin.owner.name}`)
    );
  });
  const known = {
    running,
    approvals: pluginStore.approvals(),
    catalog,
    onlyMe,
    unavailable,
    offHere,
  };
  // Read here, once for every row.
  const now = Date.now();

  return (
    <SettingsPage
      id="this-server"
      action={
        <>
          {uploads && uploads.length > 0 && (
            <Input
              type="search"
              aria-label="Filter this server"
              placeholder="Filter this server"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              // On the pane's own background, not in a card: the card's colour sets it off.
              // Narrow enough to leave the section's note its one line beside the upload button.
              className="w-auto min-w-40 flex-1 rounded-row border-0 bg-card shadow-card sm:max-w-48"
            />
          )}
          {pluginStore.folders ? (
            <p className="order-last basis-full text-sm text-muted-foreground">
              To add one from this computer, open a plugin you installed from a folder under{' '}
              <Link to="/settings/installed" className="quiet-link">
                Installed
              </Link>{' '}
              and choose Share to library…
            </p>
          ) : (
            // The button pressed, for the focus to come back to.
            <span
              className="contents"
              onClickCapture={(event) => {
                const button =
                  event.target instanceof Element
                    ? event.target.closest<HTMLElement>('button')
                    : null;
                if (button) [opener.current, asked.current] = [button, null];
              }}
            >
              <ChooseFolder
                label="Upload a plugin folder…"
                name="Plugin folder"
                phone="Uploading a plugin needs a computer."
                onFolder={(chosen) =>
                  act(async () =>
                    setUpload(await readUpload(await readFolder(folderFiles(chosen)))),
                  )
                }
              />
            </span>
          )}
        </>
      }
    >
      {error && <FormMessage>{error}</FormMessage>}
      {notice && <FormMessage tone="notice">{notice}</FormMessage>}
      {listError && <FormMessage>{errorMessage(listError)}</FormMessage>}
      {!catalog ? (
        <CatalogWait
          failed={catalogUnknown}
          asking={asking}
          onAgain={() => void askAgain()}
          waiting="Asking this server which plugins come from the public plugin catalog. Until it answers, only the plugins you uploaded are listed here."
          couldnt="This server couldn’t say which plugins come from the public plugin catalog, so only the plugins you uploaded are listed here."
        />
      ) : (
        withheld && (
          <CatalogWait
            failed={catalogUnknown}
            asking={asking}
            onAgain={() => void askAgain()}
            waiting="Asking this server which of its newer plugins come from the public plugin catalog. Until it answers, some that people uploaded may be missing here."
            couldnt="This server couldn’t say just now which plugins come from the public plugin catalog, so some that people uploaded may be missing here."
          />
        )
      )}
      {me?.account.role === 'admin' && <CatalogConflicts catalog={catalog} />}
      {!library && !listError && <p className={NOTE}>Reading…</p>}
      {/* Not while a plugin is withheld: somebody may have. */}
      {catalog && uploads?.length === 0 && !withheld && (
        <p className={NOTE}>Nobody on this server has uploaded a plugin yet.</p>
      )}
      {uploads && uploads.length > 0 && shown?.length === 0 && (
        <p className={NOTE}>No plugin on this server matches.</p>
      )}
      {shown && shown.length > 0 && (
        <ul
          ref={list}
          aria-label="Plugins on this server"
          className="divide-y divide-border rounded-card bg-card shadow-card"
        >
          {shown.map((plugin) => {
            const installed = installedOf(plugin, known);
            return (
              <ServerRow
                key={plugin.id}
                plugin={plugin}
                standing={installed && standingOf(installed)}
                visibility={onlyMe?.has(plugin.id) ? 'private' : 'shared'}
                elsewhere={
                  plugin.versions[0] ? forOtherDevices(plugin.versions[0].manifest, device) : null
                }
                updated={daysAgo(Date.parse(plugin.versions[0]?.uploadedAt ?? ''), now)}
                onOpen={setOpen}
                onInstall={(button) => {
                  const [newest] = plugin.versions;
                  if (!newest) return;
                  [opener.current, asked.current] = [button, plugin.id];
                  setRequest(libraryRequest(newest));
                }}
                onVisibility={(visibility) =>
                  void act(() =>
                    api.call(pluginRoutes.setVisibility, {
                      params: { pluginId: plugin.id },
                      body: { visibility },
                    }),
                  )
                }
              />
            );
          })}
        </ul>
      )}
      {/* Nothing of the catalog's is listed here, so the approval has no catalog details to give. */}
      <Approval
        candidate={request}
        onDone={() => setRequest(null)}
        onApprove={(chosen) => act(() => pluginStore.approve(chosen))}
      />
      <ConfirmUpload
        ctx={ctx}
        upload={upload}
        onDone={() => setUpload(null)}
        onUpload={(chosen, visibility) =>
          act(async () => {
            const { manifest } = await uploadAndInstall(pluginStore, chosen, visibility);
            return `Uploaded and installed ${manifest.name} ${manifest.version}.`;
          })
        }
      />
      <AboutPlugin ctx={ctx} pluginId={open} onClose={() => setOpen(null)} />
    </SettingsPage>
  );
}

/**
 * Says the section is waiting to hear which plugins are the catalog's, or
 * that the server couldn't say, with **Try again**. The button stays
 * through a retry it started, and the focus on it, though not pressable
 * meanwhile.
 */
function CatalogWait({
  failed,
  asking,
  onAgain,
  waiting,
  couldnt,
}: {
  /** The last asking failed. */
  failed: boolean;
  asking: boolean;
  onAgain: () => void;
  /** What to say while an answer is on its way. */
  waiting: string;
  /** What to say where the server couldn't answer. */
  couldnt: string;
}) {
  const [retried, setRetried] = useState(false);
  if (!failed && !retried) return <p className={NOTE}>{waiting}</p>;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-1.5">
      <p role="status" className="min-w-48 flex-1 text-sm text-muted-foreground">
        {failed && !asking ? couldnt : waiting}
      </p>
      <Button
        size="sm"
        variant="outline"
        aria-disabled={asking || undefined}
        onClick={() => {
          if (asking) return;
          setRetried(true);
          onAgain();
        }}
      >
        Try again
      </Button>
    </div>
  );
}

/**
 * One plugin people on this server uploaded. The whole row opens the
 * dialog that describes it: its name is the button, stretched over the
 * row, with the row's own controls above it.
 */
function ServerRow({
  plugin,
  standing,
  visibility,
  elsewhere,
  updated,
  onOpen,
  onInstall,
  onVisibility,
}: {
  plugin: LibraryPlugin;
  /** How it stands for the person, or null where they haven't installed it. */
  standing: Standing | null;
  /** Known for the person's own plugins only. */
  visibility: Visibility;
  /** The devices it is for, where it says it doesn't work on this one. */
  elsewhere: string | null;
  /** How long ago its newest version was uploaded, as `daysAgo` says it. */
  updated: string;
  onOpen: (pluginId: string) => void;
  /** Install… was pressed, on `button`. */
  onInstall: (button: HTMLElement) => void;
  onVisibility: (visibility: Visibility) => void;
}) {
  const name = useId();
  const badges = useId();
  const rest = useId();
  const [newest] = plugin.versions;
  if (!newest) return null;
  const { manifest } = newest;
  return (
    <li
      aria-label={manifest.name}
      className="relative flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 first:rounded-t-card last:rounded-b-card hover:tint"
    >
      <div className="min-w-44 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <button
            type="button"
            id={name}
            data-plugin={plugin.id}
            aria-haspopup="dialog"
            // Read after its name: its kind, how it stands, and the line about it.
            aria-describedby={`${badges} ${rest}`}
            onClick={(event) => {
              // Safari leaves a clicked button unfocused: the dialog gives the focus back to this one.
              event.currentTarget.focus({ preventScroll: true });
              onOpen(plugin.id);
            }}
            className="text-left font-bold wrap-anywhere outline-none after:absolute after:inset-0 after:rounded-[inherit] focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring"
          >
            {manifest.name}
          </button>
          <span id={badges} className="contents">
            <Badge variant="secondary">{LEVELS[trustLevel(manifest)].label}</Badge>
            {standing && <StandingBadge standing={standing} />}
          </span>
        </div>
        <div id={rest} className="line-clamp-2 text-[13px] wrap-anywhere text-muted-foreground">
          Uploaded by {plugin.owner.name}
          {plugin.mine && ' (you)'} · Updated{' '}
          {/* No hint with the date: the row's button lies over it, so a pointer never reaches it. */}
          <time dateTime={newest.uploadedAt}>{updated}</time>
          {elsewhere && ` · ${elsewhere}`}
          {manifest.description && ` · ${manifest.description}`}
        </div>
      </div>
      {plugin.mine && (
        <Picker
          label="Who sees it"
          // Read with the plugin it is for, as Install… is.
          aria-describedby={name}
          // Above the row's button, which covers the row.
          className="relative h-8 w-auto"
          value={visibility}
          options={VISIBILITY}
          onChange={onVisibility}
        />
      )}
      {!standing && (
        <Button
          size="sm"
          aria-describedby={name}
          className="relative"
          onClick={(event) => onInstall(event.currentTarget)}
        >
          Install…
        </Button>
      )}
      <ChevronRight
        aria-hidden
        className="size-4 shrink-0 text-muted-foreground"
        strokeWidth={1.75}
      />
    </li>
  );
}
