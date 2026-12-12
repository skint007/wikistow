import { propertyData, splitFrontmatter } from '@wikistow/client';
import { foldTitle } from '@wikistow/client/links';
import {
  attachmentOf,
  attachmentsShown,
  bodyHtml,
  embedHtml,
  headingId,
  highlightCode,
  readBody,
} from '@wikistow/client/reader';
import { renderMath } from '@wikistow/client/reader/math';
import { toHtml } from 'hast-util-to-html';
import { describe, expect, it } from 'vite-plus/test';
import {
  pageDocument,
  pageLink,
  readPage,
  type DocumentInput,
  type ReaderLibrary,
} from '../src/reader.ts';

const lib: ReaderLibrary = {
  splitFrontmatter,
  propertyData,
  readBody,
  highlightCode,
  renderMath,
  bodyHtml,
  embedHtml,
  attachmentOf,
  attachmentsShown,
  headingId,
  foldTitle,
  toHtml,
};

const PHOTO = { id: 'att-photo', name: 'bed.png', mediaType: 'image/png' };
const NOTES = { id: 'att-notes', name: 'notes.pdf', mediaType: 'application/pdf' };

const input = (over: Partial<DocumentInput> = {}): DocumentInput => ({
  spaceId: 'space-1',
  title: 'Garden plan',
  emoji: '🌱',
  pageOf: (key) => (key === foldTitle('Seed list') ? 'page-seeds' : null),
  images: new Map([[PHOTO.id, 'data:image/png;base64,AAAA']]),
  attachments: [PHOTO, NOTES],
  words: { imageNotLoaded: 'Image not loaded', properties: 'Properties' },
  ...over,
});

const read = (markdown: string) => readPage(markdown, [PHOTO, NOTES], lib);

describe('the reader', () => {
  it('renders a page’s text, code, math and tables as the reader does', () => {
    const html = pageDocument(
      read(
        '# Beds\n\nSome **bold** text.\n\n```js\nconst x = 1;\n```\n\n$x^2$\n\n| a | b |\n| - | - |\n| 1 | 2 |\n',
      ),
      input(),
      lib,
    );
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<pre');
    expect(html).toContain('<math');
    expect(html).toContain('<div class="table-scroll"><table>');
    expect(html).toContain('<h1 class="title"><span class="emoji">🌱</span> Garden plan</h1>');
  });

  it('makes a wikilink to a page in the space a link the app opens, and one to no page its text', () => {
    const html = pageDocument(read('See [[Seed list#Peas]] and [[Nowhere]].'), input(), lib);
    expect(html).toContain(`href="wikistow-page:space-1/page-seeds#${headingId('Peas')}"`);
    expect(html).toContain('<span class="unresolved">Nowhere</span>');
  });

  it('makes a link to a page’s address the app’s link, and leaves others to the browser', () => {
    const html = pageDocument(
      read('[here](https://wiki.example.com/s/space-2/p/page-9) and [there](https://example.com/)'),
      input(),
      lib,
    );
    expect(html).toContain('href="wikistow-page:space-2/page-9"');
    expect(html).toContain('href="https://example.com/"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it('shows the images fetched, names the rest, and never loads one from elsewhere', () => {
    const page = read(
      `![bed](attachment:${PHOTO.id}) ![far](https://example.com/x.png) [notes](attachment:${NOTES.id})`,
    );
    expect(page.images).toEqual([PHOTO.id]);
    const html = pageDocument(page, input(), lib);
    expect(html).toContain('src="data:image/png;base64,AAAA"');
    expect(html).not.toContain('https://example.com/x.png');
    expect(html).toContain('<span class="file">notes</span>');
    const unfetched = pageDocument(page, input({ images: new Map() }), lib);
    expect(unfetched).toContain('Image not loaded: bed');
  });

  it('shows the properties its frontmatter holds above the body, and not as text in it', () => {
    const page = read('---\nstatus: draft\ntags: [a, b]\n---\nBody text.');
    expect(page.properties).toEqual([
      { key: 'status', value: 'draft' },
      { key: 'tags', value: 'a, b' },
    ]);
    const html = pageDocument(page, input(), lib);
    expect(html).toContain('<dt>status</dt><dd>draft</dd>');
    expect(html).not.toContain('<hr');
  });

  it('keeps raw HTML in the page from running, and lets the document load nothing else', () => {
    const html = pageDocument(
      read(
        '<script>alert(1)</script><img src="https://evil.example/x" onerror="alert(2)"> <b>ok</b>',
      ),
      input(),
      lib,
    );
    expect(html).not.toContain('<script>alert');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('evil.example');
    expect(html).toContain("default-src 'none'; img-src data:");
  });

  it('escapes the title, emoji and properties it writes itself', () => {
    const html = pageDocument(
      read('---\n"<b>": "</dd><script>"\n---\n'),
      input({ title: '<i>x</i>', emoji: '"><' }),
      lib,
    );
    expect(html).toContain('&lt;i&gt;x&lt;/i&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&quot;&gt;&lt;');
  });

  it('reads back the page a link in the document names, and nothing else', () => {
    expect(pageLink('wikistow-page:space-1/page-9#heading-peas')).toEqual({
      spaceId: 'space-1',
      pageId: 'page-9',
      heading: 'heading-peas',
    });
    expect(pageLink('wikistow-page:space-1/page-9')).toMatchObject({ heading: null });
    expect(pageLink('wikistow-page:../x')).toBeNull();
    expect(pageLink('https://example.com/')).toBeNull();
  });
});
