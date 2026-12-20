import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vite-plus/test';
import { splitPalettes } from '../src/plugins/shadow-tokens.ts';

// The reader's plugins' styles move the app's palettes to the reader's
// document (#1402): a plugin view's shadow root inherits the palette shown.
const theme = readFileSync(
  new URL('../../../packages/ui/src/styles/theme.css', import.meta.url),
  'utf8',
);

describe('the reader plugins’ theme', () => {
  it('sets no palette’s tokens, and keeps the rest', () => {
    const { rest: left, palettes } = splitPalettes(theme);
    // Every palette's, for the document.
    for (const palette of ['light', 'slate', 'warm', 'oled'])
      expect(palettes).toContain(`[data-theme="${palette}"]`);
    expect(palettes).toMatch(/--popover\s*:/);
    expect(left).not.toMatch(/\[data-theme="[a-z]+"\]\s*\{/);
    expect(left).not.toMatch(/--background\s*:/);
    expect(left).not.toMatch(/--foreground\s*:/);
    // The tokens every palette shares go with them, where a theme can set
    // them over; the utilities' names stay.
    expect(left).not.toMatch(/--backdrop\s*:/);
    expect(palettes).toMatch(/--backdrop\s*:/);
    expect(palettes).toMatch(/--banner-ocean\s*:/);
    expect(left).toMatch(/--color-background:\s*var\(--background\)/);
    expect(left).toContain('@custom-variant dark');
  });

  it('takes them out of the styles as built too', () => {
    expect(
      splitPalettes(
        ':root,:host{--spacing:.25rem}:root,[data-theme=light]{color-scheme:light;--background:#fff}[data-theme=slate]{--background:#000}:root{--banner-ocean:red}:root,[data-theme]{--backdrop:#00000080}.a{color:red}',
      ),
    ).toEqual({
      rest: '.a{color:red}',
      palettes:
        ':root,:host{--spacing:.25rem}:root,[data-theme=light]{color-scheme:light;--background:#fff}[data-theme=slate]{--background:#000}:root{--banner-ocean:red}:root,[data-theme]{--backdrop:#00000080}',
    });
  });

  it('refuses a theme it no longer reads', () => {
    expect(() => splitPalettes(':root { --background: red; }')).toThrow();
  });
});
