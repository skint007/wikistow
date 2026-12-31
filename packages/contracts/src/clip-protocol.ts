// The web clipper's messages (docs/adr/0017-web-clipper.md, decisions 4
// and 5): what the extension sends the desktop app through
// wikistow-clip-host, and what comes back. Each message from the
// extension has `v`, an `id` its answers repeat, and a `type`. The app checks every message against
// these schemas (apps/desktop/src/clip); the extension (apps/clipper)
// imports only the types and the limits, from `./clip-limits`, so zod
// stays out of its bundle.
import { z } from 'zod';
import {
  CLIP_PROTOCOL,
  MAX_CLIP_CHARS,
  MAX_CLIP_ID,
  MAX_CLIP_TYPE,
  MAX_NAME,
  MAX_NOTE,
  MAX_QUERY,
  MAX_SCREENSHOT_CHARS,
  MAX_TAG,
  MAX_TAGS,
  MAX_TITLE,
  MAX_URL,
  MAX_AGENT,
} from './clip-limits.ts';
import { FolderId, PageId, SpaceId } from './records/ids.ts';

export * from './clip-limits.ts';

const Id = z.string().min(1).max(MAX_CLIP_ID);

/** What every message from the extension carries, read first. */
export const Envelope = z.object({ v: z.number(), id: Id, type: z.string().max(MAX_CLIP_TYPE) });

/**
 * Standard base64, padded, checked without a regular expression that
 * backtracks: a screenshot's is tens of megabytes.
 */
export function isBase64(text: string): boolean {
  if (text.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(text)) return false;
  const padding = text.indexOf('=');
  return padding === -1 || (padding >= text.length - 2 && /^=+$/.test(text.slice(padding)));
}

/** What a clip captured: a screenshot has no HTML or text. */
export const ClipMode = z.enum(['link', 'selection', 'article', 'page', 'screenshot']);
export type ClipMode = z.infer<typeof ClipMode>;
/** The modes the content script captures as HTML or text. */
export const TextMode = ClipMode.exclude(['screenshot']);
export type TextMode = z.infer<typeof TextMode>;

/** One of the extension's clips, every field held to its limit (ADR 0017, decisions 4 and 5). */
export const ClipMessage = z
  .strictObject({
    v: z.literal(CLIP_PROTOCOL),
    id: Id,
    type: z.literal('clip'),
    mode: ClipMode,
    url: z.string().min(1).max(MAX_URL),
    title: z.string().max(MAX_TITLE),
    note: z.string().max(MAX_NOTE).default(''),
    tags: z.array(z.string().max(MAX_TAG)).max(MAX_TAGS).default([]),
    html: z.string().max(MAX_CLIP_CHARS).default(''),
    text: z.string().max(MAX_CLIP_CHARS).default(''),
    byline: z.string().max(MAX_NAME).nullable().default(null),
    siteName: z.string().max(MAX_NAME).nullable().optional(),
    folder: z.strictObject({ spaceId: SpaceId, folderId: FolderId.nullable() }),
    /**
     * A screenshot's image as base64, in `screenshot` mode alone, which has
     * no HTML or text. The app checks its bytes as the clip is taken.
     */
    screenshot: z.string().max(MAX_SCREENSHOT_CHARS).refine(isBase64).default(''),
  })
  .refine((clip) => (clip.mode === 'screenshot') === (clip.screenshot !== ''))
  .refine((clip) => clip.mode !== 'screenshot' || (clip.html === '' && clip.text === ''));
export type ClipMessage = z.infer<typeof ClipMessage>;

/** The messages the app answers. */
export const Message = z.discriminatedUnion('type', [
  z.strictObject({
    v: z.literal(CLIP_PROTOCOL),
    id: Id,
    type: z.literal('hello'),
    extension: z.string().max(MAX_AGENT).optional(),
    browser: z.string().max(MAX_AGENT).optional(),
  }),
  z.strictObject({ v: z.literal(CLIP_PROTOCOL), id: Id, type: z.literal('open') }),
  z.strictObject({
    v: z.literal(CLIP_PROTOCOL),
    id: Id,
    type: z.literal('folders'),
    query: z.string().max(MAX_QUERY),
  }),
  ClipMessage,
  z.strictObject({
    v: z.literal(CLIP_PROTOCOL),
    id: Id,
    type: z.literal('show'),
    spaceId: SpaceId,
    pageId: PageId,
  }),
]);
export type Message = z.infer<typeof Message>;

/**
 * A message as the extension writes it, before its version and ID: what
 * the app's schemas take, with their defaults left out.
 */
export type Request =
  z.input<typeof Message> extends infer M
    ? M extends unknown
      ? Omit<M, 'v' | 'id'>
      : never
    : never;
/** What a clip carries, as the extension writes it. */
export type Clip = Omit<z.input<typeof ClipMessage>, 'v' | 'id' | 'type'>;

/** Why the app, or the helper, refused a message. */
export const ErrorCode = z.enum([
  'version',
  'invalid',
  'too-large',
  'signed-out',
  'locked',
  'no-folder',
  'not-allowed',
  'busy',
  'failed',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

/**
 * How the app is, as the extension shows it (ADR 0017, decision 7): the
 * helper says `closed`, and `starting` while it opens the app; the app
 * says `starting` until its page loads, then the rest.
 */
export const AppState = z.enum(['closed', 'starting', 'signed-out', 'locked', 'ready']);
export type AppState = z.infer<typeof AppState>;

/** The app's state, as the app itself says it: only the helper says `closed`. */
export type ClipAppState = Exclude<AppState, 'closed'>;

export type Status = {
  type: 'status';
  app: AppState;
  /** Only from the app itself; the helper says `closed` and `starting` alone. */
  offline?: boolean;
  appVersion?: string;
  /** The account in use, which clips go to, where the app has several (#1883). */
  account?: { name: string; server: string };
  protocols?: { min: number; max: number };
};

/** A folder the app offers: its path is the app's to show, kept only for this session. */
export type Folder = { spaceId: string; folderId: string | null; path: string };

export type Saved = {
  type: 'saved';
  spaceId: string;
  pageId: string;
  title: string;
  path: string;
  images: { saved: number; skipped: number };
  faithful: boolean;
};

/** Any answer, from the app or the helper. */
export type Answer = { v: number; id?: string } & (
  | Status
  | { type: 'folders'; recent: Folder[]; matches: Folder[] }
  | { type: 'accepted'; waits: null | 'starting' | 'unlock' }
  | Saved
  | { type: 'shown' }
  | { type: 'error'; code: ErrorCode; message?: string; min?: number; max?: number }
);

/** An answer as the app writes it, before the socket adds its version. */
export type Reply = Answer extends infer A ? (A extends unknown ? Omit<A, 'v'> : never) : never;
