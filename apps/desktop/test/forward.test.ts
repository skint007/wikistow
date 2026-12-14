import { ANSWER_WAIT_HEADER } from '@wikistow/contracts';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { cookieChange, cookiesAfter, forward } from '../src/forward.ts';

const SERVER = 'https://wiki.example.com';
const COOKIE = '__Secure-better-auth.session_token=abc.def';

describe('forward', () => {
  it('notes a new session the server sets', async () => {
    const reply = new Response('{"ok":true}', {
      status: 201,
      headers: [
        ['set-cookie', '__Secure-better-auth.session_token=new.sig; Path=/; HttpOnly'],
        ['set-cookie', 'other=1'],
        ['content-type', 'application/json'],
      ],
    });
    const send: typeof fetch = async () => reply;
    const { response, setCookies } = await forward(
      new Request('app://wikistow/api/me'),
      { origin: SERVER, cookie: COOKIE },
      send,
    );
    expect(response.status).toBe(201);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(await response.json()).toEqual({ ok: true });
    expect(cookiesAfter(COOKIE, COOKIE, setCookies)).toBe(
      '__Secure-better-auth.session_token=new.sig; other=1',
    );
  });
});

describe('forward, when the page gives up', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A server that never answers, noting what it was sent and when it was given up. */
  function silent() {
    const seen: { headers?: Headers; signal?: AbortSignal | null } = {};
    const send: typeof fetch = async (_url, init) => {
      seen.headers = new Headers(init?.headers);
      seen.signal = init?.signal ?? null;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    };
    return { send, seen };
  }

  it('gives up a read the page waits for no longer, a moment after the page', async () => {
    vi.useFakeTimers();
    const { send, seen } = silent();
    const request = new Request('app://wikistow/api/pages', {
      headers: { [ANSWER_WAIT_HEADER]: '10000' },
    });
    let failed = false;
    const forwarded = forward(request, { origin: SERVER, cookie: COOKIE }, send).catch(() => {
      failed = true;
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(seen.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(seen.signal?.aborted).toBe(true);
    await forwarded;
    expect(failed).toBe(true);
    // The header is the app's own: the server isn't sent it.
    expect(seen.headers?.has(ANSWER_WAIT_HEADER)).toBe(false);
  });

  it('gives up its own request when the page’s is aborted', async () => {
    const { send, seen } = silent();
    const page = new AbortController();
    const request = new Request('app://wikistow/api/drafts', {
      method: 'POST',
      body: '{}',
      signal: page.signal,
    });
    const forwarded = forward(request, { origin: SERVER, cookie: COOKIE }, send);
    await vi.waitFor(() => expect(seen.signal).toBeDefined());
    page.abort();
    await expect(forwarded).rejects.toBeDefined();
    expect(seen.signal?.aborted).toBe(true);
  });

  it('keeps no deadline once the headers came, nor for a write', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | null | undefined;
    const send: typeof fetch = async (_url, init) => {
      signal = init?.signal;
      return new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } });
    };
    const read = new Request('app://wikistow/api/pages', {
      headers: { [ANSWER_WAIT_HEADER]: '10000' },
    });
    const { response } = await forward(read, { origin: SERVER, cookie: COOKIE }, send);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(signal?.aborted).toBe(false);
    expect(await response.json()).toEqual({ ok: true });

    const { send: never, seen } = silent();
    void forward(
      new Request('app://wikistow/api/drafts', { method: 'POST', body: '{}' }),
      { origin: SERVER, cookie: COOKIE },
      never,
    ).catch(() => {});
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(seen.signal?.aborted).toBe(false);
  });
});

describe('cookieChange', () => {
  const name = '__Secure-better-auth.session_token';

  it('drops what the server clears, and notices when nothing changed', () => {
    expect(cookieChange(COOKIE, [`${name}=; Max-Age=0; Path=/`])).toBeNull();
    expect(cookieChange(COOKIE, [])).toBeUndefined();
  });
});

describe('cookiesAfter', () => {
  const token = (value: string) => `__Secure-better-auth.session_token=${value}`;
  const DEVICE = 'wikistow-device';

  // Turning two-factor off replaces the session; an answer to New backup
  // codes, sent first, changes the device cookie meanwhile (#1184).
  it('keeps a replacement session when another cookie changed meanwhile', () => {
    const sent = token('old.sig');
    const now = cookiesAfter(sent, sent, [`${DEVICE}=1; Path=/; HttpOnly`]);
    expect(now).toBe(`${token('old.sig')}; ${DEVICE}=1`);
    const replaced = cookiesAfter(now ?? null, sent, [`${token('new.sig')}; Path=/; HttpOnly`]);
    expect(replaced).toBe(`${token('new.sig')}; ${DEVICE}=1`);
  });

  it('never puts back a session replaced meanwhile, nor clears the new one', () => {
    const now = `${token('new.sig')}; ${DEVICE}=1`;
    // A renewal of the old session, its answer landing after the new cookie.
    expect(cookiesAfter(now, token('old.sig'), [`${token('old.sig')}; Max-Age=604800`])).toBe(
      undefined,
    );
    // A refusal of the old session that expires its cookies.
    expect(
      cookiesAfter(now, token('old.sig'), [
        '__Secure-better-auth.session_token=; Max-Age=0',
        '__Secure-better-auth.dont_remember=; Max-Age=0',
      ]),
    ).toBe(undefined);
    // Its other cookies still count.
    expect(cookiesAfter(now, token('old.sig'), [`${DEVICE}=2`])).toBe(
      `${token('new.sig')}; ${DEVICE}=2`,
    );
  });

  it('keeps no session an answer brings after the one it went with signed out', () => {
    // A replacement sent before the sign-out, whose answer lands after it:
    // the device cookie stays, the session went.
    expect(cookiesAfter(`${DEVICE}=1`, token('old.sig'), [token('new.sig')])).toBe(undefined);
    // A sign-in from no session is taken.
    expect(cookiesAfter(`${DEVICE}=1`, `${DEVICE}=1`, [token('in.sig')])).toBe(
      `${DEVICE}=1; ${token('in.sig')}`,
    );
  });
});
