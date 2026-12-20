import { describe, expect, it } from 'vite-plus/test';
import { editorPageFor } from '../src/editor-page';

// The editor page's own viewport line (`apps/mobile-editor/index.html`).
const PAGE =
  '<!doctype html><html><head><meta charset="UTF-8" />' +
  '<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />' +
  '</head><body></body></html>';

describe('editorPageFor', () => {
  it('stops iOS zooming the editor in on a field that takes focus', () => {
    expect(editorPageFor(PAGE, 'ios')).toContain(
      '<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover, maximum-scale=1.0" />',
    );
  });

  it('changes nothing else on iOS', () => {
    const page = editorPageFor(PAGE, 'ios');
    expect(page.replace(', maximum-scale=1.0', '')).toBe(PAGE);
  });

  it('leaves the page as built on Android, which never zooms on focus', () => {
    expect(editorPageFor(PAGE, 'android')).toBe(PAGE);
  });

  it('adds no second limit to a viewport that has one', () => {
    const limited = PAGE.replace('viewport-fit=cover', 'viewport-fit=cover, maximum-scale=2');
    expect(editorPageFor(limited, 'ios')).toBe(limited);
  });
});
