import type { pluginRoutes } from '@wikistow/contracts';
import { BodyLink } from '../page/body-link';
import { listed } from '../lib/format';

/** A library plugin from the public plugin catalog: its author, repository and signers. */
export type FromCatalog = pluginRoutes.CatalogInfo['plugins'][number];

/**
 * Where a library plugin from the public plugin catalog comes from: its
 * author, by name and GitHub login, and its repository; with `hash`, in
 * the approval dialog and behind a plugin's From, who signed that version,
 * if the server says, since a plugin's author can change after a version
 * was signed.
 */
export function CatalogNote({ plugin, hash }: { plugin: FromCatalog; hash?: string }) {
  const version = hash ? plugin.versions.find((each) => each.hash === hash) : undefined;
  const signer = version?.signedBy ?? null;
  const author = plugin.author;
  return (
    <p className="text-sm text-muted-foreground">
      {author
        ? `From the public plugin catalog, by ${author.name}${author.login ? ` (@${author.login})` : ''}. `
        : 'From the public plugin catalog; this server doesn’t know its author. '}
      {hash &&
        (signer
          ? `${signer.name} (@${signer.login}) signed this version, and this server checked its files against that signature before adding it. `
          : 'This server checked its files against its author’s signature before adding it, but didn’t keep who signed it. ')}
      {plugin.repo ? (
        <BodyLink href={`https://github.com/${plugin.repo}`}>Its source, {plugin.repo}</BodyLink>
      ) : (
        'This server doesn’t know where its source is.'
      )}
    </p>
  );
}

/**
 * What an administrator is told of the catalog IDs this server doesn't
 * follow, because a plugin people here uploaded had the ID first. The
 * server names them to administrators only, so anyone else sees nothing.
 */
export function CatalogConflicts({ catalog }: { catalog: pluginRoutes.CatalogInfo | undefined }) {
  if (!catalog || catalog.conflicts.length === 0) return null;
  return (
    <p className="px-1.5 text-sm wrap-anywhere text-muted-foreground">
      The public plugin catalog also lists {listed(catalog.conflicts)}. This server’s own plugin of
      that ID was here first, so the catalog’s isn’t followed here.
    </p>
  );
}
