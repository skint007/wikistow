import { describe, expect, it } from 'vite-plus/test';
import {
  FOLDER_TINTS,
  BANNER_PRESETS,
  ICON_NAMESPACE,
  SYMBOL_NAMESPACE,
  coverOf,
  folderIconChange,
  type NodeMetadata,
} from '@wikistow/client';
import {
  bandStyle,
  coverHtml,
  coverImages,
  coverShown,
  PRESET_COLOURS,
  PRESET_NAMES,
  PRESETS,
} from '../src/cover.ts';
import {
  DEFAULT_CHOICE,
  ICON_KEY,
  choiceImage,
  SYMBOL_KEY,
  TINTS,
  folderChoice,
  folderLookChanges,
  picked,
  storedImage,
  tintOf,
} from '../src/looks.ts';
import { coverSwatch, PALETTES, tokensCss } from '../src/palettes.ts';

const metadata = (fields: Partial<NodeMetadata> = {}): NodeMetadata => ({
  format: { major: 1, minor: 0 },
  name: 'Garden',
  extensions: {},
  ...fields,
});
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

describe('a folder’s look', () => {
  it('knows the client’s tints and extensions', () => {
    expect([...TINTS]).toEqual([...FOLDER_TINTS]);
    expect([ICON_KEY, SYMBOL_KEY]).toEqual([ICON_NAMESPACE, SYMBOL_NAMESPACE]);
  });

  it('shows a tint it doesn’t know as blue', () => {
    expect(tintOf('green')).toBe('green');
    expect(tintOf('teal')).toBe('blue');
    expect(tintOf(undefined)).toBe('blue');
  });

  it('paints each tint, and the band’s swatch, in the palette shown', () => {
    expect(PALETTES.light.folder.blue).toBe('#e4eeff');
    expect(PALETTES.slate.folder.blue).toBe('rgba(96, 165, 250, 0.17)');
    // Light's band reads peach, its first glow, then cream, as the old fixed swatch did.
    expect(PALETTES.light.cover).toEqual(['#ffe8cc', '#ffd8a8', '#fff4e6']);
    expect(PALETTES.slate.cover).toHaveLength(3);
    expect(coverSwatch('none')).toEqual([]);
  });

  it('shows the folder’s own image as written by the client, and nothing else', () => {
    const image = storedImage(
      metadata({ extensions: folderIconChange({ mediaType: 'image/png', bytes: PNG }) }),
    );
    expect(image).toBe(`data:image/png;base64,${btoa(String.fromCharCode(...PNG))}`);
    const wrong = (stored: NodeMetadata['extensions'][string]) =>
      storedImage(metadata({ extensions: { [ICON_KEY]: stored } }));
    expect(wrong({ format: 1, mediaType: 'image/svg+xml', data: 'AAAA' })).toBeNull();
    expect(wrong({ format: 1, mediaType: 'image/png', data: 'AA")A' })).toBeNull();
    expect(wrong({ format: 2, mediaType: 'image/png', data: 'AAAA' })).toBeNull();
    expect(wrong({ format: 1, mediaType: 'image/png', data: 'A'.repeat(24_000) })).toBeNull();
    expect(wrong(null)).toBeNull();
  });

  it('starts from ⭐ on blue where the folder names neither', () => {
    expect(folderChoice(metadata())).toEqual(DEFAULT_CHOICE);
  });

  it('saves the emoji and tint, and drops the icon or image only where one was', () => {
    const current = metadata({
      emoji: '🌱',
      tint: 'green',
      extensions: { [SYMBOL_KEY]: { format: 1, name: 'leaf' }, kept: true },
    });
    const look = folderChoice(current);
    expect(folderLookChanges(current, look)).toBeNull();
    expect(folderLookChanges(current, { ...look, tint: 'pink' })).toEqual({
      emoji: '🌱',
      tint: 'pink',
      extensions: {},
    });
    expect(folderLookChanges(current, { ...look, emoji: '🌻', symbol: null })).toEqual({
      emoji: '🌻',
      tint: 'green',
      extensions: { [SYMBOL_KEY]: null },
    });
  });

  it('starts from the folder’s icon, and saves another chosen, dropping its image', () => {
    const current = metadata({
      extensions: {
        [SYMBOL_KEY]: { format: 1, name: 'leaf' },
        ...folderIconChange({ mediaType: 'image/png', bytes: PNG }),
      },
    });
    const look = folderChoice(current);
    expect(look).toMatchObject({ symbol: 'leaf', image: 'kept' });
    expect(folderLookChanges(current, { ...look, symbol: 'sprout', image: null })).toEqual({
      emoji: '⭐',
      tint: 'blue',
      extensions: { [SYMBOL_KEY]: { format: 1, name: 'sprout' }, [ICON_KEY]: null },
    });
    // An icon the folder names wrongly counts as none.
    expect(
      folderChoice(metadata({ extensions: { [SYMBOL_KEY]: { format: 1, name: 'Not A Name' } } }))
        .symbol,
    ).toBeNull();
  });

  it('keeps the image while it can’t change, as offline', () => {
    const current = folderChoice(
      metadata({ extensions: folderIconChange({ mediaType: 'image/png', bytes: PNG }) }),
    );
    expect(current.image).toBe('kept');
    const next = { ...current, emoji: '🌻', symbol: null, image: null };
    expect(picked(current, next, true).image).toBe('kept');
    expect(picked(current, next, false).image).toBeNull();
  });

  it('keeps the icon an image picked online would replace, once it can’t change', () => {
    const current = folderChoice(
      metadata({ extensions: { [SYMBOL_KEY]: { format: 1, name: 'leaf' } } }),
    );
    const icon = { mediaType: 'image/webp' as const, bytes: new Uint8Array([1]) };
    const next = { ...current, symbol: null, image: { icon, address: 'data:x' } };
    expect(picked(current, next, true)).toEqual(current);
    expect(picked(current, next, false)).toBe(next);
    // An icon removed by choice stays removed.
    expect(picked(current, { ...current, symbol: null }, true).symbol).toBeNull();
  });

  it('writes an image picked in place of the icon, and shows it before it is saved', () => {
    const current = metadata({ extensions: { [SYMBOL_KEY]: { format: 1, name: 'leaf' } } });
    const icon = { mediaType: 'image/webp' as const, bytes: new Uint8Array([1, 2, 3]) };
    const look = { ...folderChoice(current), symbol: null, image: { icon, address: 'data:x' } };
    expect(choiceImage(look, current)).toBe('data:x');
    expect(folderLookChanges(current, look)).toEqual({
      emoji: '⭐',
      tint: 'blue',
      extensions: {
        [SYMBOL_KEY]: null,
        ...folderIconChange(icon),
      },
    });
    const kept = metadata({ extensions: folderIconChange({ mediaType: 'image/png', bytes: PNG }) });
    expect(choiceImage(folderChoice(kept), kept)).toBe(storedImage(kept));
    expect(folderLookChanges(kept, { ...folderChoice(kept), image: null })?.extensions).toEqual({
      [ICON_KEY]: null,
    });
  });
});

describe('a page’s cover', () => {
  const attachments = [
    { id: 'band', name: 'Banner.webp', mediaType: 'image/webp', size: 3 },
    { id: 'face', name: 'Icon.png', mediaType: 'image/png', size: 3 },
    { id: 'odd', name: 'x.svg', mediaType: 'image/svg+xml', size: 3 },
  ];
  const cover = (written: object) =>
    coverOf({
      extensions: { 'wikistow.cover': { format: 1, ...written } },
      attachments: attachments.map((a) => ({ ...a, key: 'k', blobHash: 'h' })) as never,
    });

  it('has the client’s presets, in its order', () => {
    expect(PRESET_NAMES).toEqual([...BANNER_PRESETS]);
    expect(Object.keys(PRESET_COLOURS)).toEqual([...BANNER_PRESETS]);
  });

  it('names the images it shows, its banner’s and its icon’s', () => {
    expect(
      coverImages(
        cover({
          banner: { kind: 'image', attachmentId: 'band', focal: 30 },
          icon: { attachmentId: 'face' },
        }),
      ),
    ).toEqual(['band', 'face']);
    expect(coverImages(cover({ banner: { kind: 'preset', name: 'ocean' } }))).toEqual([]);
  });

  it('shows an image only of a type the band and badge take, and only once fetched', () => {
    const images = new Map([
      ['band', 'data:image/webp;base64,AAAA'],
      ['odd', 'data:image/svg+xml;base64,AAAA'],
    ]);
    const shown = coverShown(
      cover({
        banner: { kind: 'image', attachmentId: 'band', focal: 30 },
        icon: { attachmentId: 'face' },
      }),
      images,
      attachments,
    );
    expect(shown.bannerImage).toBe('data:image/webp;base64,AAAA');
    expect(shown.iconImage).toBeNull();
    const svg = coverShown(cover({ icon: { attachmentId: 'odd' } }), images, attachments);
    expect(svg.iconImage).toBeNull();
  });

  it('draws the band as the web does: its preset, or its image at its height, focal point and fade', () => {
    expect(bandStyle({ kind: 'preset', name: 'ocean' }, null)).toContain(PRESETS.ocean);
    const image = bandStyle(
      { kind: 'image', attachmentId: 'band' as never, focal: 30, height: 50, fade: 20 },
      'data:image/webp;base64,AAAA',
    );
    expect(image).toContain('height:208.00px');
    expect(image).toContain('calc(100% - 20%)');
    expect(image).toContain('url("data:image/webp;base64,AAAA")');
    expect(image).toContain('center 30%');
    // Not fetched: the theme's gradient, at the image's height.
    const waiting = bandStyle(
      { kind: 'image', attachmentId: 'band' as never, focal: 30, height: 50 },
      null,
    );
    expect(waiting).toContain('height:208.00px');
    expect(waiting).not.toContain('url(');
    // The palette's own band, which the reader page's tokens set for the palette shown.
    expect(waiting).toContain('background:var(--cover);');
    expect(tokensCss('slate')).toContain('--cover: radial-gradient(circle at 20% 35%');
  });

  it('puts the page’s image in its badge, else its icon, else its emoji, else none', () => {
    const words = { badgeEmoji: 'Page emoji {{emoji}}', badgeImage: 'Page image' };
    const theme = { kind: 'theme' } as const;
    expect(
      coverHtml(
        { banner: theme, bannerImage: null, iconImage: 'data:image/png;base64,AA==' },
        '🌱',
        words,
      ),
    ).toContain('<img src="data:image/png;base64,AA==" alt="Page image">');
    expect(coverHtml({ banner: theme, bannerImage: null, iconImage: null }, '🌱', words)).toContain(
      'aria-label="Page emoji 🌱"',
    );
    const svg = '<svg role="img" aria-label="Page icon leaf"></svg>';
    const withIcon = coverHtml(
      { banner: theme, bannerImage: null, iconImage: null, symbol: svg },
      '🌱',
      words,
    );
    expect(withIcon).toContain(`<span class="badge symbol">${svg}</span>`);
    expect(withIcon).not.toContain('Page emoji');
    expect(
      coverHtml(
        { banner: theme, bannerImage: null, iconImage: 'data:image/png;base64,AA==', symbol: svg },
        '🌱',
        words,
      ),
    ).not.toContain('<svg');
    expect(
      coverHtml({ banner: theme, bannerImage: null, iconImage: null }, null, words),
    ).not.toContain('badge');
  });

  it('draws a band only for a banner that is set, not the palette’s own (#1502)', () => {
    const words = { badgeEmoji: 'Page emoji {{emoji}}', badgeImage: 'Page image' };
    const theme = { kind: 'theme' } as const;
    expect(coverHtml({ banner: theme, bannerImage: null, iconImage: null }, null, words)).toBe('');
    const badgeOnly = coverHtml({ banner: theme, bannerImage: null, iconImage: null }, '🌱', words);
    expect(badgeOnly).toContain('class="cover bare"');
    expect(badgeOnly).not.toContain('style=');
    expect(badgeOnly).toContain('aria-label="Page emoji 🌱"');
    const preset = coverHtml(
      { banner: { kind: 'preset', name: 'ocean' }, bannerImage: null, iconImage: null },
      null,
      words,
    );
    expect(preset).toContain(PRESETS.ocean);
    // An image banner not fetched yet keeps its band's place, in the palette's colours.
    const waiting = coverHtml(
      {
        banner: { kind: 'image', attachmentId: 'band' as never, focal: 30 },
        bannerImage: null,
        iconImage: null,
      },
      null,
      words,
    );
    expect(waiting).toContain('background:var(--cover);');
  });
});
