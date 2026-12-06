import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createH1Server } from 'node:https';
import { createSecureServer } from 'node:http2';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A self-signed certificate for `localhost`, made with openssl for this run. */
export function selfSigned(): { key: string; cert: string } {
  const dir = mkdtempSync(join(tmpdir(), 'wikistow-tls-'));
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
        '-addext',
        'subjectAltName=DNS:localhost,IP:127.0.0.1',
        '-keyout',
        join(dir, 'key.pem'),
        '-out',
        join(dir, 'cert.pem'),
      ],
      { stdio: 'ignore' },
    );
    return {
      key: readFileSync(join(dir, 'key.pem'), 'utf8'),
      cert: readFileSync(join(dir, 'cert.pem'), 'utf8'),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Over HTTP/2, Node's compatibility request and response, used as these. */
export type Handler = (request: IncomingMessage, response: ServerResponse) => void;

export type TlsServer = {
  origin: string;
  /** TLS connections the server has accepted. */
  connections: () => number;
  close: () => Promise<void>;
};

/**
 * A TLS server on a free local port: HTTP/2 only, as a proxy such as Traefik
 * offers it, or (`h2: false`) HTTP/1.1 only, offering no ALPN protocol.
 */
export async function tlsServer(
  tls: { key: string; cert: string },
  handler: Handler,
  { h2 = true } = {},
): Promise<TlsServer> {
  const server = h2
    ? createSecureServer({ ...tls, allowHTTP1: false }, handler as never)
    : createH1Server({ ...tls, keepAliveTimeout: 60_000 }, handler);
  let connections = 0;
  const open = new Set<{ destroy: () => void }>();
  server.on('secureConnection', (socket) => {
    connections += 1;
    open.add(socket);
    socket.on('close', () => open.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `https://127.0.0.1:${port}`,
    connections: () => connections,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const socket of open) socket.destroy();
      }),
  };
}
