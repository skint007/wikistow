import { describe, expect, it } from 'vite-plus/test';
import {
  coverSwatch,
  diagramLook,
  PALETTES,
  rgba,
  themedColors,
  themeStyle,
  tokensOf,
} from '../src/palettes.ts';
import { PluginThemeChoice } from '../src/plugin-theme.ts';

// A plugin theme on the phone (#1270): chosen on this phone only and kept,
// and drawn over the palette its base names, its tokens on the phone's own
// screens where they can draw them.

/** A store holding `text`, and what was written to it. */
function store(text: string | null) {
  const written: string[] = [];
  return {
    written,
    store: {
      read: async () => text,
      write: async (next: string) => void written.push(next),
    },
  };
}

describe('the plugin theme chosen on this phone', () => {
  it('reads what was kept, and keeps a choice, or none', async () => {
    const kept = store(JSON.stringify({ pluginId: 'dusk-theme', themeId: 'dusk' }));
    const choice = new PluginThemeChoice(kept.store);
    await choice.read;
    expect(choice.get()).toEqual({ pluginId: 'dusk-theme', themeId: 'dusk' });
    await choice.choose(null);
    expect(choice.get()).toBeNull();
    expect(kept.written).toEqual(['']);
  });

  it('keeps a choice made before what was kept is read', async () => {
    const kept = store(JSON.stringify({ pluginId: 'old', themeId: 'old' }));
    const choice = new PluginThemeChoice(kept.store);
    const heard: unknown[] = [];
    choice.subscribe(() => heard.push(choice.get()));
    const done = choice.choose({ pluginId: 'new', themeId: 'new' });
    await choice.read;
    await done;
    expect(choice.get()).toEqual({ pluginId: 'new', themeId: 'new' });
    expect(heard).toEqual([{ pluginId: 'new', themeId: 'new' }]);
  });

  it('takes nothing it can’t read', async () => {
    const choice = new PluginThemeChoice(store('{"pluginId": 3}').store);
    await choice.read;
    expect(choice.get()).toBeNull();
  });
});

describe('a plugin theme’s colours', () => {
  const css = `
    :root, [data-theme] {
      --background: #1b1424;
      --primary: rgba(240, 166, 202, 1);
      --card: oklch(0.3 0.05 300);
      --foreground: var(--x);
      --cover: linear-gradient(120deg, #4b2a5e 0%, #e07a5f 100%);
    }
    .page-body h1 { color: red; }
  `;

  it('takes the tokens the phone can draw over its base palette, and keeps its stylesheet', () => {
    const colors = themedColors({ pluginId: 'p', id: 't', base: 'dark', css });
    expect(colors.palette).toBe('slate');
    expect(colors.scheme).toBe('dark');
    expect(colors.background).toBe('rgba(27, 20, 36, 1)');
    expect(colors.primary).toBe('rgba(240, 166, 202, 1)');
    // Each in the one form React Native and the diagrams read alike.
    expect(
      themedColors({
        pluginId: 'p',
        id: 't',
        base: 'dark',
        css: ':root { --foreground: rgb(100%, 100%, 100%); }',
      }).foreground,
    ).toBe('rgba(255, 255, 255, 1)');
    // Another colour space, or one that reads another token, stays the palette's.
    expect(colors.card).toBe(PALETTES.slate.card);
    expect(colors.foreground).toBe(PALETTES.slate.foreground);
    expect(colors.tokens.cover).toContain('#4b2a5e');
    expect(colors.cover.length).toBeGreaterThan(0);
    expect(colors.theme).toEqual({ pluginId: 'p', id: 't', css });
  });

  it('reads the colours a theme may set, and paints diagrams from them', () => {
    expect(rgba('#fff')).toEqual([255, 255, 255, 1]);
    expect(rgba('#0f08')).toEqual([0, 255, 0, 0x88 / 255]);
    expect(rgba('rgba(240, 166, 202, 0.14)')).toEqual([240, 166, 202, 0.14]);
    expect(rgba('rgb(100%, 0%, 0%)')).toEqual([255, 0, 0, 1]);
    expect(rgba('hsl(0, 100%, 50%)')).toEqual([255, 0, 0, 1]);
    expect(rgba('oklch(0.3 0.05 300)')).toBeNull();
    expect(rgba('rgb(0 0 0 / 10%)')).toBeNull();
    const colors = themedColors({
      pluginId: 'p',
      id: 't',
      base: 'dark',
      css: ':root { --foreground: #fff; --muted: #333333; --card: hsl(0, 0%, 20%); }',
    });
    // Its text is the theme's white, apart from the ground it is drawn on.
    const { variables } = diagramLook(colors);
    expect(variables['textColor']).not.toBe(variables['background']);
    expect(variables['textColor']).toBe('#ffffff');
  });

  it('reads a band’s stops, and colours out of range, as CSS does', () => {
    expect(
      coverSwatch('linear-gradient(120deg, #fff, hsl(0, 100%, 50%) 50%, rgb(0%, 0%, 100%))'),
    ).toEqual(['rgba(255, 255, 255, 1)', 'rgba(255, 0, 0, 1)', 'rgba(0, 0, 255, 1)']);
    expect(rgba('hsl(120, 120%, 50%)')).toEqual([0, 255, 0, 1]);
    expect(rgba('hsl(0deg, 0%, 0%)')).toEqual([0, 0, 0, 1]);
    expect(rgba('rgb(-1, 0, 0)')).toEqual([0, 0, 0, 1]);
    expect(rgba('hsl(+120deg, 100%, 50%)')).toEqual([0, 255, 0, 1]);
    expect(rgba('hsl(0.5turn, 100%, 50%)')).toEqual([0, 255, 255, 1]);
    // A solid band: one swatch of it.
    expect(coverSwatch('#345678')).toEqual(['#345678']);
    // A band of one gradient, as Dusk's: its stops in order.
    expect(coverSwatch('linear-gradient(120deg, #4b2a5e 0%, #8a3f6b 55%, #e07a5f 100%)')).toEqual([
      '#4b2a5e',
      '#8a3f6b',
      '#e07a5f',
    ]);
  });

  it('draws a light theme over Light', () => {
    const colors = themedColors({ pluginId: 'p', id: 't', base: 'light', css: '' });
    expect(colors.palette).toBe('light');
    expect(colors.tokens).toEqual(tokensOf('light'));
  });

  it('can’t end the style element it goes in', () => {
    expect(themeStyle({ theme: { pluginId: 'p', id: 't', css: 'a{}</style><b>' } })).toBe(
      'a{}<\\/style><b>',
    );
    expect(themeStyle(PALETTES.light)).toBe('');
  });
});
