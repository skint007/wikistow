import { describe, expect, it } from 'vite-plus/test';
import { diagramLook, painted, paletteFor, tokensCss } from '../src/palettes.ts';

// scripts/test/phone-palettes.test.ts holds them to the web’s theme.css.
describe('the palettes', () => {
  it('give System the phone’s light or dark, as Light or Midnight slate', () => {
    expect(paletteFor('system', 'light')).toBe('light');
    expect(paletteFor('system', null)).toBe('light');
    expect(paletteFor('system', 'dark')).toBe('slate');
    expect(paletteFor('oled', 'light')).toBe('oled');
  });

  it('go into a WebView’s page as its custom properties', () => {
    const style = tokensCss('slate');
    expect(style).toContain('color-scheme: dark;');
    expect(style).toContain('--background: #0a0f1c;');
    expect(tokensCss('light')).toContain('color-scheme: light;');
  });
});

describe('painted', () => {
  it('paints each colour over the last, from white', () => {
    expect(painted([])).toBe('#ffffff');
    expect(painted(['#0a0f1c'])).toBe('#0a0f1c');
    expect(painted(['#000000', 'rgba(255, 255, 255, 0.5)'])).toBe('#808080');
    // One it can't read paints nothing.
    expect(painted(['#123456', 'var(--destructive)'])).toBe('#123456');
  });

  it('gives a diagram plain colours, dark for a dark palette', () => {
    const look = diagramLook('slate');
    expect(look.dark).toBe(true);
    expect(diagramLook('light').dark).toBe(false);
    for (const value of Object.values(look.variables)) expect(value).toMatch(/^#[0-9a-f]{6}$/);
  });
});
