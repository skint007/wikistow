import { i18n } from '../i18n';
import { folderPath, foldersById } from '../lib/folder-paths';

/** A space or folder a plugin can be given, as the Page access picker lists it. */
export type AccessPlace = {
  value: string;
  label: string;
  spaceId: string;
  folderId: string | null;
};

/**
 * Every place in `spaces`, in their order: the whole space when this
 * person holds it (`top` is its name), then each folder its tree lists, by
 * its path, under the space's name when they hold it. Pure, so it is tested.
 */
export function accessPlaces(
  spaces: readonly {
    spaceId: string;
    /** The space's name, or null for one they hold only folders of. */
    top: string | null;
    folders: readonly { id: string; parentId: string | null; name: string | null }[];
  }[],
): AccessPlace[] {
  return spaces.flatMap(({ spaceId, top, folders }) => {
    const byId = foldersById(folders);
    return [
      ...(top === null
        ? []
        : [
            {
              value: `${spaceId}:`,
              label: i18n.t('pageAccess.wholeSpace', { ns: 'plugins', name: top }),
              spaceId,
              folderId: null,
            },
          ]),
      ...folders.map((folder) => ({
        value: `${spaceId}:${folder.id}`,
        label: [...(top === null ? [] : [top]), ...folderPath(byId, folder.id)].join(' / '),
        spaceId,
        folderId: folder.id,
      })),
    ];
  });
}
