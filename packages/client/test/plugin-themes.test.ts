import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vite-plus/test';
import { chosenTheme, readThemeChoice, themeOptions, themeTokens } from '../src/plugin-themes.ts';

// Plugins' themes as the web and the phone offer them (#1270): what is
// offered, which one shows, and the tokens a stylesheet sets, for the
// phone's own screens.

const dusk = readFileSync(
  new URL('../../../examples/plugins/dusk-theme/dusk.css', import.meta.url),
  'utf8',
);

describe('plugin themes', () => {
  const plugins = [
    {
      manifest: {
        id: 'dusk-theme',
        name: 'Dusk',
        themes: [{ id: 'dusk', name: 'Dusk', base: 'dark' as const, stylesheet: 'dusk.css' }],
      },
    },
    { manifest: { id: 'tidy', name: 'Tidy' } },
  ];

  it('offers each plugin’s themes, by plugin', () => {
    expect(themeOptions(plugins)).toEqual([
      {
        pluginId: 'dusk-theme',
        pluginName: 'Dusk',
        id: 'dusk',
        name: 'Dusk',
        base: 'dark',
        stylesheet: 'dusk.css',
      },
    ]);
  });

  it('shows the chosen one only while it is offered', () => {
    const options = themeOptions(plugins);
    expect(chosenTheme(options, { pluginId: 'dusk-theme', themeId: 'dusk' })?.name).toBe('Dusk');
    expect(chosenTheme(options, { pluginId: 'dusk-theme', themeId: 'dawn' })).toBeNull();
    expect(chosenTheme([], { pluginId: 'dusk-theme', themeId: 'dusk' })).toBeNull();
    expect(chosenTheme(options, null)).toBeNull();
  });

  it('reads a kept choice only when it is one', () => {
    expect(readThemeChoice({ pluginId: 'p', themeId: 't' })).toEqual({
      pluginId: 'p',
      themeId: 't',
    });
    expect(readThemeChoice({ pluginId: 'p' })).toBeNull();
    expect(readThemeChoice('p/t')).toBeNull();
  });

  it('reads the tokens a theme sets, as a later rule overrides an earlier', () => {
    const tokens = themeTokens(dusk, 'slate');
    expect(tokens['background']).toBe('#1b1424');
    expect(tokens['primary-soft']).toBe('rgba(240, 166, 202, 0.14)');
    expect(tokens['cover']).toBe('linear-gradient(120deg, #4b2a5e 0%, #8a3f6b 55%, #e07a5f 100%)');
    // Not a page rule's.
    expect(Object.keys(tokens).every((name) => !name.includes(' '))).toBe(true);
    expect(
      themeTokens(
        `
        /* :root { --background: red; } */
        :root, [data-theme] { --background: #111; --primary: var(--x); }
        .page-body h1 { --background: blue; }
        @media (min-width: 1px) { :root { --card: #222; } }
        [data-theme="slate"] { --background: #333 !important; }
        [data-theme="light"] { --background: #fff; }
      `,
        'slate',
      ),
    ).toEqual({ background: '#333' });
    // A header before the first rule, and an `!important` a later rule doesn't override.
    expect(
      themeTokens(
        '@charset "UTF-8"; :root, [data-theme] { --foreground: #000 !important; --card: #111; } [data-theme] { --foreground: #fff; --card: #222; }',
        'light',
      ),
    ).toEqual({ foreground: '#000', card: '#222' });
    // Only a rule's own declarations, and the value that holds, even one it leaves to the palette.
    expect(
      themeTokens(
        ':root { --background: #000; --foreground: #fff; @media print { --background: #fff; } &:hover { --card: #333; } --muted: #222; } :root { --foreground: var(--ink); }',
        'slate',
      ),
    ).toEqual({ background: '#000', muted: '#222' });
    expect(themeTokens('[data-theme = "slate"] { --card: #123 }', 'slate')).toEqual({
      card: '#123',
    });
    // A brace in a string is the string's.
    expect(
      themeTokens(
        ':root { --font-sans: "A{B", serif; & .page-body pre::before { content: "{"; } --primary-foreground: #000; }',
        'light',
      ),
    ).toEqual({ 'font-sans': '"A{B", serif', 'primary-foreground': '#000' });
    expect(
      themeTokens(':root { --primary: #555 ! important } :root { --primary: #ddd }', 'light'),
    ).toEqual({
      primary: '#555',
    });
  });
});
