import { describe, expect, it } from 'vite-plus/test';
import { sharedMarkdown, sharedTitle, TITLE_LIMIT } from '../src/share.ts';

describe('what a share makes', () => {
  it('titles a page by its subject, its first line, or its first file', () => {
    expect(sharedTitle({ subject: 'Peas', text: 'https://x.example', fileNames: [] })).toBe('Peas');
    expect(sharedTitle({ subject: null, text: '\n Seed list \nmore', fileNames: [] })).toBe(
      'Seed list',
    );
    expect(sharedTitle({ subject: null, text: null, fileNames: ['bed.jpg'] })).toBe('bed');
    expect(sharedTitle({ subject: null, text: null, fileNames: [] })).toBe('');
    expect(sharedTitle({ subject: 'x'.repeat(200), text: null, fileNames: [] })).toHaveLength(
      TITLE_LIMIT,
    );
  });

  it('writes a link alone as a link, then each file, an image shown', () => {
    expect(sharedMarkdown('https://x.example/a b', [])).toBe('https://x.example/a b');
    expect(sharedMarkdown(' https://x.example/peas ', [])).toBe('<https://x.example/peas>');
    expect(
      sharedMarkdown('Look', [
        { id: 'a1' as never, name: 'bed [1].jpg', mediaType: 'image/jpeg' },
        { id: 'a2' as never, name: 'plan.pdf', mediaType: 'application/pdf' },
      ]),
    ).toBe('Look\n\n![bed \\[1\\].jpg](attachment:a1)\n\n[plan.pdf](attachment:a2)');
  });
});
