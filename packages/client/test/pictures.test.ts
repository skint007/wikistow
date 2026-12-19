import { describe, expect, it } from 'vite-plus/test';
import { fromBase64, toBase64 } from '../src/encoding.ts';
import {
  BANNER_MAX_SIZE,
  bannerName,
  fitWithin,
  folderIconChange,
  ICON_MAX_BYTES,
  ICON_NAMESPACE,
  iconAddress,
  iconName,
  imageSize,
  storedIcon,
} from '../src/pictures.ts';

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(
    parts.flatMap((part) =>
      typeof part === 'string' ? Array.from(part, (char) => char.charCodeAt(0)) : part,
    ),
  );
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le16 = (n: number) => [n & 255, (n >>> 8) & 255];

describe('the size an image declares', () => {
  it('reads a PNG’s', () => {
    const png = bytes('\x89PNG\r\n\x1a\n', u32(13), 'IHDR', u32(640), u32(480));
    expect(imageSize(png)).toEqual({ width: 640, height: 480 });
    expect(imageSize(png.subarray(0, 20))).toBeNull();
  });

  it('reads a JPEG’s from its first frame, past the segments before it', () => {
    const jpeg = bytes(
      [0xff, 0xd8],
      [0xff, 0xe1, 0, 6],
      'Exif',
      [0xff, 0xc0, 0, 17, 8],
      [3, 0xc0], // height 960
      [5, 0x00], // width 1280
    );
    expect(imageSize(jpeg)).toEqual({ width: 1280, height: 960 });
  });

  it('reads a WebP’s and a GIF’s', () => {
    const lossy = new Uint8Array(30);
    lossy.set(bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8 '));
    lossy.set(le16(300), 26);
    lossy.set(le16(200), 28);
    expect(imageSize(lossy)).toEqual({ width: 300, height: 200 });
    const gif = bytes(
      'GIF89a',
      le16(10),
      le16(20),
      [0, 0, 0],
      [0x2c],
      le16(0),
      le16(0),
      le16(10),
      le16(20),
      [0],
    );
    expect(imageSize(gif)).toEqual({ width: 10, height: 20 });
  });

  it('is null for anything else', () => {
    expect(imageSize(bytes('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(imageSize(new Uint8Array())).toBeNull();
  });
});

describe('the size an image is kept at', () => {
  it('fits within the most each way, its shape kept, never enlarged', () => {
    expect(fitWithin({ width: 4000, height: 3000 })).toEqual({
      width: BANNER_MAX_SIZE,
      height: 1200,
    });
    expect(fitWithin({ width: 300, height: 3000 }, 144)).toEqual({ width: 14, height: 144 });
    expect(fitWithin({ width: 100, height: 50 })).toEqual({ width: 100, height: 50 });
  });

  it('names each kind of file as the apps do', () => {
    expect([bannerName('image/webp'), bannerName('image/jpeg')]).toEqual([
      'Banner.webp',
      'Banner.jpg',
    ]);
    expect([iconName('image/webp'), iconName('image/jpeg'), iconName('image/png')]).toEqual([
      'Icon.webp',
      'Icon.jpg',
      'Icon.png',
    ]);
  });
});

describe('a folder’s or space’s image as kept', () => {
  it('writes the bytes as base64url, as the client writes every value', () => {
    for (const length of [1, 2, 3, 4, 255, 256, ICON_MAX_BYTES]) {
      const icon = new Uint8Array(length).map((_, at) => (at * 37 + length) & 255);
      const change = folderIconChange({ mediaType: 'image/webp', bytes: icon });
      expect(change[ICON_NAMESPACE]).toEqual({
        format: 1,
        mediaType: 'image/webp',
        data: toBase64(icon),
      });
      expect(fromBase64(storedIcon(change)?.data ?? '')).toEqual(icon);
    }
  });

  it('refuses what readers wouldn’t show, and removes with null', () => {
    expect(() => folderIconChange({ mediaType: 'image/png', bytes: new Uint8Array() })).toThrow();
    expect(() =>
      folderIconChange({ mediaType: 'image/png', bytes: new Uint8Array(ICON_MAX_BYTES + 1) }),
    ).toThrow();
    expect(() =>
      folderIconChange({ mediaType: 'image/gif' as never, bytes: new Uint8Array(3) }),
    ).toThrow();
    expect(folderIconChange(null)).toEqual({ [ICON_NAMESPACE]: null });
  });

  it('reads back only an image of an accepted type and size', () => {
    expect(
      storedIcon({ [ICON_NAMESPACE]: { format: 1, mediaType: 'image/png', data: 'AAAA' } }),
    ).toEqual({
      mediaType: 'image/png',
      data: 'AAAA',
    });
    expect(
      storedIcon({ [ICON_NAMESPACE]: { format: 1, mediaType: 'image/svg+xml', data: 'AAAA' } }),
    ).toBeNull();
    expect(
      storedIcon({ [ICON_NAMESPACE]: { format: 2, mediaType: 'image/png', data: 'AAAA' } }),
    ).toBeNull();
    expect(
      storedIcon({
        [ICON_NAMESPACE]: { format: 1, mediaType: 'image/png', data: 'A'.repeat(24_000) },
      }),
    ).toBeNull();
    expect(storedIcon({})).toBeNull();
  });

  it('shows one not yet kept as a data address', () => {
    expect(iconAddress({ mediaType: 'image/png', bytes: new Uint8Array([0xfb, 0xff]) })).toBe(
      'data:image/png;base64,+/8=',
    );
  });
});
