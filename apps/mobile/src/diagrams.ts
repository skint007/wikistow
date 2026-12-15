// The phone's diagram frame (ADR 0010), as the web's (`packages/ui/src/page/diagrams.ts`):
// a hidden WebView of its own, JavaScript on and no requests allowed,
// holding only Mermaid and the web's host script (`diagram.html`, built by
// `apps/mobile-editor`). It draws each diagram it is sent and hands back
// SVG text, which the reader and the editor show as an image, where nothing
// in it runs. The frame is shown for the first diagram, when Mermaid loads,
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

/** What the frame says to the app (`apps/web/diagram/host.js`). */
type FrameMessage =
  | { type: 'ready' }
  | { type: 'rendered'; id: number; svg: string }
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
    (data.type === 'failed' &&
      'id' in data &&
      typeof data.id === 'number' &&
      'error' in data &&
      typeof data.error === 'string'));

type Waiting = { resolve: (svg: string) => void; reject: (error: Error) => void };
type Job = { id: number; source: string; look: unknown };

/** What the frame's view does for it: say a message to the page in it. */
export type FrameView = { post: (message: object) => void };

/**
 * The session's diagrams. `draw` sends one to the frame, shown while
 * `shown()` (`DiagramFrameView`), which tells it what the page in it says
 * (`heard`), and when it has loaded (`loaded`) or couldn't (`failedToLoad`).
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
    const id = this.#next++;
    const drawn = new Promise<string>((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject });
    });
    // Kept once drawn; one that failed is tried again when next asked.
    this.#drawn.set(key, drawn);
    drawn.catch(() => this.#drawn.delete(key));
    if (this.#frame === 0) {
      this.#frame = this.#frames += 1;
      this.#ready = false;
      this.#changed();
      this.#arm();
    }
    if (!this.#ready || !this.#view) this.#queue.push({ id, source, look });
    else {
      this.#post({ id, source, look });
      // The frame draws one at a time: one already going keeps its time.
      if (this.#waiting.size === 1) this.#arm();
    }
    return drawn;
  }

  /** The frame's view, once its WebView is there, or null once it isn't. */
  attach(view: FrameView | null) {
    this.#view = view;
    if (view && this.#ready) this.#flush();
  }

  /** What the page in the frame said, as the WebView heard it. */
  heard(text: string) {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return;
    }
    if (this.#frame === 0 || !isFrameMessage(data)) return;
    if (data.type === 'ready') {
      this.#ready = true;
      // Sent once the view is there too (`attach`), if it isn't yet.
      if (this.#view) this.#flush();
    } else {
      const waiting = this.#waiting.get(data.id);
      this.#waiting.delete(data.id);
      if (data.type === 'rendered') waiting?.resolve(data.svg);
      else waiting?.reject(new DiagramFailed(data.error));
    }
    this.#arm();
  }

  /**
   * The frame's page has loaded. Loaded without saying it's ready, it got
   * no Mermaid: fail at once, rather than wait out the load's time.
   */
  loaded() {
    if (this.#frame === 0 || this.#ready) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.remove('notLoaded'), READY_MS);
  }

  /** The frame's page couldn't be read from the app's files. */
  failedToLoad() {
    if (this.#frame !== 0) this.remove('notLoaded');
  }

  #flush() {
    for (const queued of this.#queue.splice(0)) this.#post(queued);
  }

  #post(job: Job) {
    this.#view?.post({ type: 'render', ...job });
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
