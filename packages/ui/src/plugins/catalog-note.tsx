import type { pluginRoutes } from '@wikistow/contracts';
import { textLocale, useT } from '../i18n';
import { BodyLink } from '../page/body-link';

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
  const { t } = useT('plugins');
  return (
    <p className="text-sm text-muted-foreground">
      {author
        ? author.login
          ? t('catalogNote.byLogin', { name: author.name, login: author.login })
          : t('catalogNote.by', { name: author.name })
        : t('catalogNote.noAuthor')}{' '}
      {hash &&
        `${
          signer
            ? t('catalogNote.signedBy', { name: signer.name, login: signer.login })
            : t('catalogNote.signedUnknown')
        } `}
      {plugin.repo ? (
        <BodyLink href={`https://github.com/${plugin.repo}`}>
          {t('catalogNote.source', { repo: plugin.repo })}
        </BodyLink>
      ) : (
        t('catalogNote.noSource')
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
  const { t } = useT('plugins');
  if (!catalog || catalog.conflicts.length === 0) return null;
  const ids = new Intl.ListFormat(textLocale(), { type: 'conjunction' }).format(catalog.conflicts);
  return (
    <p className="px-1.5 text-sm wrap-anywhere text-muted-foreground">
      {t('catalogNote.conflicts', { ids })}
    </p>
  );
}
