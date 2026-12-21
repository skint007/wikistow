// The reader page's face (#1500): the web's rounded one (`--font-sans`,
// packages/ui/src/styles/theme.css), SF Rounded where the phone has it and
// Nunito elsewhere. The page may load nothing (`READER_POLICY`), so Nunito
// is in it, as `data:` addresses (`markdown-transformer.js`): the parts a
// public page loads, latin and latin-ext (`PAGE_FONTS`,
// packages/server/src/public-links/fonts.ts), the same pipeline's pages,
// and Cyrillic, for Russian, which the app ships in. Other scripts fall
// back to the system's face.
import latin from '@fontsource-variable/nunito/files/nunito-latin-wght-normal.woff2';
import latinExt from '@fontsource-variable/nunito/files/nunito-latin-ext-wght-normal.woff2';
import cyrillic from '@fontsource-variable/nunito/files/nunito-cyrillic-wght-normal.woff2';
import cyrillicExt from '@fontsource-variable/nunito/files/nunito-cyrillic-ext-wght-normal.woff2';

/** The web's `--font-sans`, but for its CJK face, which the reader leaves to the system. */
export const FONT_STACK =
  'ui-rounded, "SF Pro Rounded", "Nunito Variable", "Nunito", "Varela Round", "Segoe UI", system-ui, sans-serif';

/** Each part of Nunito in the page, by its file, the characters it is for, and its bytes in base64. */
export const READER_FONTS = [
  {
    file: 'nunito-latin-wght-normal.woff2',
    unicodeRange:
      'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD',
    data: latin,
  },
  {
    file: 'nunito-latin-ext-wght-normal.woff2',
    unicodeRange:
      'U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF',
    data: latinExt,
  },
  {
    file: 'nunito-cyrillic-wght-normal.woff2',
    unicodeRange: 'U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116',
    data: cyrillic,
  },
  {
    file: 'nunito-cyrillic-ext-wght-normal.woff2',
    unicodeRange: 'U+0460-052F, U+1C80-1C8A, U+20B4, U+2DE0-2DFF, U+A640-A69F, U+FE2E-FE2F',
    data: cyrillicExt,
  },
] as const;

/** The page's `@font-face` rules for them. */
export const FONT_FACES = READER_FONTS.map(
  ({ unicodeRange, data }) =>
    `@font-face { font-family: "Nunito Variable"; font-style: normal; font-display: swap; font-weight: 200 1000; src: url(data:font/woff2;base64,${data}) format("woff2"); unicode-range: ${unicodeRange}; }`,
).join('\n');
