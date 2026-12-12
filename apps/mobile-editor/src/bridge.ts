import type { AttachmentRef } from '@wikistow/client';
import type { LinkablePage } from '@wikistow/client';

/** What the app opens the editor on. */
export type Opening = {
  page: { spaceId: string; pageId: string };
  markdown: string;
  attachments: AttachmentRef[];
  /** The pages a wikilink may name, or null until the app has them. */
  pages: LinkablePage[] | null;
  /** The page's link table, key → page. */
  table: [string, string][];
};

/** From the app. */
export type ToEditor = { type: 'open'; opening: Opening };

/** To the app. */
export type FromEditor = { type: 'ready' } | { type: 'changed'; markdown: string };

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

export function listen(take: (message: ToEditor) => void): () => void {
  window.wikistowReceive = (text) => take(JSON.parse(text) as ToEditor);
  return () => {
    window.wikistowReceive = undefined;
  };
}
