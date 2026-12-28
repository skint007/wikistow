import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer, request, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

/** Build the web app again into `folder`, as another commit would (`second-build.ts`). */
export async function buildAgain(folder: string): Promise<void> {
  const script = fileURLToPath(new URL('./second-build.ts', import.meta.url));
  await promisify(execFile)(process.execPath, [script, folder], { maxBuffer: 1 << 26 });
}

/**
 * An address of its own in front of the test server at `origin`, which a
 * test can deploy another build to while the shared server, and every other
 * spec on it, keeps the build it has. Until `deploy(folder)`, everything
 * comes from that server. After it, the app's files come from `folder`,
 * with the headers the server gives the app's own, and one the new build
 * hasn't is gone.
 */
export async function inFrontOf(origin: string) {
  const { host } = new URL(origin);
  let folder: string | null = null;

  const pass = (
    options: { method: string; path: string; headers: IncomingHttpHeaders },
    answered: Parameters<typeof request>[2],
  ) => request(origin, options as never, answered);
  /** The security headers the server gives an app page. */
  const appHeaders = () =>
    new Promise<IncomingHttpHeaders>((resolve, reject) => {
      pass({ method: 'GET', path: '/index.html', headers: { host } }, (answer) => {
        answer.resume();
        const { 'content-length': _length, 'content-type': _type, ...rest } = answer.headers;
        resolve(rest);
      })
        .on('error', reject)
        .end();
    });

  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', origin).pathname;
    const servers = /^\/(api|p|plugins)(\/|$)/.test(path);
    if (folder !== null && !servers) {
      void (async () => {
        const file = extname(path) ? path : '/index.html';
        const bytes = await readFile(join(folder, file)).catch(() => null);
        if (!bytes) return res.writeHead(404).end();
        const headers = await appHeaders();
        res.writeHead(200, { ...headers, 'content-type': TYPES[extname(file)] ?? '' }).end(bytes);
      })().catch(() => res.destroy());
      return;
    }
    // The server knows itself by its own address.
    const headers = { ...req.headers, host, ...(req.headers.origin && { origin }) };
    const up = pass({ method: req.method ?? 'GET', path: req.url ?? '/', headers }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    up.on('error', () => res.destroy());
    res.on('close', () => up.destroy());
    req.pipe(up);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    deploy: (built: string) => {
      folder = built;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
