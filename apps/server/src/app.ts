import {
  createRenderer,
  filePluginStore,
  readAiSettings,
  readMailSettings,
  type BlobStore,
  type Database,
  type Renderer,
} from '@wikistow/server';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { isIP } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  CLIENT_ADDRESS_HEADER,
  createAuth,
  EQUAL_TIME_AUTH_PATHS,
  EQUAL_TIME_FLOOR_MS,
  RECENT_SIGN_IN_AUTH_PATHS,
  SESSION_CODE_PATHS,
} from './auth/auth.ts';
import { createPasswordGuesses } from './auth/password-guesses.ts';
import type { Config } from './config.ts';
import { clientAddress } from './http/client-address.ts';
import type { AppEnv } from './http/env.ts';
import { ApiError, errorResponse, onError } from './http/errors.ts';
import { requestLogger, type Log } from './http/logger.ts';
import { isRecentlyAuthenticated } from './http/principal.ts';
import { createRoutes } from './http/mount.ts';
import { securityHeaders } from './http/security-headers.ts';
import { serveWebApp } from './http/static.ts';
import { createMailer, smtpDeliver, type Transport } from './mail/mailer.ts';
import { mountAccountRoutes } from './routes/accounts.ts';
import { mountAdminRoutes } from './routes/admin.ts';
import { mountAdminAiRoutes } from './routes/admin-ai.ts';
import { mountAiRoutes } from './routes/ai.ts';
import { mountAgentRoutes } from './routes/agents.ts';
import { mountContentRoutes } from './routes/content.ts';
import { mountDesktopRoutes } from './routes/desktop.ts';
import { mountPluginDraftRoutes } from './routes/plugin-drafts.ts';
import { mountPluginRoutes } from './routes/plugins.ts';
import { mountPublicLinkRoutes } from './routes/public-links.ts';
import { mountSystemRoutes } from './routes/system.ts';
import { mountTreeChangeRoutes } from './routes/tree-changes.ts';
import { mountCommentChangeRoutes } from './routes/comment-changes.ts';
import { mountContactsChangeRoutes } from './routes/contacts-changes.ts';
import { mountLiveRoutes } from './routes/live.ts';
import { aiSetup, mailSetup } from './settings.ts';

/**
 * Run `task` after any earlier task with the same key has finished. In
 * process only: WikiStow runs as a single server.
 */
const queues = new Map<string, Promise<unknown>>();
function oneAtATime<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve();
  const run = previous.then(task, task);
  const settled = run.catch(() => {});
  queues.set(key, settled);
  void settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });
  return run;
}

/**
 * Better Auth expires the session's cookies whenever a request finds no
 * session: a read of it, or any route that needs one, as the passkey list.
 * That session may be one this browser just replaced, as turning two-factor
 * on does, and an answer to a request sent with the old cookie can land
 * after the new one and sign the person out (#1143). Only the routes that
 * end the session on purpose expire them: signing out, deleting the
 * account, and a password sign-in that still waits for a second factor.
 */
const SESSION_ENDING_AUTH_PATHS = /^\/api\/auth\/(sign-out|delete-user(\/.*)?|sign-in\/.*)$/;
// The session's cookies, as `__Secure-better-auth.…` over HTTPS; the data
// cookie may be cut into numbered chunks.
const SESSION_COOKIE =
  /^(__Secure-)?better-auth\.(session_token|session_data(\.\d+)?|dont_remember)$/;

function keepSessionCookies(path: string, response: Response): void {
  if (SESSION_ENDING_AUTH_PATHS.test(path)) return;
  const cookies = response.headers.getSetCookie();
  const kept = cookies.filter((cookie) => {
    const [pair = '', ...attributes] = cookie.split(';');
    const at = pair.indexOf('=');
    const name = pair.slice(0, at).trim();
    const value = pair.slice(at + 1).trim();
    const expires = value === '' || attributes.some((a) => /^max-age=0$/i.test(a.trim()));
    return !(expires && SESSION_COOKIE.test(name));
  });
  if (kept.length === cookies.length) return;
  response.headers.delete('set-cookie');
  for (const cookie of kept) response.headers.append('set-cookie', cookie);
}

export type AppDeps = {
  db: Database;
  config: Config;
  log: Log;
  blobs: BlobStore;
  /** How mail is sent; tests record it instead. */
  transport?: Transport;
  /** Renders public copies (ADR 0005); one worker for the whole server. */
  renderer?: Renderer;
};

const BLOB_UPLOAD = /^\/api\/pages\/[^/]+\/blobs$/;

// As `liveRoutes.MESSAGES_BODY_BYTES`, which a fold's request is kept within.
const JSON_BODY_LIMIT = 1024 * 1024;

/** Build the whole HTTP app. Tests call this with their own database, log sink, and mailbox. */
export function createApp({
  db,
  config,
  log,
  blobs,
  transport = smtpDeliver,
  renderer = createRenderer(),
}: AppDeps) {
  const app = new Hono<AppEnv>();
  const guesses = createPasswordGuesses({ db, config });
  const mailer = createMailer({
    setup: async () => mailSetup(config.smtp, await readMailSettings(db, config.authSecret)),
    transport,
  });
  const auth = createAuth({ db, config, mailer, log, guesses });

  app.use(
    securityHeaders({
      https: config.publicOrigin.startsWith('https:'),
      origin: config.publicOrigin,
    }),
  );
  app.use(requestLogger(log));
  const tooLarge = (c: Context<AppEnv>) =>
    errorResponse(c, new ApiError('payload-too-large', 'Request body is too large'));
  const jsonLimit = bodyLimit({ maxSize: JSON_BODY_LIMIT, onError: tooLarge });
  // Attachment uploads stream to disk, so their limit is checked from the
  // stated length (and again while streaming) rather than by buffering the
  // body, which Hono's limiter does when no length is given. One naming its
  // hash may be bytes the server stores already, which go again whatever
  // the limit is now: the route checks its length, before reading any of
  // it. Everything else is small JSON.
  const blobLimit: MiddlewareHandler<AppEnv> = async (c, next) => {
    const length = Number(c.req.header('content-length'));
    if (length > config.limits.uploadBytes && !c.req.query('hash')) return tooLarge(c);
    await next();
  };
  app.use('/api/*', (c, next) => {
    if (BLOB_UPLOAD.test(c.req.path)) return blobLimit(c, next);
    // Owner actions that carry a wrap or envelope for every record or member
    // set their own, larger limit, which applies once the session is checked.
    return routes.hasOwnBodyLimit(c.req.method, c.req.path) ? next() : jsonLimit(c, next);
  });

  // Answers that would show whether an address has an account take a fixed
  // time. Matched on the raw path, as Better Auth's router matches it.
  app.use('/api/auth/*', async (c, next) => {
    const path = new URL(c.req.url).pathname.slice('/api/auth'.length);
    if (!(EQUAL_TIME_AUTH_PATHS as readonly string[]).includes(path)) return next();
    const started = performance.now();
    await next();
    let remaining: number;
    while ((remaining = EQUAL_TIME_FLOOR_MS - (performance.now() - started)) > 0) {
      await sleep(remaining);
    }
  });
  // Better Auth matches disabled paths literally, so the parameterised OAuth
  // callback is closed here. No social providers are configured anyway.
  app.all('/api/auth/callback/*', (c) => errorResponse(c, new ApiError('not-found', 'Not found')));
  app.on(['GET', 'POST'], '/api/auth/*', async (c) => {
    // Suspension applies to every authenticated request, Better Auth's included.
    // Refresh is left to Better Auth's own handler, which sends the renewed cookie.
    const current = c.req.header('cookie')
      ? await auth.api.getSession({ headers: c.req.raw.headers, query: { disableRefresh: true } })
      : null;
    if (current?.user.suspendedAt)
      throw new ApiError('account-suspended', 'This account is suspended');
    // Code checks made with an existing session (confirming a new
    // authenticator) also need a recent sign-in. Otherwise a stale stolen
    // session could guess codes until one lands and comes out "recent". The
    // sign-in flow itself carries no session, so it is unaffected.
    const gated =
      RECENT_SIGN_IN_AUTH_PATHS.has(c.req.path) ||
      (current !== null && SESSION_CODE_PATHS.has(c.req.path));
    if (gated && !isRecentlyAuthenticated(current?.session.authenticatedAt)) {
      throw new ApiError('reauth-required', 'Sign in again to change how you sign in');
    }
    const headers = new Headers(c.req.raw.headers);
    headers.delete(CLIENT_ADDRESS_HEADER);
    const address = clientAddress(c, config.trustProxy);
    if (isIP(address)) headers.set(CLIENT_ADDRESS_HEADER, address);
    const request = new Request(c.req.raw, { headers });
    // Better Auth checks for an authenticator and then adds one, outside any
    // transaction. One setup at a time per account keeps that from racing;
    // the unique index on the account is the backstop.
    const handle =
      c.req.path === '/api/auth/two-factor/enable' && current
        ? () => oneAtATime(`2fa:${current.user.id}`, () => auth.handler(request))
        : () => auth.handler(request);
    // Password checks here spend the signed-in account's allowance, or at
    // sign-in the submitted address's (see the before-hook in auth.ts).
    const { result, setCookies } = await guesses.scope(
      { email: current?.user.email ?? null, cookie: c.req.header('cookie') },
      handle,
    );
    for (const cookie of setCookies) result.headers.append('set-cookie', cookie);
    keepSessionCookies(c.req.path, result);
    return result;
  });
  const routes = createRoutes({ app, auth, db, config });
  mountSystemRoutes(routes, {
    db,
    publicOrigin: config.publicOrigin,
    identityRotation: config.identityRotation ?? true,
    limits: config.limits,
  });
  mountAccountRoutes(routes, {
    db,
    auth,
    guesses,
    mailer,
    log,
    publicOrigin: config.publicOrigin,
  });
  mountAdminRoutes(routes, { db, auth, config, mailer, transport, log });
  mountContentRoutes(routes, {
    db,
    blobs,
    limits: config.limits,
    contentLimits: config.contentLimits,
    minKdf: config.minKdf,
    bulkLarge: config.bulkLarge,
    identityRotation: config.identityRotation ?? true,
    log,
  });
  // The database names each space whose tree changes (`listenForTreeChanges`).
  const treeChanges = mountTreeChangeRoutes(routes, { db, log });
  // And each change to a comment, on the same listener.
  const commentChanges = mountCommentChangeRoutes(routes, { db, log });
  // And each new version of a person's contacts record, on the same listener.
  const contactsChanges = mountContactsChangeRoutes(routes, { db, log });
  // Live sessions relay in memory, and hear of ends and moved heads on the same listener.
  const live = mountLiveRoutes(routes, {
    db,
    log,
    storageBytes: config.limits.storageBytes,
    rateLimit: config.rateLimit,
  });
  mountAgentRoutes(routes, { db });
  mountDesktopRoutes(routes, { db, auth });
  mountAdminAiRoutes(routes, { db, config, log });
  // Read for each request, so a change on the admin page applies at once.
  mountAiRoutes(routes, {
    current: async () => aiSetup(config.ai, await readAiSettings(db, config.authSecret)),
    log,
  });
  // Library plugins' files live beside the attachment blobs, so backups take both.
  const pluginStore = filePluginStore(config.blobDir);
  mountPluginRoutes(routes, {
    db,
    plugins: pluginStore,
    catalogFollowed: (config.pluginCatalog ?? null) !== null,
  });
  mountPluginDraftRoutes(routes, { db, plugins: pluginStore });
  // Public pages (`/p/<id>`) answer before the web app's fallback would.
  mountPublicLinkRoutes(routes, { db, renderer, limits: config.limits });
  if (config.webDist) serveWebApp(app, config.webDist);

  app.notFound((c) => errorResponse(c, new ApiError('not-found', 'Not found')));
  app.onError(onError(log));
  return { app, auth, treeChanges, commentChanges, contactsChanges, live, renderer };
}
