import { folderIconOf, folderSymbolOf, type spaceOperations } from '@wikistow/client';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { Folder, Library } from 'lucide-react';
import { Trans } from 'react-i18next';
import { Name } from '@/components/name';
import { sharedWithMeQuery } from '../../../data/queries';
import { useT } from '../../../i18n';
import { sharingMessage } from '../../../sharing/messages';
import { ACCESS_LABELS, accessOf } from '../../../sharing/model';
import { nameOf } from '../../../sharing/names';
import { FolderTile, folderLook } from '../../../shell/folder-look';
import { SpaceIcon } from '../../../shell/space-look';
import { useClient } from '../../../vault/store';
import { ErrorLine } from '@/components/use-action';

export const Route = createFileRoute('/_app/_vault/shared')({ component: SharedWithMe });

/**
 * Shared with me (protocol section 7.7): each folder or space someone shared
 * with this person, by its own name and who shared it. Nothing above a
 * shared folder is named, because nothing above it was shared.
 */
function SharedWithMe() {
  const { t } = useT('routes');
  const ctx = useClient();
  const { data: items, error } = useQuery(sharedWithMeQuery(ctx));
  return (
    <section className="h-full min-h-0 overflow-y-auto rounded-card bg-card shadow-card">
      <div className="mx-auto grid w-full max-w-[720px] gap-6 px-11 py-10 max-[899px]:px-[18px] max-[899px]:py-8">
        <header className="grid gap-1">
          <h1 className="text-[32px] leading-tight font-extrabold">{t('shared.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('shared.description')}</p>
        </header>
        <ErrorLine error={error && sharingMessage(error)} />
        {items?.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('shared.empty')}</p>
        )}
        <ul className="grid gap-3">
          {items?.map(({ share, role, canPublish, root, sharedBy }) => {
            return (
              <li key={share.shareId}>
                <Link
                  to="/s/$spaceId"
                  params={{ spaceId: share.spaceId }}
                  className="flex items-center gap-3 rounded-control border p-3 hover:tint active:tint-strong"
                >
                  <SharedTile root={root} space={share.rootId === null} />
                  <span className="grid min-w-0 flex-1">
                    <span className="truncate font-extrabold">
                      <Name>{nameOf(root) ?? t('shared.unreadable')}</Name>
                    </span>
                    <span className="truncate text-sm text-muted-foreground">
                      {sharedBy?.label ? (
                        <Trans
                          t={t}
                          i18nKey={share.rootId === null ? 'shared.spaceBy' : 'shared.folderBy'}
                          components={{
                            name: (
                              <>
                                <Name>{sharedBy.label}</Name>
                              </>
                            ),
                          }}
                        />
                      ) : share.rootId === null ? (
                        t('shared.spaceByOwner')
                      ) : (
                        t('shared.folderByOwner')
                      )}
                    </span>
                  </span>
                  <span className="shrink-0 rounded-full bg-muted px-2.5 py-[3px] text-[12.5px] font-bold text-muted-foreground">
                    {ACCESS_LABELS[accessOf({ role, canPublish })]}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

/**
 * A shared space's tile as the rail draws it, or a shared folder's as the
 * sidebar does. One this app can't read, or a space with no emoji, icon or
 * image, shows a library or folder on blue.
 */
function SharedTile({
  root,
  space,
}: {
  root: spaceOperations.LoadedMetadata | null;
  space: boolean;
}) {
  const opened = root?.opened.kind === 'current' ? root.opened.metadata : null;
  if (opened && space && (opened.emoji ?? folderSymbolOf(opened) ?? folderIconOf(opened))) {
    return (
      <span
        aria-hidden
        className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-tile bg-muted text-xl leading-none text-foreground"
      >
        <SpaceIcon metadata={root} name={opened.name} />
      </span>
    );
  }
  if (opened && !space) {
    return <FolderTile metadata={root} {...folderLook(opened)} className="size-10 text-xl" />;
  }
  const Icon = space ? Library : Folder;
  return (
    <span className="grid size-10 shrink-0 place-items-center rounded-tile bg-folder-blue">
      <Icon className="size-5" strokeWidth={1.75} />
    </span>
  );
}
