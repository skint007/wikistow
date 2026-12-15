import { createHash, randomBytes } from 'node:crypto';
import { expect } from 'vite-plus/test';
import type { Browser, TestApp } from './harness.ts';

/** A verifier and its challenge, as the desktop app makes them. */
export function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

/** The handoff code `person`'s browser approves for a desktop app's `challenge`. */
export async function approve(person: { browser: Browser }, challenge: string): Promise<string> {
  const res = await person.browser.request('/api/desktop/handoffs', {
    method: 'POST',
    json: { challenge },
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { code: string }).code;
}

/**
 * The desktop app's request: no Origin, no cookies of its own. The phone
 * app's is the same, saying it is a phone (`device`).
 */
export const redeem = (t: TestApp, code: string, verifier: string, device?: 'phone' | 'computer') =>
  t.app.request('/api/desktop/sessions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, verifier, ...(device && { device }) }),
  });

/** The cookie of a new desktop session for `person`, as the app keeps it, or a phone's. */
export async function desktopCookie(
  t: TestApp,
  person: { browser: Browser },
  device?: 'phone',
): Promise<string> {
  const { verifier, challenge } = pkce();
  const res = await redeem(t, await approve(person, challenge), verifier, device);
  expect(res.status).toBe(200);
  return ((await res.json()) as { cookie: string }).cookie;
}

/** A request as the desktop app's main process sends it. */
export const asDesktop = (t: TestApp, cookie: string, path: string, init: RequestInit = {}) =>
  t.app.request(path, { ...init, headers: { cookie } });
