// A version's images as the reader shows them: those its text shows and
// its cover's banner and icon (#1244), read within the phone's limits,
// as `data:` addresses for the reader's page. The page's screen and a
// version's (#1336) both read them so.
import type { AttachmentRef, ShownCover } from '@wikistow/client';
import { coverImages } from './cover';
import { readImages } from './pages';

/** The largest image shown, and all a page's images together: a phone's memory is the WebView's too. */
const IMAGE_LIMIT = 8 * 1024 * 1024;
const IMAGES_LIMIT = 24 * 1024 * 1024;

const base64 = (bytes: Uint8Array): string => {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
};

/**
 * The images `shown` (each by how many times the text shows it) and the
 * cover's, of `attachments`, read with `read`, by attachment ID. `here`,
 * where given, holds it to those the phone has (offline: kept or queued),
 * so one not kept shows as not loaded at once.
 */
export async function shownImages({
  attachments,
  shown,
  cover,
  here,
  read,
  signal,
}: {
  attachments: readonly AttachmentRef[];
  shown: ReadonlyMap<string, number>;
  cover: ShownCover;
  here?: ((attachment: AttachmentRef) => boolean) | undefined;
  read: (attachment: AttachmentRef) => Promise<Uint8Array>;
  signal?: AbortSignal | undefined;
}): Promise<Map<string, string>> {
  const uses = new Map(shown);
  for (const id of coverImages(cover)) uses.set(id, (uses.get(id) ?? 0) + 1);
  const wanted = [...uses].flatMap(([id, count]) => {
    const attachment = attachments.find((each) => each.id === id);
    if (!attachment || (here && !here(attachment))) return [];
    return [{ id, uses: count, size: attachment.size, attachment }];
  });
  const loaded = await readImages(wanted, read, { each: IMAGE_LIMIT, all: IMAGES_LIMIT, signal });
  const images = new Map<string, string>();
  for (const { id, attachment } of wanted) {
    const bytes = loaded.get(id);
    if (bytes) images.set(id, `data:${attachment.mediaType};base64,${base64(bytes)}`);
  }
  return images;
}
