// What a share makes (#1046): a page's title and text from what another app
// shared, as the web's clipper writes one. Kept apart from the screen, so
// it runs in Node's tests.
import type { AttachmentRef } from '@wikistow/client';
import type { FolderId, SpaceId } from '@wikistow/contracts';

/** The longest title taken from a share, as a page title stays short. */
export const TITLE_LIMIT = 80;

/** A share's text, as `takeShared` gives it. */
export type SharedText = { text: string | null; subject: string | null; fileNames: string[] };

/**
 * The title a share suggests: its subject (a link's page title, as Chrome
 * shares it), or its text's first line, or its first file's name, cut to
 * `TITLE_LIMIT`; empty where it has none, for the person to write.
 */
export function sharedTitle({ text, subject, fileNames }: SharedText): string {
  const first =
    subject?.trim() ||
    text
      ?.split('\n')
      .map((line) => line.trim())
      .find((line) => line !== '') ||
    fileNames[0]?.replace(/\.[^.]+$/, '') ||
    '';
  // Cut between characters as a reader sees them, never inside an emoji.
  const characters = [...new Intl.Segmenter().segment(first)].map((part) => part.segment);
  return characters.length > TITLE_LIMIT
    ? `${characters
        .slice(0, TITLE_LIMIT - 1)
        .join('')
        .trimEnd()}…`
    : first;
}

/** A file's link in the page, an image shown where it is, as the editor writes it (`attachmentLink`). */
export function fileLink(ref: Pick<AttachmentRef, 'id' | 'name' | 'mediaType'>): string {
  const text = ref.name.replace(/[[\]\\]/g, '\\$&');
  return `${ref.mediaType.startsWith('image/') ? '!' : ''}[${text}](attachment:${ref.id})`;
}

/**
 * The page's Markdown: the text shared, a link alone written as one (`<…>`
 * makes it a link however it reads), then each file's link.
 */
export function sharedMarkdown(
  text: string | null,
  files: readonly Pick<AttachmentRef, 'id' | 'name' | 'mediaType'>[],
): string {
  const trimmed = text?.trim() ?? '';
  const body = /^https?:\/\/\S+$/.test(trimmed) ? `<${trimmed}>` : trimmed;
  return [body, ...files.map(fileLink)].filter((part) => part !== '').join('\n\n');
}

type Role = 'reader' | 'editor' | 'owner';

/**
 * A space's tree as where a share may go needs it: the person's role in the
 * space (null for someone who holds only folders of it), the shares in it,
 * and its folders, each with its name if it opened.
 */
export type PlaceTree = {
  space: { role: Role; name: string | null } | null;
  shares: readonly { rootId: string | null; role: Role }[];
  folders: readonly { id: FolderId; parentId: FolderId | null; name: string | null }[];
};

/** Where a share can go: a folder, or the top of a space for null, by its names from the top. */
export type SharePlace = { spaceId: SpaceId; folderId: FolderId | null; path: string[] };

const writes = (role: Role | undefined) => role === 'editor' || role === 'owner';

/**
 * Every place in a space where the person can make pages, as the web's
 * clipper offers them (`copyDestinations`): by the share covering it, the
 * nearest shared folder at or above it, or by their role in the space. The
 * top of the space only if its name opened, and a folder only if its own
 * did: nothing is written under a name that failed its checks. Each path
 * starts at the space's name, or, for someone who holds only folders, at
 * the shared folder, as nothing above it is theirs to see. In path order.
 */
export function sharePlaces(spaceId: SpaceId, tree: PlaceTree): SharePlace[] {
  const byId = new Map(tree.folders.map((folder) => [folder.id, folder]));
  /** `folderId` and the folders above it, nearest first. */
  const upFrom = (folderId: FolderId | null) => {
    const ids: FolderId[] = [];
    for (let id = folderId; id !== null && !ids.includes(id); id = byId.get(id)?.parentId ?? null) {
      if (!byId.has(id)) break;
      ids.push(id);
    }
    return ids;
  };
  const roleAt = (folderId: FolderId | null) => {
    for (const id of upFrom(folderId)) {
      const share = tree.shares.find((each) => each.rootId === id);
      if (share) return share.role;
    }
    return (tree.shares.find((each) => each.rootId === null) ?? tree.space)?.role;
  };
  const spaceName = tree.space?.name ?? null;
  const candidates: (FolderId | null)[] = [
    ...(spaceName !== null ? [null] : []),
    ...tree.folders.filter((folder) => folder.name !== null).map((folder) => folder.id),
  ];
  return candidates
    .filter((folderId) => writes(roleAt(folderId)))
    .flatMap((folderId) => {
      const names = upFrom(folderId)
        .reverse()
        .map((id) => byId.get(id)?.name ?? null);
      // A folder under one whose name didn't open has no path to show.
      if (names.some((name) => name === null)) return [];
      const path = [...(spaceName !== null ? [spaceName] : []), ...(names as string[])];
      return path.length > 0 ? [{ spaceId, folderId, path }] : [];
    })
    .sort((a, b) => a.path.join('\u0000').localeCompare(b.path.join('\u0000')));
}
