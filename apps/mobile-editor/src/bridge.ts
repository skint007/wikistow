import type { AttachmentRef, LinkablePage } from '@wikistow/client';

/** What the app opens the editor on. */
export type Opening = {
  page: { spaceId: string; pageId: string };
  markdown: string;
  attachments: AttachmentRef[];
  /** The pages a wikilink may name, or null until the app has them. */
  pages: LinkablePage[] | null;
  /** The page's link table, key → page. */
  table: [string, string][];
  /** The language the app shows, as the web names it. */
  language: string;
};

/** From the app. */
export type ToEditor =
  | { type: 'open'; opening: Opening }
  /** An image the editor asked for, as a `data:` address, or null if it can't be shown. */
  | { type: 'attachment'; id: string; url: string | null }
  /** Say the text as it is now (`text`), as before leaving: an edit may not have been said yet. */
  | { type: 'read'; id: number }
  /** Take no edits while `on`, as while leaving saves what was said. */
  | { type: 'hold'; on: boolean }
  /** A file the editor gave (`upload`), added to the page, or null if it couldn't be. */
  | { type: 'uploaded'; id: number; ref: AttachmentRef | null };

/** To the app. */
export type FromEditor =
  | { type: 'ready' }
  | { type: 'changed'; markdown: string }
  | { type: 'attachment'; id: string }
  /** The text as it is now, for the app's `read`. */
  | { type: 'text'; id: number; markdown: string }
  /** A file the person chose, to add to the page (`uploaded`); its bytes in base64. */
  | { type: 'upload'; id: number; name: string; mediaType: string; data: string };

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage(text: string): void };
    /** The app calls this with each message, as JSON (`injectJavaScript`). */
    wikistowReceive?: (text: string) => void;
  }
}

export function send(message: FromEditor) {
  window.ReactNativeWebView?.postMessage(JSON.stringify(message));
}

const listeners = new Set<(message: ToEditor) => void>();
window.wikistowReceive = (text) => {
  const message = JSON.parse(text) as ToEditor;
  for (const listener of listeners) listener(message);
};

export function listen(take: (message: ToEditor) => void): () => void {
  listeners.add(take);
  return () => {
    listeners.delete(take);
  };
}

/** Each image asked for once, answered by the app. */
const images = new Map<string, Promise<string | null>>();
const answers = new Map<string, (url: string | null) => void>();
listen((message) => {
  if (message.type !== 'attachment') return;
  answers.get(message.id)?.(message.url);
  answers.delete(message.id);
});

export function imageUrl(id: string): Promise<string | null> {
  let found = images.get(id);
  if (!found) {
    found = new Promise((resolve) => answers.set(id, resolve));
    images.set(id, found);
    send({ type: 'attachment', id });
  }
  return found;
}

const uploads = new Map<number, (ref: AttachmentRef | null) => void>();
let uploadsAsked = 0;
listen((message) => {
  if (message.type !== 'uploaded') return;
  uploads.get(message.id)?.(message.ref);
  uploads.delete(message.id);
});

/** `bytes` as base64, in slices, as a large file would overflow one call. */
function base64(bytes: Uint8Array): string {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
}

/** Add `file` to the page through the app, which seals and uploads it; null if it couldn't. */
export async function upload(file: File): Promise<AttachmentRef | null> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const id = (uploadsAsked += 1);
  const answered = new Promise<AttachmentRef | null>((resolve) => uploads.set(id, resolve));
  send({
    type: 'upload',
    id,
    name: file.name,
    mediaType: file.type || 'application/octet-stream',
    data: base64(bytes),
  });
  return answered;
}
