// The web clipper's protocol version and limits (ADR 0017, decision 4),
// with no zod: the extension bundles this file, and the app's schemas in
// ./clip-protocol.ts hold every message to it.

/** The protocol version the extension speaks, and the app's schemas take. */
export const CLIP_PROTOCOL = 1;

/** The most a message may be as JSON, which the app reads; the extension refuses larger before sending. */
export const MAX_MESSAGE_BYTES = 48 * 1024 * 1024;
/** At most this much HTML, or text, in a clip. */
export const MAX_CLIP_CHARS = 16 * 1024 * 1024;
/** A screenshot's image, at most, as the app reads its bytes. */
export const MAX_SCREENSHOT_BYTES = 24 * 1024 * 1024;
/** A screenshot's base64, at most: exactly what holds `MAX_SCREENSHOT_BYTES` (32 MiB). */
export const MAX_SCREENSHOT_CHARS = (MAX_SCREENSHOT_BYTES / 3) * 4;
export const MAX_TITLE = 500;
/** A byline or a site's name, at most. */
export const MAX_NAME = 500;
/** A tab's address, at most: longer than any browser keeps in its address bar. */
export const MAX_URL = 32 * 1024;
export const MAX_NOTE = 10_000;
export const MAX_TAGS = 20;
export const MAX_TAG = 100;
/** A folder search, at most. */
export const MAX_QUERY = 200;
/** A message's ID, at most. */
export const MAX_CLIP_ID = 100;
/** A message's `type`, at most, as the envelope reads it. */
export const MAX_CLIP_TYPE = 20;
/** The extension's version, or the browser's name, in a `hello`. */
export const MAX_AGENT = 50;
