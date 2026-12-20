/**
 * The editor page (`apps/mobile-editor`) as the phone's WebView gets it.
 *
 * On iOS, WebKit zooms a page in when a field whose text is smaller than
 * 16px takes focus, and doesn't zoom back out: the source editor's text is
 * 14px, so tapping into it left the whole editor, title and toolbar
 * included, zoomed past the screen's edges. A viewport that can't scale
 * past the page's width stops that. Android's WebView never zooms on
 * focus, so it keeps the page as built.
 */
export function editorPageFor(html: string, os: string): string {
  if (os !== 'ios') return html;
  return html.replace(
    /(<meta\s+name="viewport"\s+content=")([^"]*)(")/,
    (whole, start: string, content: string, end: string) =>
      /maximum-scale/.test(content) ? whole : `${start}${content}, maximum-scale=1.0${end}`,
  );
}
