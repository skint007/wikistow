import { describe, expect, it } from 'vite-plus/test';
import {
  BANNER_MAX_SIZE,
  ICON_MAX_BYTES,
  ICON_SIZE,
  ICON_SMALLER_SIZE,
} from '@wikistow/client/pictures';
import {
  bannerImage,
  iconImage,
  ImageRefused,
  refusalText,
  type Encoding,
  type ImageTools,
} from '../src/image-prep.ts';
import { wordsFor } from '../src/words.ts';

const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
/** A PNG's header, declaring `width` by `height`. */
const png = (width: number, height: number) =>
  new Uint8Array([
    ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    ...u32(13),
    ...[0x49, 0x48, 0x44, 0x52],
    ...u32(width),
    ...u32(height),
  ]);

/** A phone that encodes into `sizes[format]` bytes, or can't encode `refuses`. */
function phone(
  file: Uint8Array,
  {
    sizes = {},
    refuses = [],
  }: { sizes?: Partial<Record<Encoding, (max: number) => number>>; refuses?: Encoding[] } = {},
) {
  const asked: { max: number; format: Encoding; quality: number }[] = [];
  const tools: ImageTools = {
    size: null,
    read: async (max) => {
      if (file.length > max) throw new ImageRefused('tooBig');
      return file;
    },
    encode: async (max, format, quality) => {
      asked.push({ max, format, quality });
      if (refuses.includes(format)) throw new Error('cannot');
      return new Uint8Array(sizes[format]?.(max) ?? 100);
    },
  };
  return { tools, asked };
}

const refusal = async (made: Promise<unknown>) =>
  made.then(
    () => null,
    (error: unknown) => (error instanceof ImageRefused ? error.why : 'other'),
  );

describe('a banner made ready', () => {
  it('is decoded to fit the banner’s size and encoded afresh as WebP', async () => {
    const { tools, asked } = phone(png(4000, 3000));
    const ready = await bannerImage(tools);
    expect(ready.name).toBe('Banner.webp');
    expect(ready.mediaType).toBe('image/webp');
    expect(asked).toEqual([{ max: BANNER_MAX_SIZE, format: 'webp', quality: 0.85 }]);
  });

  it('is JPEG where the phone can’t write WebP', async () => {
    const { tools } = phone(png(10, 10), { refuses: ['webp'] });
    expect(await bannerImage(tools)).toMatchObject({ name: 'Banner.jpg', mediaType: 'image/jpeg' });
  });

  it('is refused past the web’s limits, before it is decoded', async () => {
    const huge = phone(png(10_000, 5_001));
    expect(await refusal(bannerImage(huge.tools))).toBe('tooManyPixels');
    expect(huge.asked).toEqual([]);
    const notImage = phone(new TextEncoder().encode('<svg/>'));
    expect(await refusal(bannerImage(notImage.tools))).toBe('type');
    expect(notImage.asked).toEqual([]);
    const big = phone(new Uint8Array(25 * 1024 * 1024 + 1));
    expect(await refusal(bannerImage(big.tools))).toBe('tooBig');
  });

  it('takes a phone’s HEIF photo by the size its photos give', async () => {
    const heic = new Uint8Array([0, 0, 0, 24, ...new TextEncoder().encode('ftypheic'), 0, 0, 0, 0]);
    const unsized = phone(heic);
    expect(await refusal(bannerImage(unsized.tools))).toBe('type');
    const sized = phone(heic);
    expect(
      await bannerImage({ ...sized.tools, size: { width: 4032, height: 3024 } }),
    ).toMatchObject({
      mediaType: 'image/webp',
    });
    const huge = phone(heic);
    expect(
      await refusal(bannerImage({ ...huge.tools, size: { width: 10_000, height: 6_000 } })),
    ).toBe('tooManyPixels');
    // Not every ISO media file is a photo.
    const video = phone(
      new Uint8Array([0, 0, 0, 24, ...new TextEncoder().encode('ftypisom'), 0, 0, 0, 0]),
    );
    expect(await refusal(bannerImage({ ...video.tools, size: { width: 10, height: 10 } }))).toBe(
      'type',
    );
  });

  it('is refused where the phone can’t open it', async () => {
    const { tools } = phone(png(10, 10), { refuses: ['webp', 'jpeg'] });
    expect(await refusal(bannerImage(tools))).toBe('unreadable');
  });
});

describe('an icon made ready', () => {
  it('fits the icon’s size, as WebP', async () => {
    const { tools, asked } = phone(png(1000, 1000));
    expect(await iconImage(tools)).toMatchObject({ name: 'Icon.webp', mediaType: 'image/webp' });
    expect(asked.map((each) => each.max)).toEqual([ICON_SIZE]);
  });

  it('is made smaller where it is over the size kept, and refused if it still is', async () => {
    const detailed = phone(png(1000, 1000), {
      sizes: { webp: (max) => (max === ICON_SIZE ? ICON_MAX_BYTES + 1 : ICON_MAX_BYTES) },
    });
    expect((await iconImage(detailed.tools)).bytes.length).toBe(ICON_MAX_BYTES);
    expect(detailed.asked.map((each) => each.max)).toEqual([ICON_SIZE, ICON_SMALLER_SIZE]);
    const noisy = phone(png(1000, 1000), { sizes: { webp: () => ICON_MAX_BYTES + 1 } });
    expect(await refusal(iconImage(noisy.tools))).toBe('tooDetailed');
  });

  it('is PNG, which keeps a clear background, where the phone can’t write WebP', async () => {
    const { tools } = phone(png(10, 10), { refuses: ['webp'] });
    expect(await iconImage(tools)).toMatchObject({ name: 'Icon.png', mediaType: 'image/png' });
  });
});

describe('what a refusal says', () => {
  it('says each in the language shown, and nothing for another failure', () => {
    const words = wordsFor('en');
    expect(refusalText(words, new ImageRefused('tooBig'))).toBe(words.looks.imageTooBig);
    expect(refusalText(words, new ImageRefused('type'))).toBe(words.pictures.imageType);
    expect(refusalText(words, new ImageRefused('tooDetailed'))).toBe(
      words.pictures.imageTooDetailed,
    );
    expect(refusalText(words, new Error('x'))).toBeNull();
  });
});
