// How a folder's or space's picture is kept in its encrypted metadata
// (protocol section 5.5): an image, already resized and encoded, and an
// icon of the icon set, by name. Apart from `metadata.ts`, which needs
// libsodium, so the phone's screens can read a picture before it is ready.
import { Base64 } from '@wikistow/contracts';
import { z } from 'zod';
import { CryptoError } from './errors.ts';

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

/** An icon image, already resized and encoded. */
export type FolderIcon = { mediaType: IconMediaType; bytes: Uint8Array };

/** `bytes` as base64, with padding; `url` for base64url without it (section 3.2). */
function base64(bytes: Uint8Array, url: boolean): string {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  const plain = btoa(text);
  return url ? plain.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '') : plain;
}

/**
 * The `extensions` change that sets a folder's or space's image, or removes
 * it with null: extensions are merged, so a removed one is written as null.
 * Throws for an image readers would not show.
 */
export function folderIconChange(icon: FolderIcon | null): {
  [ICON_NAMESPACE]: { format: 1; mediaType: IconMediaType; data: string } | null;
} {
  const size = icon?.bytes.length ?? 0;
  if (icon && (!ICON_MEDIA_TYPES.includes(icon.mediaType) || size === 0 || size > ICON_MAX_BYTES)) {
    throw new CryptoError('malformed', 'An icon must be a WebP, JPEG or PNG of at most 16 KB');
  }
  return {
    [ICON_NAMESPACE]: icon && {
      format: 1,
      mediaType: icon.mediaType,
      data: base64(icon.bytes, true),
    },
  };
}

/** An icon image as a `data:` address, to show before it is kept. */
export const iconAddress = (icon: FolderIcon) =>
  `data:${icon.mediaType};base64,${base64(icon.bytes, false)}`;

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

// The sizes an uploaded image is made ready in, as every app makes it: a
// banner or an icon, resized on the device and encoded afresh, which drops
// whatever metadata the file carried (section 5.5).

/** The largest banner image kept, in pixels, each way. */
export const BANNER_MAX_SIZE = 1600;

/** Files larger than this aren't decoded at all. */
export const BANNER_MAX_UPLOAD = 25 * 1024 * 1024;

/** Nor are images with more pixels than this, however small the file. */
export const BANNER_MAX_PIXELS = 50_000_000;

/** An image's size in pixels. */
export type Size = { width: number; height: number };

// JPEG's start-of-frame markers, which carry the image's size; not DHT, JPG or DAC.
const JPEG_FRAMES = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

const ascii = (bytes: Uint8Array, at: number, text: string) =>
  bytes.length >= at + text.length &&
  bytes.subarray(at, at + text.length).every((byte, i) => byte === text.charCodeAt(i));

/**
 * The size a PNG, JPEG, WebP or GIF declares in its header, read without
 * decoding it. Null for anything else, or a header cut short.
 */
export function imageSize(bytes: Uint8Array): Size | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const has = (end: number) => end <= bytes.length;
  const u16 = (at: number, little = false) => (has(at + 2) ? view.getUint16(at, little) : 0);
  const u24 = (at: number) => u16(at, true) + ((bytes[at + 2] ?? 0) << 16);
  const sized = (width: number, height: number) =>
    width > 0 && height > 0 ? { width, height } : null;

  if (ascii(bytes, 0, '\x89PNG\r\n\x1a\n') && ascii(bytes, 12, 'IHDR') && has(24))
    return sized(view.getUint32(16), view.getUint32(20));
  if (ascii(bytes, 0, 'GIF87a') || ascii(bytes, 0, 'GIF89a')) {
    // Browsers grow the canvas to fit a first frame larger than the screen
    // the header declares, so walk the blocks to that frame's descriptor.
    // Later frames are cropped to the canvas, so they can't grow it.
    const packed = bytes[10] ?? 0;
    let at = 13 + (packed & 0x80 ? 3 << ((packed & 7) + 1) : 0);
    while (has(at + 2) && bytes[at] === 0x21) {
      // An extension: its label, then data sub-blocks up to an empty one.
      at += 2;
      while (has(at + 1) && bytes[at] !== 0) at += 1 + (bytes[at] ?? 0);
      at += 1;
    }
    if (bytes[at] !== 0x2c || !has(at + 9)) return null;
    return sized(
      Math.max(u16(6, true), u16(at + 1, true) + u16(at + 5, true)),
      Math.max(u16(8, true), u16(at + 3, true) + u16(at + 7, true)),
    );
  }
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) {
    if (ascii(bytes, 12, 'VP8 ')) return sized(u16(26, true) & 0x3fff, u16(28, true) & 0x3fff);
    if (ascii(bytes, 12, 'VP8L') && has(25)) {
      const bits = view.getUint32(21, true);
      return sized((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    if (ascii(bytes, 12, 'VP8X') && has(30)) return sized(u24(24) + 1, u24(27) + 1);
    return null;
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    // Walk the segments to the first frame header.
    let at = 2;
    while (has(at + 2) && bytes[at] === 0xff) {
      const marker = bytes[at + 1] ?? 0;
      if (JPEG_FRAMES.has(marker)) return sized(u16(at + 7), u16(at + 5));
      // A fill byte, a marker that stands alone, or a segment with its length.
      if (marker === 0xff) at += 1;
      else if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) at += 2;
      else at += 2 + u16(at + 2);
    }
  }
  return null;
}

/** The size to draw an image at: within `max` each way, never enlarged, its shape kept. */
export function fitWithin({ width, height }: Size, max = BANNER_MAX_SIZE): Size {
  const scale = Math.min(1, max / width, max / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** The largest icon kept, in pixels, each way: twice the 72 px page badge. */
export const ICON_SIZE = 144;

/** The size an icon is tried at when, at `ICON_SIZE`, it is over `ICON_MAX_BYTES`. */
export const ICON_SMALLER_SIZE = 96;

/** The name a banner of `mediaType` is kept under: `Banner.webp`. */
export const bannerName = (mediaType: 'image/webp' | 'image/jpeg') =>
  mediaType === 'image/webp' ? 'Banner.webp' : 'Banner.jpg';

/** The name an icon of `mediaType` is kept under: `Icon.webp`. */
export const iconName = (mediaType: IconMediaType) =>
  `Icon.${mediaType.slice('image/'.length).replace('jpeg', 'jpg')}`;
