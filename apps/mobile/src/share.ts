// What a share makes (#1046): a page's title and text from what another app
// shared, as the web's clipper writes one. Kept apart from the screen, so
// it runs in Node's tests.
import type { AttachmentRef } from '@wikistow/client';

/** The longest title taken from a share, as a page title stays short. */
export const TITLE_LIMIT = 80;

/** A share's text, as `takeShared` gives it. */
export type SharedText = { text: string | null; subject: string | null; fileNames: string[] };

/**
 * The title a share suggests: its subject (a link's page title, as Chrome
 * shares it), or its text's first line, or its first file's name, cut to
 * `TITLE_LIMIT`; empty where it has none, for the person to write.
 */
export function sharedTitle({ text, subject, fileNames }: SharedText): string {
  const first =
    subject?.trim() ||
    text
      ?.split('\n')
      .map((line) => line.trim())
      .find((line) => line !== '') ||
    fileNames[0]?.replace(/\.[^.]+$/, '') ||
    '';
  return first.length > TITLE_LIMIT ? `${first.slice(0, TITLE_LIMIT - 1).trimEnd()}…` : first;
}

/** A file's link in the page, an image shown where it is, as the editor writes it (`attachmentLink`). */
export function fileLink(ref: Pick<AttachmentRef, 'id' | 'name' | 'mediaType'>): string {
  const text = ref.name.replace(/[[\]\\]/g, '\\$&');
  return `${ref.mediaType.startsWith('image/') ? '!' : ''}[${text}](attachment:${ref.id})`;
}

/**
 * The page's Markdown: the text shared, a link alone written as one (`<…>`
 * makes it a link however it reads), then each file's link.
 */
export function sharedMarkdown(
  text: string | null,
  files: readonly Pick<AttachmentRef, 'id' | 'name' | 'mediaType'>[],
): string {
  const trimmed = text?.trim() ?? '';
  const body = /^https?:\/\/\S+$/.test(trimmed) ? `<${trimmed}>` : trimmed;
  return [body, ...files.map(fileLink)].filter((part) => part !== '').join('\n\n');
}
