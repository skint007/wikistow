// What the reader's own links do (`reader.ts`), besides opening pages and
// the browser: a tag's search opens Search with it, as the web's tag pills
// do (`TagPill`); a file's link opens its sheet (`FileSheet.tsx`), as the
// web's attachment link downloads it (`AttachmentLink`); a code block's
// Copy puts its code on the clipboard (`CopyCode`).
import * as Clipboard from 'expo-clipboard';
import type { RefObject, ComponentRef } from 'react';
import type { WebView } from 'react-native-webview';
import { copyLink, fileLink, searchLink } from '../reader';
// Types only: PagesTab reads this module, and a cycle shows a warning over the tabs.
import type { PagesTools } from './PagesTab';

/**
 * Follow one of the reader's own links, besides a page's and the browser's:
 * true if `url` was one of them.
 */
export function followReaderLink(
  url: string,
  {
    tools,
    view,
    codes,
    file,
    search,
  }: {
    tools: PagesTools;
    view: RefObject<ComponentRef<typeof WebView> | null>;
    codes: readonly string[];
    /** Open the sheet of the page's file `id`. */
    file: (id: string) => void;
    /** Open Search with `query`. */
    search: (query: string) => void;
  },
): boolean {
  const query = searchLink(url);
  if (query !== null) {
    search(query);
    return true;
  }
  const copy = copyLink(url, codes);
  if (copy) {
    void Clipboard.setStringAsync(copy.code).then(
      () =>
        view.current?.injectJavaScript(
          `window.wikistowCopied && window.wikistowCopied(${copy.at}, ${JSON.stringify(tools.words.reader.copied)}); true;`,
        ),
      () => {},
    );
    return true;
  }
  const id = fileLink(url);
  if (id !== null) {
    file(id);
    return true;
  }
  return false;
}
