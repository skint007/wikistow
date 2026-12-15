import { z } from 'zod';
import type { RouteDef } from '../route.ts';

/** 32 random bytes, or a SHA-256 hash, in base64url. */
const Base64Url32 = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/**
 * Desktop sign-in (RFC 8252, with a PKCE-style verifier). The desktop app
 * makes a random verifier and opens the system browser at
 * `/desktop-sign-in?challenge=<SHA-256 of it>`. The person, signed in there,
 * approves, and the browser opens `wikistow://signed-in?code=…`. The app then
 * redeems the code with its verifier for a desktop session of its own.
 *
 * The AUR's beta app installs beside the stable one, so it claims links of
 * its own: it adds `&app=beta`, and the browser opens
 * `wikistow-beta://signed-in?code=…` instead.
 */
export const DESKTOP_LINKS = {
  stable: 'wikistow://signed-in',
  beta: 'wikistow-beta://signed-in',
} as const;
/** Which desktop app started the sign-in: the beta, or by default the stable one. */
export const DesktopApp = z.enum(['stable', 'beta']);
export type DesktopApp = z.infer<typeof DesktopApp>;

/**
 * What kind of device an app session is on: a computer, with the desktop
 * app, or a phone, with the phone app, which says so when it redeems.
 */
export const AppDevice = z.enum(['computer', 'phone']);
export type AppDevice = z.infer<typeof AppDevice>;

export const Challenge = Base64Url32;
export const HandoffCode = Base64Url32;
export const Verifier = Base64Url32;

/** The signed-in person approves a desktop sign-in. */
export const approveHandoff = {
  method: 'POST',
  path: '/api/desktop/handoffs',
  body: z.object({ challenge: Challenge }),
  response: z.object({ code: HandoffCode }),
} as const satisfies RouteDef;

/**
 * The desktop app redeems its code. The answer is the session cookie, as a
 * `name=value` pair, which the app sends on its own requests and never shows
 * to its pages. Browsers can't call this: a request with an `Origin` is refused.
 * The phone app redeems the same way, with `device: 'phone'`; without it the
 * session is a computer's. A server older than that field ignores it.
 */
export const redeemHandoff = {
  method: 'POST',
  path: '/api/desktop/sessions',
  body: z.object({ code: HandoffCode, verifier: Verifier, device: AppDevice.optional() }),
  response: z.object({ cookie: z.string().min(1) }),
} as const satisfies RouteDef;

export const DesktopSession = z.object({
  id: z.uuid(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  /** The session this request came with: the app being looked at. */
  current: z.boolean(),
  /**
   * A computer's desktop app or a phone's app. A server older than the
   * phone app's sessions leaves it out: every app was a computer's then.
   */
  device: AppDevice.optional(),
});
export type DesktopSession = z.infer<typeof DesktopSession>;

/**
 * The desktop and phone apps signed in to the account, newest first. The
 * route keeps the desktop app's name, which older apps call it by.
 */
export const listDesktopSessions = {
  method: 'GET',
  path: '/api/me/desktop-sessions',
  response: z.object({ sessions: z.array(DesktopSession) }),
} as const satisfies RouteDef;

/** Sign one desktop or phone app out. Its next request finds no session. */
export const revokeDesktopSession = {
  method: 'DELETE',
  path: '/api/me/desktop-sessions/:sessionId',
  params: z.object({ sessionId: z.uuid() }),
  response: z.object({}),
} as const satisfies RouteDef;
