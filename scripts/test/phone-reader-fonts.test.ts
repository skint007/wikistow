// The phone reader's face (#1500, `apps/mobile/src/reader-fonts.ts`) is the
// web's: its stack theme.css's, its parts of Nunito a public page's, and in
// the page as the font's own bytes. Here, where Node's files can be read.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { PAGE_FONTS } from '../../packages/server/src/public-links/fonts.ts';
import { FONT_FACES, FONT_STACK, READER_FONTS } from '../../apps/mobile/src/reader-fonts.ts';

const require = createRequire(import.meta.url);

describe('The reader page’s face (#1500)', () => {
  it('is the web’s rounded stack, but for its CJK face', () => {
    const theme = readFileSync(
      new URL('../../packages/ui/src/styles/theme.css', import.meta.url),
      'utf8',
    );
    const sans = /--font-sans:\s*([^;]+);/.exec(theme)?.[1];
    expect(sans?.replace('var(--font-cjk, system-ui), ', '')).toBe(FONT_STACK);
  });

  it('holds the parts of Nunito a public page loads, and Cyrillic, each for its characters', () => {
    const parts = READER_FONTS.map(({ file, unicodeRange }) => ({ file, unicodeRange }));
    for (const { file, unicodeRange } of PAGE_FONTS) {
      expect(parts).toContainEqual({ file, unicodeRange });
    }
    expect(parts.map(({ file }) => file)).toEqual(
      expect.arrayContaining([
        'nunito-cyrillic-wght-normal.woff2',
        'nunito-cyrillic-ext-wght-normal.woff2',
      ]),
    );
    // Each for the characters `@fontsource-variable/nunito` gives its file.
    const css = readFileSync(
      createRequire(new URL('../../apps/mobile/', import.meta.url)).resolve(
        '@fontsource-variable/nunito/wght.css',
      ),
      'utf8',
    );
    for (const { file, unicodeRange } of parts) {
      const block = new RegExp(`files/${file}\\)[^}]*unicode-range:\\s*([^;]+);`).exec(css);
      expect(block?.[1]?.replaceAll(',', ', ')).toBe(unicodeRange);
    }
    expect(FONT_FACES.match(/@font-face/g)).toHaveLength(READER_FONTS.length);
    expect(FONT_FACES).toContain('font-family: "Nunito Variable"');
  });

  it('is in the page as the font file’s bytes, which the app’s transformer gives', () => {
    // Expo's transformer, as the app's wraps it, stood in by one that answers what it is given.
    const dir = mkdtempSync(join(tmpdir(), 'ws-transformer-'));
    const upstream = join(dir, 'upstream.cjs');
    writeFileSync(upstream, 'module.exports = { transform: (props) => props.src };');
    process.env.WIKISTOW_UPSTREAM_TRANSFORMER = upstream;
    const transformer = require('../../apps/mobile/markdown-transformer.js') as {
      transform(props: { filename: string; src: string }): string;
    };
    const filename = createRequire(new URL('../../apps/mobile/', import.meta.url)).resolve(
      '@fontsource-variable/nunito/files/nunito-latin-wght-normal.woff2',
    );
    const bytes = readFileSync(filename);
    const code = transformer.transform({ filename, src: bytes.toString('utf8') });
    const base64 = JSON.parse(/^module\.exports = (".*");$/.exec(code)?.[1] ?? 'null') as string;
    expect(Buffer.from(base64, 'base64').equals(bytes)).toBe(true);
    // Markdown is still its text.
    expect(transformer.transform({ filename: 'a.md', src: '# Hi' })).toBe(
      'module.exports = "# Hi";',
    );
  });
});
