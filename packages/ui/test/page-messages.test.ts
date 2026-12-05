import { PageTooLarge } from '@wikistow/client';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { i18n } from '../src/i18n';
import { uploadMessage } from '../src/page/messages';

describe('uploadMessage', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says a page too large for its upload in the language shown', async () => {
    const error = new PageTooLarge('markdown', 3 * 1024 * 1024, 2 * 1024 * 1024);
    expect(uploadMessage(error)).toBe(error.message);
    await i18n.changeLanguage('de');
    expect(uploadMessage(error)).toBe(
      'Das Markdown dieser Seite ist 3 MB groß, mehr als die 2 MB, die eine Seite fassen kann.',
    );
  });
});
