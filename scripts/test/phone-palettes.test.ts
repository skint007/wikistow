// The phone app draws in the web's palettes (#1263): its tokens
// (`apps/mobile/src/palettes.ts`) must be theme.css's, so a token changed
// there is changed for the phone too. Here, where Node's files can be read.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vite-plus/test';
import { tokensOf, type Palette } from '../../apps/mobile/src/palettes.ts';

const THEME = new URL('../../packages/ui/src/styles/theme.css', import.meta.url);
const PALETTES: Palette[] = ['light', 'slate', 'warm', 'oled'];
// The phone's own, which theme.css doesn't set.
const OWN = new Set(['line']);

/** The tokens theme.css sets for `palette`, by name. */
function webTokens(palette: Palette): Map<string, string> {
  const css = readFileSync(THEME, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const block = new RegExp(`\\[data-theme="${palette}"\\]\\s*\\{([^}]*)\\}`).exec(css)?.[1];
  if (!block) throw new Error(`theme.css has no ${palette}`);
  return new Map(
    // A value over several lines, as `--cover`, compares as one.
    [...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((match) => [
      match[1]!,
      match[2]!.trim().replace(/\s+/g, ' '),
    ]),
  );
}

describe('the phone’s palettes', () => {
  it('are the web’s, token for token', () => {
    for (const palette of PALETTES) {
      const web = webTokens(palette);
      for (const [name, value] of Object.entries(tokensOf(palette))) {
        if (OWN.has(name)) continue;
        expect([palette, name, value]).toEqual([palette, name, web.get(name)]);
      }
    }
  });
});
