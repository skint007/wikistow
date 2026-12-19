// How a folder's or space's picture is kept in its encrypted metadata
// (protocol section 5.5): an image, already resized and encoded, and an
// icon of the icon set, by name. Apart from `metadata.ts`, which needs
// libsodium, so the phone's screens can read a picture before it is ready.
import { Base64 } from '@wikistow/contracts';
import { z } from 'zod';

/** The extension holding a folder's image, inside its encrypted metadata (section 5.5). */
export const ICON_NAMESPACE = 'wikistow.icon';

/** The formats an icon image is stored in. */
export const ICON_MEDIA_TYPES = ['image/webp', 'image/jpeg', 'image/png'] as const;
export type IconMediaType = (typeof ICON_MEDIA_TYPES)[number];

/** The largest icon image kept, encoded: every tree load carries each folder's. */
export const ICON_MAX_BYTES = 16 * 1024;

const StoredIcon = z.looseObject({
  format: z.literal(1),
  mediaType: z.enum(ICON_MEDIA_TYPES),
  data: Base64,
});

type Extensions = Record<string, unknown>;

/**
 * A folder's or space's image as kept: its type, and its bytes as base64url
 * without padding (section 3.2). Null for none: anything other than an
 * image of an accepted type and size counts as none, so it shows its emoji.
 */
export function storedIcon(
  extensions: Extensions,
): { mediaType: IconMediaType; data: string } | null {
  const stored = StoredIcon.safeParse(extensions[ICON_NAMESPACE]);
  if (!stored.success) return null;
  const { mediaType, data } = stored.data;
  // Each 4 characters carry 3 bytes, and a last 2 or 3 carry 1 or 2.
  const size = Math.floor((data.length * 3) / 4);
  return size > 0 && size <= ICON_MAX_BYTES ? { mediaType, data } : null;
}

/**
 * The extension holding a folder's or space's icon from the app's icon set,
 * Lucide, by name, inside its encrypted metadata (section 5.5).
 */
export const SYMBOL_NAMESPACE = 'wikistow.symbol';

/** An icon's name in the icon set, as Lucide writes it: `square-terminal`. */
export const SymbolName = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

const StoredSymbol = z.looseObject({ format: z.literal(1), name: SymbolName });

/**
 * A folder's or space's icon from the icon set, by name, or null for none:
 * anything else counts as none, so it shows its emoji. Whether this app's
 * icon set has the name is for the app to check.
 */
export function folderSymbolOf({ extensions }: { extensions: Extensions }): string | null {
  const stored = StoredSymbol.safeParse(extensions[SYMBOL_NAMESPACE]);
  return stored.success ? stored.data.name : null;
}

/** The `extensions` change that sets a folder's or space's icon, or removes it with null. */
export function folderSymbolChange(name: string | null): {
  [SYMBOL_NAMESPACE]: { format: 1; name: string } | null;
} {
  return { [SYMBOL_NAMESPACE]: name === null ? null : { format: 1, name: SymbolName.parse(name) } };
}
