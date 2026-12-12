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
  | { type: 'hold'; on: boolean };

/** To the app. */
export type FromEditor =
  | { type: 'ready' }
  | { type: 'changed'; markdown: string }
  | { type: 'attachment'; id: string }
  /** The text as it is now, for the app's `read`. */
  | { type: 'text'; id: number; markdown: string };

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
