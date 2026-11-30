import type { ClientContext } from '@wikistow/client';
import { MANIFEST_FILE, ON_DEVICE, trustLevel } from '@wikistow/plugin-sdk/manifest';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useRouter } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { FormMessage } from '@/components/layout/auth-card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { aiStatusQuery } from '../ai/session';
import { meQuery } from '../api';
import { errorMessage } from '../errors';
import { InfoButton } from '../settings/rows';
import { useNewDraft } from '../workshop/drafts';
import { useAppPlugins } from './app-plugins';
import { daysAgo, installedOf, pulledWhy, type Standing } from './catalog-model';
import { CatalogNote } from './catalog-note';
import { DeviceTags, useDevice, Warning } from './devices';
import {
  catalogQuery,
  LIBRARY_KEY,
  libraryQuery,
  libraryRequest,
  size,
  type LibraryPlugin,
  type LibraryVersion,
} from './library';
import { useLibraryRemoval } from './library-removal';
import { ACCESS, Approval, LEVELS } from './plugin-settings';
import { Readme, readmeOf } from './readme';
import { usePlugins } from './runtime';
import type { LibraryRequest } from './store';

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });

const STANDING: Record<Standing, { label: string; className: string }> = {
  installed: { label: 'Installed', className: 'bg-primary-soft text-primary-ink' },
  update: { label: 'Update', className: 'bg-status-draft text-status-draft-foreground' },
  attention: { label: 'Needs attention', className: 'bg-destructive/15 text-destructive' },
};

/**
 * How a plugin the person installed stands, beside its name: Installed,
 * Update when a newer version waits, or Needs attention when what they
 * installed doesn't load.
 */
export function StandingBadge({ standing }: { standing: Standing }) {
  const { label, className } = STANDING[standing];
  return (
    <span
      className={cn(
        'inline-flex h-[18px] shrink-0 items-center rounded-md px-1.5 text-[10.5px] font-extrabold tracking-wider whitespace-nowrap uppercase',
        className,
      )}
    >
      {label}
    </span>
  );
}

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
  const { store: pluginStore, runtime: pluginRuntime } = useAppPlugins();
  const queryClient = useQueryClient();
  const { data: catalog, isError: catalogUnknown } = useQuery(catalogQuery);
  const { data: me } = useQuery(meQuery);
  const { data: ai } = useQuery(aiStatusQuery);
  const { plugins: running, unavailable, safeMode } = usePlugins();
  const newDraft = useNewDraft();
  const navigate = useNavigate();
  const device = useDevice();
  const [request, setRequest] = useState<LibraryRequest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const main = useRef<HTMLElement>(null);

  /** Run a change, then show the library and the runtime afresh. */
  const act = async (run: () => Promise<unknown>) => {
    setError(null);
    newDraft.clear();
    try {
      await run();
    } catch (failure) {
      setError(errorMessage(failure));
    }
    await queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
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

  const manage = useManagePage(plugin.id);
  const [newest] = plugin.versions;
  if (!newest) return null;
  const { manifest } = newest;
  const level = LEVELS[trustLevel(manifest)];
  const from = catalog?.plugins.find((each) => each.id === plugin.id) ?? null;
  // Until the app knows which plugins are the catalog's, a plugin not the
  // person's own is neither called an upload nor offered for removal.
  const known = plugin.mine || catalog !== undefined;
  const admin = me?.account.role === 'admin';
  const removable = (plugin.mine || admin) && known;
  const installed = installedOf(plugin, pluginStore.approvals(), running, unavailable, catalog);
  const pulled = installed?.pulled;
  const where = from ? 'catalog' : 'library';
  const change = ai?.enabled && !safeMode && newest.files.includes(`source/${MANIFEST_FILE}`);
  const by = from
    ? from.author && `By ${from.author.name}`
    : known && `Uploaded by ${plugin.owner.name}${plugin.mine ? ' (you)' : ''}`;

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
              {installed && <StandingBadge standing={installed.standing} />}
            </div>
            <DialogDescription className="pt-0.5 text-[13.5px]">
              {by && `${by} · `}
              Updated{' '}
              <time dateTime={newest.uploadedAt} title={day(newest.uploadedAt)}>
                {daysAgo(Date.parse(newest.uploadedAt), Date.now())}
              </time>{' '}
              · Version {manifest.version}
            </DialogDescription>
          </div>
          {installed ? (
            <Button asChild variant="outline">
              <Link
                ref={(link) => {
                  main.current = link;
                }}
                // An address the route tree may not hold yet, so not one of its typed ones.
                to={manage as '/settings/installed'}
              >
                Manage
              </Link>
            </Button>
          ) : (
            <Button
              ref={(button) => {
                main.current = button;
              }}
              onClick={() => setRequest(libraryRequest(newest))}
            >
              Install…
            </Button>
          )}
        </div>
        {failure && (
          <div ref={failed}>
            <FormMessage>{failure}</FormMessage>
          </div>
        )}
        {manifest.description && <p className="text-[15px]">{manifest.description}</p>}
        {installed && installed.manifest === null && (
          <Notice
            action={
              <Button size="sm" onClick={() => setRequest(libraryRequest(newest))}>
                Install {manifest.version}…
              </Button>
            }
          >
            The version you installed is no longer in the library, so it doesn’t load. Pages keep
            its blocks.
            {pulled && ` The plugin catalog pulled it: ${pulled}`}
          </Notice>
        )}
        {installed?.manifest && installed.problem && (
          <p role="alert" className="text-sm text-destructive">
            {installed.problem}
          </p>
        )}
        {installed?.manifest && pulled && (
          <p className="text-sm">The plugin catalog pulled the version you installed: {pulled}</p>
        )}
        {installed?.manifest && installed.update && (
          <Notice
            action={
              <Button
                size="sm"
                onClick={() =>
                  installed.update &&
                  setRequest(libraryRequest(installed.update, installed.manifest))
                }
              >
                Update…
              </Button>
            }
          >
            Version {installed.update.manifest.version} is in the {where}. You have{' '}
            {installed.manifest.version}.
          </Notice>
        )}
        <dl className="grid gap-2.5">
          <Fact name="Kind" about="About this kind" info={level.trust}>
            <Badge variant="secondary">{level.label}</Badge>
          </Fact>
          {trustLevel(manifest) !== 'theme' && (
            <Fact name="Asks for">{sentence(ACCESS[manifest.access])}</Fact>
          )}
          <Fact
            name="Works on"
            under={
              <>
                {manifest.platforms?.note && (
                  <p className="text-[13px] text-muted-foreground">{manifest.platforms.note}</p>
                )}
                {manifest.platforms?.[device] === 'none' && (
                  <Warning>
                    It says it doesn’t work {ON_DEVICE[device]}, which is what you’re using.
                  </Warning>
                )}
              </>
            }
          >
            <DeviceTags platforms={manifest.platforms} />
          </Fact>
          {from ? (
            <Fact
              name="From"
              about="About where it’s from"
              info={<CatalogNote plugin={from} hash={newest.hash} />}
            >
              <strong>{from.author?.login ? `@${from.author.login}` : 'Catalog'}</strong>
            </Fact>
          ) : known ? (
            <Fact
              name="From"
              about="About where it’s from"
              info={`This server’s library, not the public plugin catalog. Uploaded by ${plugin.owner.name}${plugin.mine ? ' (you)' : ''}.`}
            >
              <strong>This server</strong>
            </Fact>
          ) : (
            <Fact name="From">
              {catalogUnknown
                ? 'This server couldn’t say whether it comes from the public plugin catalog.'
                : 'Checking whether it comes from the public plugin catalog…'}
            </Fact>
          )}
        </dl>
        {readmeOf(newest) && (
          <section
            aria-labelledby={`${plugin.id}-read-me`}
            className="grid grid-cols-[minmax(0,1fr)] gap-2"
          >
            <h3
              id={`${plugin.id}-read-me`}
              className="text-xs font-extrabold tracking-wider text-muted-foreground uppercase"
            >
              Read me
            </h3>
            <Readme pluginId={plugin.id} version={newest} />
          </section>
        )}
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">
            {plugin.versions.length === 1 ? '1 version' : `${plugin.versions.length} versions`}
          </summary>
          <ul className="mt-2 grid gap-2" aria-label={`${manifest.name} versions`}>
            {plugin.versions.map((version) => (
              <VersionRow
                key={version.hash}
                version={version}
                installed={installed?.approval.hash === version.hash}
                pulled={pulledWhy(catalog, plugin.id, version.hash)}
                onRemove={
                  removable && plugin.versions.length > 1
                    ? () => void removal.confirm(plugin, version)
                    : null
                }
              />
            ))}
          </ul>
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
                Change with the assistant
              </Button>
            )}
            {removable && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void removal.confirm(plugin, null)}
              >
                {from ? 'Remove from this server' : 'Remove from library'}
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
        {request && from && <CatalogNote plugin={from} hash={request.hash} />}
        {request && !catalog && (
          <p className="text-sm text-muted-foreground">
            {catalogUnknown
              ? 'This server couldn’t say whether it comes from the public plugin catalog.'
              : 'Checking whether it comes from the public plugin catalog…'}
          </p>
        )}
      </Approval>
      {removal.dialog}
    </>
  );
}

/** `text` as a sentence of its own: "Reading the pages you choose." */
const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;

/**
 * Where Manage leads for an installed plugin: its own page under Installed
 * (#793), or until this app has that page, the Installed section.
 */
function useManagePage(pluginId: string) {
  const router = useRouter();
  const page = `/settings/installed/${encodeURIComponent(pluginId)}`;
  const [, left, route] = router.getMatchedRoutes(page);
  return route !== undefined && left['**'] === undefined ? page : '/settings/installed';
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

/**
 * One fact about the plugin: its name, and a short value. `info` is the
 * longer text, which stays behind an info button beside the value until
 * asked for, and is said as it shows.
 */
function Fact({
  name,
  about,
  info,
  under,
  children,
}: {
  name: string;
  /** What the info button is called, such as "About this kind". */
  about?: string;
  info?: ReactNode;
  /** What always shows under the value. */
  under?: ReactNode;
  children: ReactNode;
}) {
  const [told, setTold] = useState(false);
  const infoId = useId();
  return (
    <div className="grid grid-cols-[4.75rem_minmax(0,1fr)] gap-x-2.5 text-sm">
      <dt className="pt-0.5 text-[13px] text-muted-foreground">{name}</dt>
      <dd className="grid min-w-0 gap-1.5">
        <div className="flex min-h-6 flex-wrap items-center gap-1.5">
          {children}
          {info && about && (
            <InfoButton
              label={about}
              shown={told}
              controls={infoId}
              onClick={() => setTold(!told)}
            />
          )}
        </div>
        {info && (
          // There before the text is, so a screen reader says the text as it shows.
          <div
            id={infoId}
            aria-live="polite"
            className="text-[13px] text-subtle-foreground empty:-mt-1.5 [&_p]:text-[13px] [&_p]:text-subtle-foreground"
          >
            {told && info}
          </div>
        )}
        {under}
      </dd>
    </div>
  );
}

/** One version in the dialog's list: its number, date, size and hash. */
function VersionRow({
  version,
  installed,
  pulled,
  onRemove,
}: {
  version: LibraryVersion;
  /** The one the person installed. */
  installed: boolean;
  /** Why the catalog pulled it, if it did. */
  pulled: string | null;
  /** Null where the person may not remove it, or it is the only one. */
  onRemove: (() => void) | null;
}) {
  return (
    <li className="grid gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <span>
          {version.manifest.version}, {day(version.uploadedAt)}, {size(version.size)}
          {installed && ', the one you installed'}
        </span>
        {onRemove && (
          <Button size="sm" variant="outline" onClick={onRemove}>
            Remove version
          </Button>
        )}
      </div>
      <code className="text-xs break-all text-muted-foreground">{version.hash}</code>
      {pulled && <p>The plugin catalog pulled this version: {pulled}</p>}
    </li>
  );
}
