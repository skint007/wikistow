// The phone's diagram frame (ADR 0010), as the web's (`packages/ui/src/page/diagrams.ts`):
// a hidden WebView of its own, JavaScript on and no requests allowed,
// holding only Mermaid and the web's host script (`diagram.html`, built by
// `apps/mobile-editor`). It draws each diagram it is sent and hands back
// SVG text, which the reader and the editor show as an image, where nothing
// in it runs, and, for a public copy, a PNG of it drawn on the page's
// canvas (`png`, #1344). The frame is shown for the first diagram, when Mermaid loads,
// and goes once idle, with the session, or if it doesn't load or takes too
// long over a diagram, failing those it hadn't drawn. Kept apart from the
// screen (`DiagramFrameView`), so it runs in Node's tests.

/** How long the frame's page may take to load: 5.5 MB from the app's own files. */
export const LOAD_MS = 60_000;
/** How long a frame that has loaded may take to say it's ready. */
export const READY_MS = 2_000;
/** How long the frame may take over one diagram before it is replaced. */
export const DRAW_MS = 10_000;
/** How long the frame stays once nothing is being drawn, so Mermaid isn't kept loaded. */
export const IDLE_MS = 60_000;
/** Each pixel of a diagram drawn as a PNG, so it is sharp on a dense screen, as the web's `PNG_SCALE`. */
export const PNG_SCALE = 2;

/** A diagram as a PNG, and the width it shows at, as `shareCopy` takes it (`DrawnDiagram`). */
export type DrawnPng = { png: Uint8Array; width: number };

/** Why the frame failed a diagram, rather than Mermaid. */
export type FrameReason = 'notLoaded' | 'tooLong' | 'failed' | 'locked';

/** A diagram that didn't draw: Mermaid's reason (`message`), or the frame's (`reason`). */
export class DiagramFailed extends Error {
  readonly reason: FrameReason | null;
  constructor(message: string, reason: FrameReason | null = null) {
    super(message);
    this.name = 'DiagramFailed';
    this.reason = reason;
  }
}

/**
 * What the frame says to the app (`apps/web/diagram/host.js`, and the
 * phone's own `apps/mobile-editor/diagram/png.js` for a PNG, as base64).
 */
type FrameMessage =
  | { type: 'ready' }
  | { type: 'rendered'; id: number; svg: string }
  | { type: 'png'; id: number; png: string; width: number }
  | { type: 'failed'; id: number; error: string };

const isFrameMessage = (data: unknown): data is FrameMessage =>
  typeof data === 'object' &&
  data !== null &&
  'type' in data &&
  (data.type === 'ready' ||
    (data.type === 'rendered' &&
      'id' in data &&
      typeof data.id === 'number' &&
      'svg' in data &&
      typeof data.svg === 'string') ||
    (data.type === 'png' &&
      'id' in data &&
      typeof data.id === 'number' &&
      'png' in data &&
      typeof data.png === 'string' &&
      'width' in data &&
      typeof data.width === 'number') ||
    (data.type === 'failed' &&
      'id' in data &&
      typeof data.id === 'number' &&
      'error' in data &&
      typeof data.error === 'string'));

type Waiting = { resolve: (answer: string | DrawnPng) => void; reject: (error: Error) => void };
/** What the frame is asked: a diagram drawn, or a drawn one's SVG as a PNG. */
type Ask =
  | { type: 'render'; source: string; look: unknown }
  | { type: 'png'; svg: string; scale: number };
type Job = Ask & { id: number };

/** What the frame's view does for it: say a message to the page in it. */
export type FrameView = { post: (message: object) => void };

/**
 * What one frame's view tells `Diagrams`, for that frame alone (`frame`):
 * once another has taken its place, what the old one's WebView still says,
 * as a late `ready`, changes nothing (#1302).
 */
export type FrameCalls = {
  /** Its WebView is there to post to, or null once it isn't. */
  attach: (view: FrameView | null) => void;
  /** What the page in it said. */
  heard: (text: string) => void;
  /** Its page has loaded. */
  loaded: () => void;
  /** Its page couldn't be read from the app's files. */
  failedToLoad: () => void;
  /** Its renderer was ended by the system, as for memory. */
  gone: () => void;
};

/**
 * The session's diagrams. `draw` sends one to the frame, shown while
 * `shown()` (`DiagramFrameView`), whose view tells it, through `frame`,
 * what the page in it says, and when it has loaded or couldn't.
 * Drawn diagrams are kept, by source and colours, until the session ends
 * (`end`), as the web keeps them until the vault locks.
 */
export class Diagrams {
  #frame = 0;
  #frames = 0;
  #ready = false;
  #view: FrameView | null = null;
  readonly #queue: Job[] = [];
  readonly #waiting = new Map<number, Waiting>();
  readonly #drawn = new Map<string, Promise<string>>();
  #next = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #ended = false;
  readonly #listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  /** The frame to show, by a number that changes with each new one; 0 for none. */
  readonly shown = () => this.#frame;

  #changed() {
    for (const listener of this.#listeners) listener();
  }

  /**
   * Draw the Mermaid diagram `source` in `look`'s colours (Mermaid's own
   * light theme for null, as the web's public copies): its SVG text, sized
   * to its own width and height. Rejects with a `DiagramFailed` saying why.
   */
  draw(source: string, look: unknown): Promise<string> {
    const key = JSON.stringify([look, source]);
    const kept = this.#drawn.get(key);
    if (kept) return kept;
    if (this.#ended) return Promise.reject(new DiagramFailed('locked', 'locked'));
    const drawn = this.#ask({ type: 'render', source, look }) as Promise<string>;
    // Kept once drawn; one that failed is tried again when next asked.
    this.#drawn.set(key, drawn);
    drawn.catch(() => this.#drawn.delete(key));
    return drawn;
  }

  /**
   * The Mermaid diagram `source` as a PNG, in Mermaid's own light theme on
   * a white ground, as a public copy shows it (ADR 0010, the web's
   * `diagramPng`), and the width it shows at; or null if it doesn't draw.
   */
  async png(source: string): Promise<DrawnPng | null> {
    try {
      const svg = await this.draw(source, null);
      if (this.#ended) return null;
      const drawn = (await this.#ask({ type: 'png', svg, scale: PNG_SCALE })) as DrawnPng;
      return drawn.png.length > 0 && drawn.width > 0 ? drawn : null;
    } catch {
      return null;
    }
  }

  #ask(ask: Ask): Promise<string | DrawnPng> {
    const id = this.#next++;
    const answer = new Promise<string | DrawnPng>((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject });
    });
    if (this.#frame === 0) {
      this.#frame = this.#frames += 1;
      this.#ready = false;
      this.#changed();
      this.#arm();
    }
    if (!this.#ready || !this.#view) this.#queue.push({ ...ask, id });
    else {
      this.#post({ ...ask, id });
      // The frame draws one at a time: one already going keeps its time.
      if (this.#waiting.size === 1) this.#arm();
    }
    return answer;
  }

  /**
   * What the view of the frame numbered `frame` (`shown`) tells it, which
   * counts only while that frame is the one shown.
   */
  frame(frame: number): FrameCalls {
    const own = () => frame !== 0 && frame === this.#frame;
    return {
      attach: (view) => {
        if (own()) this.#attach(view);
      },
      heard: (text) => {
        if (own()) this.#heard(text);
      },
      loaded: () => {
        if (own()) this.#loaded();
      },
      failedToLoad: () => {
        if (own()) this.remove('notLoaded');
      },
      // The next diagram makes a new frame, rather than waiting on this one.
      gone: () => {
        if (own()) this.remove();
      },
    };
  }

  #attach(view: FrameView | null) {
    this.#view = view;
    if (view && this.#ready) this.#flush();
  }

  #heard(text: string) {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return;
    }
    if (!isFrameMessage(data)) return;
    if (data.type === 'ready') {
      this.#ready = true;
      // Sent once the view is there too (`attach`), if it isn't yet.
      if (this.#view) this.#flush();
    } else {
      const waiting = this.#waiting.get(data.id);
      this.#waiting.delete(data.id);
      if (data.type === 'rendered') waiting?.resolve(data.svg);
      else if (data.type === 'png') {
        const bytes = pngBytes(data.png);
        if (bytes) waiting?.resolve({ png: bytes, width: data.width });
        else waiting?.reject(new DiagramFailed('The diagram’s image didn’t come through'));
      } else waiting?.reject(new DiagramFailed(data.error));
    }
    this.#arm();
  }

  // Loaded without saying it's ready, the page got no Mermaid: fail at
  // once, rather than wait out the load's time.
  #loaded() {
    if (this.#ready) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.remove('notLoaded'), READY_MS);
  }

  #flush() {
    for (const queued of this.#queue.splice(0)) this.#post(queued);
  }

  #post(job: Job) {
    this.#view?.post(job);
  }

  /**
   * Time what the frame is doing now: loading, the diagram it is on, from
   * when it started it, or nothing, before it goes.
   */
  #arm() {
    clearTimeout(this.#timer);
    if (this.#frame === 0) return;
    if (!this.#ready) {
      this.#timer = setTimeout(() => this.remove('notLoaded'), LOAD_MS);
    } else if (this.#waiting.size > 0) {
      this.#timer = setTimeout(() => this.remove('tooLong'), DRAW_MS);
    } else {
      this.#timer = setTimeout(() => this.remove(), IDLE_MS);
    }
  }

  /** The frame removed, failing whatever it hadn't drawn with `reason`. */
  remove(reason: FrameReason = 'failed') {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#frame = 0;
    this.#ready = false;
    // Its view goes with it: the next frame's says it's there itself.
    this.#view = null;
    this.#queue.length = 0;
    for (const { reject } of this.#waiting.values()) reject(new DiagramFailed(reason, reason));
    this.#waiting.clear();
    this.#changed();
  }

  /** Ended with the session: the frame goes, and what was drawn with it. */
  end() {
    this.#ended = true;
    this.remove('locked');
    this.#drawn.clear();
    this.#listeners.clear();
  }
}

/** A PNG's bytes from the frame's base64; null for anything else. */
function pngBytes(base64: string): Uint8Array | null {
  try {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    // A PNG starts with its signature: anything else isn't one.
    const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    return signature.every((byte, at) => bytes[at] === byte) ? bytes : null;
  } catch {
    return null;
  }
}

/**
 * Why a diagram didn't draw, as a reader is told (the web's `failure`):
 * the frame's reason, or Mermaid's first line and, for a syntax error, its
 * last, which says what it expected; null for none to give.
 */
export function failureReason(
  error: unknown,
  frameWords: Record<FrameReason, string>,
): string | null {
  if (!(error instanceof DiagramFailed)) return null;
  if (error.reason) return frameWords[error.reason];
  const lines = error.message.trim().split('\n');
  const last = lines.length > 1 ? lines.at(-1) : undefined;
  const reason = [lines[0], last?.startsWith('Expecting') && last].filter(Boolean).join(' ');
  return reason || null;
}
