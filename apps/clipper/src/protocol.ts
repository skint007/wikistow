// What the extension and the desktop app say to each other through
// wikistow-clip-host (ADR 0017, decision 4). The messages' shapes and
// limits are @wikistow/contracts' (clip-protocol), which the app checks
// every message against; the extension takes only their types and the
// limits, so zod stays out of its bundle. Each message has `v`, an `id`
// its answers repeat, and a `type`.
import { CLIP_PROTOCOL, MAX_TAG, MAX_TAGS } from '@wikistow/contracts/clip-limits';
import type { Request, Status } from '@wikistow/contracts/clip-protocol';

export {
  MAX_CLIP_CHARS,
  MAX_MESSAGE_BYTES,
  MAX_NAME,
  MAX_NOTE,
  MAX_QUERY,
  MAX_SCREENSHOT_CHARS,
  MAX_TAG,
  MAX_TAGS,
  MAX_TITLE,
  MAX_URL,
} from '@wikistow/contracts/clip-limits';
export type {
  Answer,
  AppState,
  Clip,
  ClipMode,
  ErrorCode,
  Folder,
  Request,
  Saved,
  Status,
  TextMode,
} from '@wikistow/contracts/clip-protocol';

/** The protocol version this extension speaks. */
export const PROTOCOL = CLIP_PROTOCOL;

/** The native messaging hosts, stable first: one extension serves both apps. */
export const HOSTS = {
  stable: 'io.github.skint007.wikistow',
  beta: 'io.github.skint007.wikistow_beta',
} as const;
export type HostKey = keyof typeof HOSTS;

/** A message to send: the request with its version and a fresh ID. */
export const envelope = <R extends Request>(request: R) => ({
  v: PROTOCOL,
  id: crypto.randomUUID(),
  ...request,
});

/** The tags the person typed, split at commas, each once, within the app's limits. */
export function parseTags(typed: string): string[] {
  const tags = typed
    .split(',')
    .map((tag) => tag.trim().slice(0, MAX_TAG))
    .filter(Boolean);
  return [...new Set(tags)].slice(0, MAX_TAGS);
}

/** Whether the app takes this extension's protocol version. */
export const speaks = (status: Status) =>
  !status.protocols || (status.protocols.min <= PROTOCOL && PROTOCOL <= status.protocols.max);
