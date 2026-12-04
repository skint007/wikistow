/** Host names that mean this machine, as `URL` writes them. */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The origin of the server an address names, if an app may sign in or enroll
 * there, or null. Shared by the CLI and the desktop app, which each say no in
 * their own words.
 *
 * - `https:`, or plain `http:` only to this machine: a session or bearer token
 *   must not cross a network in the clear.
 * - No user name or password in the address: keeping only the origin would
 *   drop them silently, and the person meant something else.
 * - Only addresses that have an origin (`https://host[:port]`); any path,
 *   query or fragment is dropped, as the server lives at its origin.
 */
export function serverOrigin(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  const local = LOOPBACK.has(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
  if (url.username || url.password) return null;
  return url.origin;
}
