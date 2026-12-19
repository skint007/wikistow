// An image the person picked, made ready for a banner or an icon on the
// phone (#1363), as the web makes it (`packages/ui/src/page/cover/
// banner-image.ts`, `icon-image.ts`): refused past the web's limits before
// it is decoded, then decoded to fit, never enlarged, and encoded afresh,
// which drops whatever metadata the file carried, a location included. The
// phone's own decoder and encoder come in as `ImageTools`, so this runs in
// Node's tests.
import {
  BANNER_MAX_PIXELS,
  BANNER_MAX_SIZE,
  BANNER_MAX_UPLOAD,
  ICON_MAX_BYTES,
  ICON_SIZE,
  ICON_SMALLER_SIZE,
  bannerName,
  iconName,
  imageSize,
  type IconMediaType,
} from '@wikistow/client/pictures';
import type { Words } from './words';

/** Why an image can't be used. */
export type Refusal = 'tooBig' | 'type' | 'tooManyPixels' | 'unreadable' | 'tooDetailed';

/** An image this app can't use, and why; `refusalText` says it. */
export class ImageRefused extends Error {
  readonly why: Refusal;
  constructor(why: Refusal) {
    super(`Image refused: ${why}`);
    this.why = why;
  }
}

/** A format the phone encodes in. */
export type Encoding = 'webp' | 'jpeg' | 'png';

/** What the phone does with a picked image. */
export interface ImageTools {
  /**
   * The file's bytes; throws `ImageRefused('tooBig')` past `max`, having
   * read no more than that and a piece.
   */
  read: (max: number) => Promise<Uint8Array>;
  /**
   * The image decoded to fit `max` pixels each way, turned as its EXIF
   * orientation says and never enlarged, then encoded as `format` at
   * `quality` (0 to 1). Throws where it can't decode or encode it.
   */
  encode: (max: number, format: Encoding, quality: number) => Promise<Uint8Array>;
  /**
   * The size the phone's photos give for it, used only for a HEIC or HEIF
   * photo, whose header this app doesn't read; null where they give none.
   */
  size: { width: number; height: number } | null;
}

// The brands of an ISO media file that hold a HEIF image, as iPhones and
// many Android phones take their photos.
const HEIF_BRANDS = new Set([
  'heic',
  'heix',
  'heim',
  'heis',
  'hevc',
  'hevx',
  'mif1',
  'msf1',
  'avif',
]);

/** Whether `bytes` start a HEIF image (HEIC or AVIF), by its `ftyp` box's brand. */
export const isHeif = (bytes: Uint8Array) =>
  bytes.length >= 12 &&
  String.fromCharCode(...bytes.subarray(4, 8)) === 'ftyp' &&
  HEIF_BRANDS.has(String.fromCharCode(...bytes.subarray(8, 12)));

/** A banner or icon ready to upload or keep, before it is encrypted. */
export type ReadyImage<T extends string = string> = {
  name: string;
  mediaType: T;
  bytes: Uint8Array;
};

// As the web's canvas writes them.
const QUALITY = 0.85;

/**
 * The file's declared size, read from its header without decoding it, once
 * it is within the web's limits: a PNG, JPEG, WebP or GIF, or a phone's
 * HEIF photo, of at most 25 MB and 50 megapixels.
 */
async function checked(tools: ImageTools) {
  const bytes = await tools.read(BANNER_MAX_UPLOAD);
  if (bytes.length > BANNER_MAX_UPLOAD) throw new ImageRefused('tooBig');
  // A HEIF photo goes by the size the phone's photos give, which the
  // phone's own decoder reads too; the web's browser hands it over as JPEG.
  const declared = imageSize(bytes) ?? (isHeif(bytes) ? tools.size : null);
  if (!declared) throw new ImageRefused('type');
  if (declared.width * declared.height > BANNER_MAX_PIXELS) {
    throw new ImageRefused('tooManyPixels');
  }
}

/** The first of `formats` the phone encodes the image in, at `max`. */
async function encoded<F extends Encoding>(
  tools: ImageTools,
  max: number,
  formats: readonly F[],
): Promise<{ format: F; bytes: Uint8Array }> {
  for (const format of formats) {
    try {
      return { format, bytes: await tools.encode(max, format, QUALITY) };
    } catch {
      // Not in this format: the next, and none at all is a file it can't open.
    }
  }
  throw new ImageRefused('unreadable');
}

/**
 * An image made ready for a banner: fit within `BANNER_MAX_SIZE` and
 * encoded afresh as WebP, or JPEG where the phone can't write WebP.
 */
export async function bannerImage(
  tools: ImageTools,
): Promise<ReadyImage<'image/webp' | 'image/jpeg'>> {
  await checked(tools);
  const { format, bytes } = await encoded(tools, BANNER_MAX_SIZE, ['webp', 'jpeg'] as const);
  const mediaType = `image/${format}` as const;
  return { name: bannerName(mediaType), mediaType, bytes };
}

/**
 * An image made ready for an icon: fit within `ICON_SIZE`, or
 * `ICON_SMALLER_SIZE` where that is over `ICON_MAX_BYTES`, and encoded
 * afresh as WebP, or PNG, which keeps a clear background, where the phone
 * can't write WebP.
 */
export async function iconImage(tools: ImageTools): Promise<ReadyImage<IconMediaType>> {
  await checked(tools);
  for (const max of [ICON_SIZE, ICON_SMALLER_SIZE]) {
    const { format, bytes } = await encoded(tools, max, ['webp', 'png'] as const);
    if (bytes.length > 0 && bytes.length <= ICON_MAX_BYTES) {
      const mediaType: IconMediaType = `image/${format}`;
      return { name: iconName(mediaType), mediaType, bytes };
    }
  }
  throw new ImageRefused('tooDetailed');
}

/** What a refusal says, in the language shown; null for any other failure. */
export function refusalText(words: Words, error: unknown): string | null {
  if (!(error instanceof ImageRefused)) return null;
  switch (error.why) {
    case 'tooBig':
      return words.looks.imageTooBig;
    case 'tooManyPixels':
      return words.looks.imageTooManyPixels;
    case 'type':
      return words.pictures.imageType;
    case 'unreadable':
      return words.pictures.imageUnreadable;
    case 'tooDetailed':
      return words.pictures.imageTooDetailed;
  }
}
