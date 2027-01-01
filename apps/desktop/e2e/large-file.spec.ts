import { expect, test } from '@playwright/test';
import type { IncomingMessage } from 'node:http';
import { selfSigned, tlsServer } from '../test/support/tls-server.ts';
import { launch, newProfile } from './desktop';

/**
 * A large file on its way to a server with HTTP/2, which one connection to
 * it carries beside everything else (#1940). Only the real app has
 * Electron's Node, whose HTTP/2 refuses every answer while a connection
 * holds more than 10 MB to send: the Node the other tests run in doesn't.
 */
test('a large file going up, or refused, leaves the app’s other requests answered', async () => {
  let arrived: (upload: IncomingMessage) => void = () => {};
  const held = new Promise<IncomingMessage>((resolve) => (arrived = resolve));
  const server = await tlsServer(await selfSigned(), (request, response) => {
    if (request.url === '/refused') {
      response.writeHead(413).end('{}');
    } else if (request.url === '/held') {
      // Read only once the test says so.
      request.on('end', () => response.end('{}'));
      arrived(request);
    } else if (request.url === '/read') {
      void held.then((upload) => upload.resume());
      response.end('{}');
    } else {
      // The file is on its way by then.
      void held.then(() => response.end('{}'));
    }
  });
  const env = { ...process.env, NODE_TLS_REJECT_UNAUTHORIZED: '0' } as Record<string, string>;
  const { app } = await launch(await newProfile(), [], undefined, env);
  try {
    // Main's own `fetch`, which sends the pages' requests on.
    const answers = await app.evaluate(async (_electron, origin) => {
      const status = (path: string, mib = 0) =>
        fetch(
          `${origin}${path}`,
          mib > 0 ? { method: 'PUT', body: new Uint8Array(mib * 1024 * 1024) } : {},
        ).then(
          (answer) => answer.status,
          (error: Error) => String(error.cause ?? error),
        );
      const taken = status('/held', 20);
      const beside = await status('/beside');
      const refused = await status('/refused', 36);
      const after = await status('/beside');
      await status('/read');
      return { beside, refused, after, taken: await taken };
    }, server.origin);
    expect(answers).toEqual({ beside: 200, refused: 413, after: 200, taken: 200 });
  } finally {
    await app.close();
    await server.close();
  }
});
