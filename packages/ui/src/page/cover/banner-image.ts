import {
  BANNER_MAX_PIXELS,
  BANNER_MAX_UPLOAD,
  bannerName,
  fitWithin,
  imageSize,
} from '@wikistow/client/pictures';
import { i18n } from '../../i18n';

/** Why an image can't be used, in this app's words: the `page` catalog's `cover.image`. */
const refused = (
  why:
    | 'tooBig'
    | 'bannerType'
    | 'iconType'
    | 'tooManyPixels'
    | 'unreadable'
    | 'cantResize'
    | 'tooDetailed'
    | 'svgRefused',
) => i18n.t(`cover.image.${why}`, { ns: 'page' });

/**
 * The format to keep an encoded banner in: WebP, unless the browser wrote
 * something else for it (one that can't encode WebP falls back to PNG),
 * when JPEG keeps it small instead.
 */
const bannerFormat = (written: string | undefined) => (written === 'image/webp' ? 'webp' : 'jpeg');

export const toBlob = (canvas: HTMLCanvasElement, type: string) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.85));

/**
 * An image file made ready for a banner, before it is encrypted: scaled
 * down to `BANNER_MAX_SIZE` and encoded afresh as WebP (or JPEG), which
 * also drops whatever metadata the file carried, a location included.
 */
export async function bannerImage(
  file: Blob,
): Promise<{ name: string; mediaType: string; bytes: Uint8Array }> {
  if (file.size > BANNER_MAX_UPLOAD) throw new Error(refused('tooBig'));
  const declared = imageSize(new Uint8Array(await file.arrayBuffer()));
  if (!declared) throw new Error(refused('bannerType'));
  if (declared.width * declared.height > BANNER_MAX_PIXELS)
    throw new Error(refused('tooManyPixels'));
  // Decoded in full, which the limit above bounds: resizing while decoding
  // would squash a photo that its EXIF orientation turns.
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error(refused('unreadable'));
  });
  try {
    const size = fitWithin(bitmap);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error(refused('cantResize'));
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    const webp = await toBlob(canvas, 'image/webp');
    const format = bannerFormat(webp?.type);
    const encoded = format === 'webp' ? webp : await toBlob(canvas, 'image/jpeg');
    if (!encoded) throw new Error(refused('cantResize'));
    return {
      name: bannerName(`image/${format}`),
      mediaType: `image/${format}`,
      bytes: new Uint8Array(await encoded.arrayBuffer()),
    };
  } finally {
    bitmap.close();
  }
}
