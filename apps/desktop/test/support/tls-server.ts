import * as x509 from '@peculiar/x509';
import { createServer as createH1Server } from 'node:https';
import { createSecureServer } from 'node:http2';
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';

const PROTOCOLS = ['h2', 'http/1.1'];

/**
 * A self-signed certificate for `localhost` and 127.0.0.1, made for this run
 * with Node's WebCrypto (CI's images have no openssl).
 */
export async function selfSigned(): Promise<{ key: string; cert: string }> {
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
  const keys = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  const now = Date.now();
  const certificate = await x509.X509CertificateGenerator.createSelfSigned(
    {
      serialNumber: '01',
      name: 'CN=localhost',
      notBefore: new Date(now - 60_000),
      notAfter: new Date(now + 24 * 60 * 60_000),
      keys,
      signingAlgorithm: algorithm,
      extensions: [
        new x509.SubjectAlternativeNameExtension([
          { type: 'dns', value: 'localhost' },
          { type: 'ip', value: '127.0.0.1' },
        ]),
      ],
    },
    crypto,
  );
  const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', keys.privateKey));
  const lines = pkcs8.toString('base64').match(/.{1,64}/g) ?? [];
  return {
    key: `-----BEGIN PRIVATE KEY-----\n${lines.join('\n')}\n-----END PRIVATE KEY-----\n`,
    cert: certificate.toString('pem'),
  };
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
 * A TLS server on a free local port: HTTP/2 and HTTP/1.1, as a proxy such
 * as Traefik offers them, taking the first the client names that it has
 * (`ALPNCallback`), or (`h2: false`) HTTP/1.1 only, offering no ALPN
 * protocol.
 */
export async function tlsServer(
  tls: { key: string; cert: string },
  handler: Handler,
  { h2 = true } = {},
): Promise<TlsServer> {
  const server = h2
    ? createSecureServer(
        {
          ...tls,
          allowHTTP1: true,
          ALPNCallback: ({ protocols }) => protocols.find((name) => PROTOCOLS.includes(name)),
        },
        handler as never,
      )
    : createH1Server({ ...tls, keepAliveTimeout: 60_000 }, handler);
  let connections = 0;
  server.on('secureConnection', () => {
    connections += 1;
  });
  // Every socket, even one still in its handshake, so closing never waits.
  const open = new Set<{ destroy: () => void }>();
  server.on('connection', (socket: Socket) => {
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

export type TunnelProxy = {
  url: string;
  /** Tunnels (CONNECT) it has opened. */
  tunnels: () => number;
  close: () => Promise<void>;
};

/** A proxy that only tunnels (CONNECT), answering anything else 405. */
export async function tunnelProxy(): Promise<TunnelProxy> {
  let tunnels = 0;
  const open = new Set<{ destroy: () => void }>();
  const proxy = createHttpServer((_request, response) => {
    response.statusCode = 405;
    response.end();
  });
  proxy.on('connect', (request: IncomingMessage, client: Socket) => {
    tunnels += 1;
    open.add(client);
    const [host = '', port = ''] = (request.url ?? '').split(':');
    const target = connect(Number(port), host, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      target.pipe(client).pipe(target);
    });
    target.on('error', () => client.destroy());
    client.on('error', () => target.destroy());
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
    tunnels: () => tunnels,
    close: () =>
      new Promise<void>((resolve) => {
        proxy.close(() => resolve());
        // The tunnels are kept alive, as the connections in them are.
        for (const socket of open) socket.destroy();
      }),
  };
}
