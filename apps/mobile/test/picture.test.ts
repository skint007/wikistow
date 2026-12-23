import { describe, expect, it } from 'vite-plus/test';
import { drawnSmaller } from '../../mobile-editor/src/reader-pictures.ts';
import { pictureHtml, pictureTapped } from '../src/picture.ts';

describe('a picture tapped in a page (#1527)', () => {
  const images = new Map([['a1', 'data:image/png;base64,AA==']]);

  it('opens the attachment the page names, with what it says', () => {
    expect(pictureTapped({ type: 'picture', id: 'a1', alt: 'A cat' }, images)).toEqual({
      src: 'data:image/png;base64,AA==',
      alt: 'A cat',
    });
  });

  it('opens a diagram as the image it drew, and nothing else by its address', () => {
    const src = 'data:image/svg+xml;charset=utf-8,%3Csvg%3E';
    expect(pictureTapped({ type: 'picture', src }, images)).toEqual({ src, alt: '' });
    expect(
      pictureTapped({ type: 'picture', src: 'https://evil.example/x.png' }, images),
    ).toBeNull();
    expect(pictureTapped({ type: 'picture', src: 'data:text/html,x' }, images)).toBeNull();
  });

  it('opens none for an attachment the page has not, or another message', () => {
    expect(pictureTapped({ type: 'picture', id: 'b2' }, images)).toBeNull();
    expect(pictureTapped({ type: 'passage', id: 'a1' }, images)).toBeNull();
  });

  it('opens only one drawn smaller than it is', () => {
    const shown = { width: 350, height: 200 };
    expect(drawnSmaller({ width: 1400, height: 800 }, shown)).toBe(true);
    // Rounded, not scaled.
    expect(drawnSmaller({ width: 351, height: 200 }, shown)).toBe(false);
    expect(drawnSmaller(shown, shown)).toBe(false);
    // Not loaded: it has no size.
    expect(drawnSmaller({ width: 0, height: 0 }, shown)).toBe(false);
    expect(drawnSmaller({ width: 900, height: 900 }, { width: 0, height: 0 })).toBe(false);
  });

  it('draws the picture alone, where nothing else loads or runs', () => {
    const html = pictureHtml(
      { src: 'data:image/png;base64,AA==', alt: '"><script>alert(1)</script>' },
      '#fff',
    );
    expect(html).toContain("default-src 'none'; img-src data:; style-src 'unsafe-inline'");
    expect(html).not.toContain('<script');
    expect(html).toContain('<img src="data:image/png;base64,AA==" alt="&quot;&gt;&lt;script&gt;');
  });
});
