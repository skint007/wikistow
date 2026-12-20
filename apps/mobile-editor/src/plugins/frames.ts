// The sandboxed frames the phone runs plugins' app code in (#1270), as the
// page that holds them (the editor's, the reader's) makes and hears them.
// Each is an `<iframe sandbox="allow-scripts">` with its document given as
// `srcdoc`: an opaque origin, which reaches none of the page's own script,
// storage or document, and whose messages the app's bridge refuses, as
// they don't come from the page's own address. It inherits the page's
// policy, which allows no requests. Its one inline script is `FRAME_BOOT`,
// which the reader's policy names by its hash, so nothing else inline runs
// there; it loads the frame's runtime (`frame.ts`) from the text the page
// gives it, and that runs the plugin's code, as a module from a `blob:`.
import { FRAME_BOOT } from './frame-boot';
import type { FrameStart, ToFrame, ToPage } from './frame-protocol';

/**
 * The frame's own policy, over the page's it inherits: its bootstrap and
 * `blob:` modules run, and nothing loads from anywhere.
 */
const FRAME_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline' blob:",
  'worker-src blob: data:',
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  "form-action 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
].join('; ');

/**
 * Its document: transparent, no margin, a view's root in a line of text for
 * a span; one that fills a screen (`fill`) scrolls in itself.
 */
const frameDocument = (look: string, fill: boolean) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${FRAME_POLICY}"><style>html,body{margin:0;padding:0;background:transparent;overflow:${fill ? 'auto' : 'hidden'}}${look}#view{display:flow-root}#view.inline{display:inline-block;width:max-content}</style></head><body><script>${FRAME_BOOT}</script></body></html>`;

/** What a frame is told, and how it ends. */
export type Frame = {
  post(message: ToFrame, transfer?: Transferable[]): void;
  /**
   * The page's look where it is now, as its palette or theme changed: its
   * colour scheme on the frame, so it stays see-through, and its look in it.
   */
  restyle(look: string): void;
  /** Remove the frame: everything running in it ends. */
  close(): void;
};

export type FrameOptions = {
  /** The frame's runtime (`frame.ts`, built), which the app gives the page. */
  runtime: string;
  /**
   * What it starts with once its runtime is ready, read then, so it starts
   * with where the person is then; without it, `ready` is called instead.
   */
  start?: () => FrameStart;
  /** Its runtime is ready, for a frame given no `start`. */
  ready?: (frame: Frame) => void;
  /** Its name for screen readers. */
  title: string;
  /** The plugin it runs, as its element is marked. */
  pluginId: string;
  /** Drawn in a line of text: sized to what it draws, both ways. */
  inline?: boolean;
  /** What the frame asks of its host: the answer, or a `PluginError` to refuse. */
  call(call: string, args: unknown[]): Promise<unknown>;
  /** Everything else it says, but its size, which sizes it. */
  heard(message: ToPage): void;
  /** Told each time it is given its start, again after it loads afresh (moved in the page). */
  restarted?: () => void;
  /** Told each time it says its size: what it draws is drawn. */
  sized?: () => void;
  /**
   * The window's size, scrolling in itself, for a view that is all a screen
   * shows (a plugin's own page): never sized to what it draws, which may be
   * sized to it in turn.
   */
  fill?: boolean;
  /** CSS the frame's document starts with: the page's look, for what it draws. */
  look?: string;
};

/**
 * Each frame's handling, by its element. Its window is matched as each
 * message comes: a frame made in an element not yet in the document (a
 * node view the editor places after drawing it) has none until it is, and
 * one moved gets a new one, which loads afresh.
 */
const frames = new Map<HTMLIFrameElement, (message: unknown) => void>();
let listening = false;

function listen() {
  if (listening) return;
  listening = true;
  window.addEventListener('message', (event) => {
    // Only a frame made here, by its window: nothing else is heard.
    const source = event.source;
    if (!source) return;
    for (const [iframe, take] of frames) {
      if (iframe.contentWindow === source) return take(event.data);
    }
  });
}

const errorOf = (error: unknown): { code: string; message: string } => {
  const code =
    typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : 'failed';
  const message = error instanceof Error ? error.message : 'Something went wrong';
  return {
    code: error instanceof Error && error.name === 'PluginError' ? code : 'failed',
    message,
  };
};

/** Make a plugin's frame in `parent`, which holds it until it is closed. */
export function openFrame(parent: HTMLElement, options: FrameOptions): Frame {
  listen();
  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', 'allow-scripts');
  if (!options.fill) iframe.setAttribute('scrolling', 'no');
  iframe.setAttribute('title', options.title);
  iframe.dataset['pluginFrame'] = options.pluginId;
  Object.assign(iframe.style, {
    border: '0',
    display: options.inline ? 'inline-block' : 'block',
    verticalAlign: options.inline ? 'text-bottom' : '',
    width: options.inline ? '1em' : '100%',
    height: '0',
    background: 'transparent',
    // As the page's, so the frame stays see-through in the dark.
    colorScheme: getComputedStyle(document.documentElement).colorScheme || 'normal',
  });
  // Filling the window, which the page's own scroll never moves.
  if (options.fill) iframe.style.height = '100vh';
  iframe.srcdoc = frameDocument(options.look ?? '', options.fill === true);
  let closed = false;
  const post = (
    message: ToFrame | { type: 'load'; runtime: string },
    transfer: Transferable[] = [],
  ) => {
    // Its origin is opaque, so it has no name to send to.
    if (!closed) iframe.contentWindow?.postMessage(message, '*', transfer);
  };
  const take = (data: unknown) => {
    if (closed || typeof data !== 'object' || data === null || !('type' in data)) return;
    const message = data as ToPage | { type: 'boot' };
    switch (message.type) {
      case 'boot':
        post({ type: 'load', runtime: options.runtime });
        return;
      case 'ready':
        if (options.start) {
          options.restarted?.();
          post({ type: 'start', start: options.start() });
        } else options.ready?.(frame);
        return;
      case 'call': {
        const { id, call, args } = message;
        if (typeof id !== 'number' || typeof call !== 'string' || !Array.isArray(args)) return;
        options.call(call, args).then(
          (value) => {
            try {
              post({ type: 'answer', id, value });
            } catch {
              post({ type: 'answer', id, error: { code: 'failed', message: 'It can’t be sent' } });
            }
          },
          (error: unknown) => post({ type: 'answer', id, error: errorOf(error) as never }),
        );
        return;
      }
      case 'size': {
        const { width, height } = message;
        if (!Number.isFinite(width) || !Number.isFinite(height)) return;
        // At most a little over a phone's screen tall per view, which a runaway size can't pass.
        options.sized?.();
        // One filling the window keeps its size: it scrolls in itself.
        if (options.fill) return;
        iframe.style.height = `${Math.min(Math.max(0, height), 20_000)}px`;
        if (options.inline) iframe.style.width = `${Math.min(Math.max(0, width), 4_000)}px`;
        return;
      }
      default:
        options.heard(message);
    }
  };
  frames.set(iframe, take);
  parent.append(iframe);
  const frame: Frame = {
    post,
    restyle(look) {
      iframe.style.colorScheme = getComputedStyle(document.documentElement).colorScheme || 'normal';
      post({ type: 'look', look });
    },
    close() {
      if (closed) return;
      closed = true;
      frames.delete(iframe);
      iframe.remove();
    },
  };
  return frame;
}

/**
 * The page's look a frame takes, as CSS: its colours, its type and the
 * page's own custom properties, which a plugin's styles may use as the
 * web's do (`var(--…)`), read from `element` where the view goes.
 */
export function lookOf(element: Element): string {
  // The element's own: in a shadow root holding the app's tokens (the
  // reader's), they are set there, not on the document's root. One not
  // placed yet has none: the document's, then.
  const style = getComputedStyle(element.isConnected ? element : document.documentElement);
  const root = style;
  const tokens: string[] = [];
  for (let at = 0; at < root.length; at += 1) {
    const name = root.item(at);
    if (name.startsWith('--')) tokens.push(`${name}:${root.getPropertyValue(name)}`);
  }
  const clean = (value: string) => value.replace(/[<>{};]/g, '');
  const scheme = clean(root.colorScheme || 'normal');
  return `:root{color-scheme:${scheme};${tokens.map(clean).join(';')}}body{color:${clean(style.color)};font-family:${clean(style.fontFamily)};font-size:${clean(style.fontSize)};line-height:${clean(style.lineHeight)}}`;
}
