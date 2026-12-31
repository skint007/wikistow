import { extname, isAbsolute, join, relative, resolve } from 'node:path';

/**
 * The origin of an account's pages (`Slot`), workers and API requests, or
 * the sign-in page's. One each, so the browser itself keeps apart what
 * they store, and each request and bridge call says whose it is (#1883).
 */
export const originOf = (slot: string) => `app://${slot}`;

/** The host of an `app:` address, or null for any other. */
export function appHost(address: string): string | null {
  try {
    const { protocol, host } = new URL(address);
    return protocol === 'app:' && host ? host : null;
  } catch {
    return null;
  }
}

/**
 * The built web app's file for a path under an account's origin, as the server
 * serves it: the file itself, or `index.html` for any extensionless path, so
 * a reload on a nested route still loads the app. Null for API paths and for
 * anything outside the build.
 */
export function appFile(dist: string, pathname: string): string | null {
  if (pathname.startsWith('/api/')) return null;
  let path: string;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const root = resolve(dist);
  const file = resolve(join(root, path));
  const inside = relative(root, file);
  if (inside.startsWith('..') || isAbsolute(inside)) return null;
  if (inside === '' || extname(file) === '') return join(root, 'index.html');
  return file;
}
