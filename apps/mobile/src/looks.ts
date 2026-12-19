// How folders and spaces look on the phone (#1244), as the web's
// `packages/ui/src/shell/folder-look.tsx` draws and changes them: a folder's
// emoji on its tint, or its own image, and what Emoji and colour… saves.
// Kept apart from the screens, so it runs in Node's tests.
import type { NodeMetadata } from '@wikistow/client';
import {
  folderSymbolChange,
  folderSymbolOf,
  ICON_NAMESPACE,
  storedIcon,
  SYMBOL_NAMESPACE,
} from '@wikistow/client/pictures';

import { FOLDER_TINT_NAMES, type FolderTint } from './palettes';

/** The design's folder tints, in the web's order; each palette paints them (`Colors.folder`, `--folder-*`). */
export const TINTS = FOLDER_TINT_NAMES;
export type Tint = FolderTint;

/** ⭐ on blue: how a folder whose metadata names neither shows, and where Back to ⭐ on blue goes. */
export const DEFAULT_LOOK = { emoji: '⭐', tint: 'blue' } as const;

/** The tint a folder shows: one this app doesn't know shows blue, as on the web. */
export const tintOf = (tint: string | undefined): Tint =>
  (TINTS as readonly string[]).includes(tint ?? '') ? (tint as Tint) : 'blue';

// The extensions a folder's or space's image and icon of the icon set are
// kept in (protocol section 5.5), as the client keeps them.
export const ICON_KEY = ICON_NAMESPACE;
export const SYMBOL_KEY = SYMBOL_NAMESPACE;

/**
 * A folder's or space's own image as a `data:` address, or null for none:
 * anything other than an image of an accepted type and size counts as
 * none, so it shows its emoji, as the web's `folderIconOf`.
 */
export function storedImage(metadata: Pick<NodeMetadata, 'extensions'>): string | null {
  const stored = storedIcon(metadata.extensions);
  if (!stored) return null;
  // Kept as base64url without padding (protocol section 3.2); a `data:` address takes base64.
  const base64 = stored.data.replaceAll('-', '+').replaceAll('_', '/');
  return `data:${stored.mediaType};base64,${base64}${'='.repeat((4 - (base64.length % 4)) % 4)}`;
}

/** Its icon of the icon set, by name, or null for none: the phone draws it if its set has it. */
export const storedSymbol = (metadata: Pick<NodeMetadata, 'extensions'>): string | null =>
  folderSymbolOf(metadata);

/**
 * What Emoji and colour… shows and changes: the emoji and tint, the icon
 * of the icon set by name, or none, and whether the folder's own image
 * stays. Choosing an emoji drops the icon and image, as the web's picker
 * does, so the emoji shows; choosing an icon drops the image.
 */
export type FolderChoice = { emoji: string; tint: string; symbol: string | null; image: boolean };

/** The folder as it is, to start from: ⭐ on blue for what it doesn't name. */
export const folderChoice = (metadata: NodeMetadata): FolderChoice => ({
  emoji: metadata.emoji ?? DEFAULT_LOOK.emoji,
  tint: metadata.tint ?? DEFAULT_LOOK.tint,
  symbol: storedSymbol(metadata),
  image: storedImage(metadata) !== null || metadata.extensions[ICON_KEY] != null,
});

/**
 * A choice with `next` picked: offline, or with a change of the folder
 * waiting, the image stays as it is, as the web's `imageWaits` keeps it,
 * since it can't change there.
 */
export const picked = (current: FolderChoice, next: FolderChoice, imageWaits: boolean) =>
  imageWaits ? { ...next, image: current.image } : next;

/** Back to ⭐ on blue, with no icon or image. */
export const DEFAULT_CHOICE: FolderChoice = { ...DEFAULT_LOOK, symbol: null, image: false };

export const sameChoice = (a: FolderChoice, b: FolderChoice) =>
  a.emoji === b.emoji && a.tint === b.tint && a.symbol === b.symbol && a.image === b.image;

/**
 * What saving `look` writes over `current`, as the web's: the emoji and
 * tint, the icon where it changed, and the image dropped where it was and
 * isn't now. Null when nothing changed.
 */
export function folderLookChanges(
  current: NodeMetadata,
  look: FolderChoice,
): { emoji: string; tint: string; extensions: NodeMetadata['extensions'] } | null {
  const was = folderChoice(current);
  if (sameChoice(was, look)) return null;
  const extensions = {
    ...(was.symbol !== look.symbol && folderSymbolChange(look.symbol)),
    ...(was.image && !look.image && { [ICON_KEY]: null }),
  };
  return { emoji: look.emoji, tint: look.tint, extensions };
}
