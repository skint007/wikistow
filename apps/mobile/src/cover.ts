// A page's cover as the phone draws and changes it (#1244), as the web's
// (`packages/ui/src/page/cover/*`): the band, its banner the theme's
// gradient, a preset or an image, and the badge over its bottom edge with
// the page's image or emoji. Kept apart from the screens, so it runs in
// Node's tests.
import type { Banner, BannerPreset, ShownCover } from '@wikistow/client';

/**
 * The palette's own band, from the reader page's tokens (`tokensCss`), and
 * the six presets, as the web's theme names them (`theme.css`).
 */
const THEME_COVER = 'var(--cover)';

export const PRESETS: Record<BannerPreset, string> = {
  sunrise: 'linear-gradient(120deg, #ff9a8b, #ff6a88 45%, #ffd36e)',
  ocean: 'linear-gradient(120deg, #0f4c75, #1b9aaa 55%, #8fd3c7)',
  meadow: 'linear-gradient(120deg, #3a7d44, #8bbf5b 55%, #e9e4a6)',
  lavender: 'linear-gradient(120deg, #6d5bd0, #a78bfa 50%, #f0c4e4)',
  dusk: 'linear-gradient(120deg, #1e1b4b, #7c3aed 55%, #f472b6)',
  stone: 'linear-gradient(120deg, #334155, #64748b 55%, #cbd5e1)',
};

/** The presets, in the web's order (`BANNER_PRESETS`). */
export const PRESET_NAMES = Object.keys(PRESETS) as BannerPreset[];

/** Each preset's colours, first to last, for a native swatch that can't draw a CSS gradient. */
export const PRESET_COLOURS: Record<BannerPreset, readonly string[]> = {
  sunrise: ['#ff9a8b', '#ff6a88', '#ffd36e'],
  ocean: ['#0f4c75', '#1b9aaa', '#8fd3c7'],
  meadow: ['#3a7d44', '#8bbf5b', '#e9e4a6'],
  lavender: ['#6d5bd0', '#a78bfa', '#f0c4e4'],
  dusk: ['#1e1b4b', '#7c3aed', '#f472b6'],
  stone: ['#334155', '#64748b', '#cbd5e1'],
};

// The page behind the band, which an image's fade goes into.
const PAGE = 'var(--background)';

/** The images an `img` or a band may show: those this app's reader decodes, as the web's banner takes. */
const IMAGE_TYPE = /^image\/(png|jpeg|webp|gif)$/;

/**
 * The cover as the reader draws it: its banner, and the `data:` address of
 * its image banner and image icon where fetched (`images`), and only for an
 * image type the band and badge show; otherwise none, which the band and
 * badge draw without.
 */
export function coverShown(
  cover: ShownCover,
  images: ReadonlyMap<string, string>,
  attachments: readonly { id: string; mediaType: string }[],
): { banner: Banner; bannerImage: string | null; iconImage: string | null } {
  const image = (id: string | undefined) => {
    const listed = attachments.find((each) => each.id === id);
    const address = id === undefined ? undefined : images.get(id);
    return listed && address && IMAGE_TYPE.test(listed.mediaType) ? address : null;
  };
  return {
    banner: cover.banner,
    bannerImage: image(cover.banner.kind === 'image' ? cover.banner.attachmentId : undefined),
    iconImage: image(cover.icon?.attachmentId),
  };
}

/** The attachments the cover shows: its image banner and its image icon, as listed. */
export const coverImages = (cover: ShownCover): string[] => {
  const ids: string[] = [];
  if (cover.banner.kind === 'image') ids.push(cover.banner.attachmentId);
  if (cover.icon) ids.push(cover.icon.attachmentId);
  return ids;
};

/**
 * The band's inline style, as the web's `coverStyle` and `bg-cover-band`:
 * 104 px, up to three times that at a height of 100; an image under a veil
 * of the page's colour its bottom `fade` per cent fades into, at its focal
 * point. An image not loaded shows the theme's gradient at its height, so
 * the page doesn't move when it shows.
 */
export function bandStyle(banner: Banner, image: string | null): string {
  const height = banner.kind === 'image' ? (banner.height ?? 0) : 0;
  const size = `height:${(104 + 2.08 * height).toFixed(2)}px;`;
  switch (banner.kind) {
    case 'preset':
      return `${size}background:${PRESETS[banner.name] ?? THEME_COVER};`;
    case 'image': {
      if (!image) return `${size}background:${THEME_COVER};`;
      const fade = banner.fade ?? 0;
      return (
        `${size}background:linear-gradient(transparent calc(100% - ${fade}%), ${PAGE}), url("${image}");` +
        `background-size:cover;background-position:center ${banner.focal}%;`
      );
    }
    default:
      return `${size}background:${THEME_COVER};`;
  }
}

const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char,
  );

/** What the cover says to a screen reader, in the language shown: the web's `cover.badge`. */
export type CoverWords = { badgeEmoji: string; badgeImage: string };

/**
 * The band and its badge, as the web's published view draws them
 * (`CoverBand`, `PageBadge`), the band only where the page has a banner
 * set (a preset or an image): the page's image, else its icon of the icon
 * set, else its emoji, else no badge. `symbol` is the icon's drawing, as
 * SVG markup named for a screen reader (`symbolSvg`), or null where there
 * is none or the phone's set hasn't it, which shows the emoji, as an app
 * whose set doesn't have the icon does (`ShownCover`). `emoji` is shown
 * already.
 */
export function coverHtml(
  cover: {
    banner: Banner;
    bannerImage: string | null;
    iconImage: string | null;
    symbol?: string | null;
  },
  emoji: string | null,
  words: CoverWords,
): string {
  const badge = cover.iconImage
    ? `<span class="badge"><img src="${escape(cover.iconImage)}" alt="${escape(words.badgeImage)}"></span>`
    : cover.symbol
      ? `<span class="badge symbol">${cover.symbol}</span>`
      : emoji
        ? `<span class="badge"><span role="img" aria-label="${escape(
            words.badgeEmoji.replace('{{emoji}}', emoji),
          )}">${escape(emoji)}</span></span>`
        : '';
  // A page with no banner set shows no band (#1502), not the palette's own:
  // its badge alone, if it has one, above the title.
  if (cover.banner.kind === 'theme') return badge ? `<div class="cover bare">${badge}</div>` : '';
  return `<div class="cover${badge ? ' badged' : ''}" style="${escape(bandStyle(cover.banner, cover.bannerImage))}">${badge}</div>`;
}

/** The cover's style, beside the reader's own. */
export const COVER_STYLE = `
.cover { position: relative; margin: -4px -20px 16px; border-radius: 0 0 16px 16px; background-size: cover; }
.cover.badged { margin-bottom: 36px; }
.cover .badge { position: absolute; left: 18px; bottom: -20px; width: 56px; height: 56px; display: grid;
  place-items: center; overflow: hidden; border-radius: 14px; background: var(--card); font-size: 36px; line-height: 1;
  box-shadow: 0 2px 8px rgba(45, 42, 38, 0.18); }
.cover .badge img { width: 100%; height: 100%; object-fit: cover; border-radius: 0; }
.cover .badge.symbol { color: var(--foreground); }
.cover .badge svg { width: 40px; height: 40px; }
.cover.bare { margin: 12px 0 0; border-radius: 0; background: none; }
.cover.bare .badge { position: static; box-shadow: none; background: var(--muted); }
`;
