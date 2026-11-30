import { ON_DEVICE, trustLevel, type Manifest } from '@wikistow/plugin-sdk/manifest';
import { useQuery } from '@tanstack/react-query';
import { useId, useState, type ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { InfoButton } from '../settings/rows';
import { CatalogNote } from './catalog-note';
import { DeviceTags, useDevice, Warning } from './devices';
import { pulledWhy, type InstalledFrom } from './installed';
import { catalogQuery, size, type LibraryPlugin, type LibraryVersion } from './library';
import { ACCESS, LEVELS } from './approval';

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });

/** `text` as a sentence of its own: "Reading the pages you choose." */
const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;

/**
 * What a plugin is, as the plugin dialog (`AboutPlugin`) and an installed
 * plugin's pane (About this plugin) both say it: its **Kind**, what it
 * **Asks for** (left out for a theme, which runs no code), the devices it
 * **Works on**, and where it is **From**. Kind and From show one short
 * value each, with the longer text behind an info button. `children` are
 * further facts, after these.
 */
export function PluginFacts({
  manifest,
  from,
  provenance,
  hash,
  children,
}: {
  manifest: Manifest;
  from: InstalledFrom;
  /** Whether the server has said which plugins are the catalog's, is yet to, or couldn't. */
  provenance: 'known' | 'checking' | 'unavailable';
  /** The version shown, for who signed it, where it is a library version. */
  hash: string | null;
  children?: ReactNode;
}) {
  const device = useDevice();
  const kind = trustLevel(manifest);
  const level = LEVELS[kind];
  return (
    <dl className="grid gap-2.5">
      <Fact name="Kind" about="About this kind" info={level.trust}>
        <Badge variant="secondary">{level.label}</Badge>
      </Fact>
      {kind !== 'theme' && <Fact name="Asks for">{sentence(ACCESS[manifest.access])}</Fact>}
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
      <From from={from} provenance={provenance} hash={hash} />
      {children}
    </dl>
  );
}

/** Where a plugin is from, as one fact. */
function From({
  from,
  provenance,
  hash,
}: {
  from: InstalledFrom;
  provenance: 'known' | 'checking' | 'unavailable';
  hash: string | null;
}) {
  const about = 'About where it’s from';
  if (from.kind === 'catalog')
    return (
      <Fact
        name="From"
        about={about}
        info={<CatalogNote plugin={from.listed} {...(hash !== null && { hash })} />}
      >
        <strong>{from.listed.author?.login ? `@${from.listed.author.login}` : 'Catalog'}</strong>
      </Fact>
    );
  if (from.kind === 'server')
    return (
      <Fact
        name="From"
        about={about}
        info={`This server’s library, not the public plugin catalog. Uploaded by ${from.owner}${from.mine ? ' (you)' : ''}.${from.onlyMe ? ' Only you see it in the library.' : ''}`}
      >
        <strong>This server</strong>
      </Fact>
    );
  if (from.kind === 'library')
    return (
      <Fact name="From">
        {/* Known, it is one the library no longer lists, which says nothing more of it. */}
        This server’s library.
        {provenance === 'unavailable'
          ? ' This server couldn’t say whether it comes from the public plugin catalog.'
          : provenance === 'checking'
            ? ' Checking whether it comes from the public plugin catalog…'
            : ''}
      </Fact>
    );
  return (
    <Fact name="From">
      {from.development ? (
        <span>
          The development folder <code>{from.development}</code>, read again at each Reload.
        </span>
      ) : (
        'A folder on this computer.'
      )}
    </Fact>
  );
}

/**
 * One fact about a plugin: its name, and a short value. `info` is the
 * longer text, which stays behind an info button beside the value until
 * asked for, and is said as it shows.
 */
export function Fact({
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
      <dd className="grid min-w-0 gap-1.5 wrap-anywhere">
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

/**
 * A library plugin's versions, newest first, each with its number, date,
 * size and hash, the one installed marked, and one the plugin catalog
 * pulled with the catalog's reason. `onRemove` gives each **Remove
 * version**, where the person may remove one and there is more than one.
 */
export function PluginVersions({
  plugin,
  installed,
  onRemove,
}: {
  plugin: LibraryPlugin;
  /** The hash of the version the person installed, if they did. */
  installed: string | null;
  onRemove?: ((version: LibraryVersion) => void) | null;
}) {
  // What the library shows was asked for with the vault open, as this is.
  const { data: catalog } = useQuery(catalogQuery);
  const name = plugin.versions[0]?.manifest.name ?? plugin.id;
  return (
    <ul className="grid gap-2" aria-label={`${name} versions`}>
      {plugin.versions.map((version) => {
        const pulled = pulledWhy(catalog, plugin.id, version.hash);
        return (
          <li key={version.hash} className="grid gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <span>
                {version.manifest.version}, {day(version.uploadedAt)}, {size(version.size)}
                {version.hash === installed && ', the one you installed'}
              </span>
              {onRemove && plugin.versions.length > 1 && (
                <Button size="sm" variant="outline" onClick={() => onRemove(version)}>
                  Remove version
                </Button>
              )}
            </div>
            <code className="text-xs break-all text-muted-foreground">{version.hash}</code>
            {pulled && <p>The plugin catalog pulled this version: {pulled}</p>}
          </li>
        );
      })}
    </ul>
  );
}
