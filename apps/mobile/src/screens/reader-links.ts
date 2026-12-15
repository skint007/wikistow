// What the reader's own links do (`reader.ts`), besides opening pages and
// the browser: a tag's search opens Search with it, as the web's tag pills
// do (`TagPill`); a file's link decrypts the file and hands it to the
// phone's share sheet, from which it opens in an app or goes elsewhere, as
// the web's attachment link downloads it (`AttachmentLink`); a code block's
// Copy puts its code on the clipboard (`CopyCode`).
import type { AttachmentRef } from '@wikistow/client';
import * as Clipboard from 'expo-clipboard';
import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import type { RefObject, ComponentRef } from 'react';
import { Alert } from 'react-native';
import type { WebView } from 'react-native-webview';
import { copyLink, fileLink, fileName, searchLink } from '../reader';
import { filled } from '../words';
// Types only: PagesTab reads this module, and a cycle shows a warning over the tabs.
import type { PagesTools } from './PagesTab';

/** Where the files opened in this session are written, decrypted, for the app they go to. */
const opened = () => new Directory(Paths.cache, 'opened-files');

/**
 * The decrypted files given to other apps, gone: when the next is opened,
 * and when the session ends (Lock, Sign out), or starts after the app was
 * closed while one was out.
 */
export function forgetOpenedFiles(): void {
  try {
    const folder = opened();
    if (folder.exists) folder.delete();
  } catch {
    // Nothing there, or the cache already cleared.
  }
}

type Shown = {
  spaceId: string;
  pageId: string;
  audience: 'draft' | 'published';
  files: readonly AttachmentRef[];
};

/**
 * Decrypt `attachment` of the page and hand it to the share sheet. Offline,
 * one this phone doesn't keep says so rather than asking the server.
 */
async function openFile(tools: PagesTools, page: Shown, attachment: AttachmentRef) {
  const { ctx, library, words } = tools;
  const online = tools.connection.get().online && !ctx.unconfirmed;
  if (!online && !ctx.keptContent?.hasBlob(attachment.blobHash)) {
    Alert.alert(filled(words.reader.fileNotKept, { name: attachment.name }));
    return;
  }
  let file: File;
  try {
    const bytes = await library.readAttachment(
      ctx,
      { spaceId: page.spaceId as never, pageId: page.pageId as never },
      page.audience,
      attachment,
    );
    forgetOpenedFiles();
    const folder = new Directory(opened(), library.editing.newRevisionId());
    folder.create({ intermediates: true, idempotent: true });
    file = new File(folder, fileName(attachment.name));
    file.create();
    await file.write(bytes);
  } catch {
    Alert.alert(filled(words.reader.fileFailed, { name: attachment.name }));
    return;
  }
  await Sharing.shareAsync(file.uri, {
    mimeType: attachment.mediaType,
    dialogTitle: attachment.name,
  }).catch(() => Alert.alert(filled(words.reader.fileFailed, { name: attachment.name })));
}

/**
 * Follow one of the reader's own links, besides a page's and the browser's:
 * true if `url` was one of them.
 */
export function followReaderLink(
  url: string,
  {
    tools,
    view,
    page,
    codes,
    search,
  }: {
    tools: PagesTools;
    view: RefObject<ComponentRef<typeof WebView> | null>;
    /** The page shown, with its files; null while none is. */
    page: Shown | null;
    codes: readonly string[];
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
    const attachment = page?.files.find((file) => file.id === id);
    if (page && attachment) void openFile(tools, page, attachment);
    return true;
  }
  return false;
}
