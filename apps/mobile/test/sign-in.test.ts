import sodium from 'libsodium-wrappers-sumo';
import { beforeAll, describe, expect, it, vi } from 'vite-plus/test';
import {
  accountPage,
  base64url,
  endUnused,
  isReturnLink,
  newVerifier,
  RETURN_LINK,
  signIn,
  type SignInTools,
  typedAddress,
} from '../src/sign-in.ts';

const SERVER = 'https://wiki.example.com';
const CODE = 'c'.repeat(43);
const COOKIE = 'wikistow.session_token=abc.def';

beforeAll(() => sodium.ready);

const sha256 = (bytes: Uint8Array) => sodium.crypto_hash_sha256(bytes);
const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));
/** Base64url as the platform's own `btoa` gives it, less its padding. */
const expectedBase64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
/** The challenge the server works out for a verifier: the hash of its text. */
const challengeOf = (verifier: string) =>
  expectedBase64url(sha256(new TextEncoder().encode(verifier)));

/** What a test's server was asked, and what its browser was opened at. */
type Seen = { requests: Request[]; opened: string[] };

/**
 * Tools for one sign-in: a server that answers as `answers` says, and a
 * browser that comes back with `link`.
 */
function tools({
  installation = { origin: SERVER } as object | Response | 'down',
  redeemed = { cookie: COOKIE } as object | Response | 'down',
  link = `${RETURN_LINK}?code=${CODE}` as string | null,
  browserOpens = true,
} = {}): SignInTools & { seen: Seen } {
  const seen: Seen = { requests: [], opened: [] };
  const answer = (given: object | Response | 'down', extra: object) => {
    if (given === 'down') throw new TypeError('Network request failed');
    return given instanceof Response ? given : Response.json({ ...extra, ...given });
  };
  return {
    seen,
    send: async (input, init) => {
      const request = new Request(input, init);
      seen.requests.push(request);
      return new URL(request.url).pathname === '/api/installation'
        ? answer(installation, {
            installationId: '0190a8e2-7b1c-7c3e-9d2a-5f6b7c8d9e0f',
            publicRegistration: false,
          })
        : answer(redeemed, {});
    },
    randomBytes,
    sha256,
    browse: async (url, returnLink) => {
      expect(returnLink).toBe('wikistow://signed-in');
      seen.opened.push(url);
      if (!browserOpens) throw new Error('no browser');
      return link;
    },
  };
}

describe('typedAddress', () => {
  it('takes an address as typed, and a bare name as https', () => {
    expect(typedAddress('https://wiki.example.com')).toBe('https://wiki.example.com');
    expect(typedAddress('  wiki.example.com  ')).toBe('https://wiki.example.com');
    expect(typedAddress('wiki.example.com:8443/some/page?x=1')).toBe(
      'https://wiki.example.com:8443',
    );
    expect(typedAddress('HTTPS://Wiki.Example.com/')).toBe('https://wiki.example.com');
  });

  it('takes http only for this device itself', () => {
    expect(typedAddress('http://localhost:3000')).toBe('http://localhost:3000');
    expect(typedAddress('http://127.0.0.1:3000')).toBe('http://127.0.0.1:3000');
    expect(typedAddress('http://wiki.example.com')).toBeNull();
  });

  it('refuses what is no server address', () => {
    for (const typed of [
      '',
      '   ',
      'https://',
      'ftp://wiki.example.com',
      'https://me:pw@wiki.example.com',
    ]) {
      expect(typedAddress(typed)).toBeNull();
    }
  });
});

describe('base64url', () => {
  it('writes bytes as the platform does, at every length', () => {
    for (let length = 0; length < 40; length += 1) {
      const bytes = randomBytes(length);
      expect(base64url(bytes)).toBe(expectedBase64url(bytes));
    }
  });
});

describe('newVerifier', () => {
  it('makes 32 random bytes and the hash of their text, as the desktop app does', () => {
    const { verifier, challenge } = newVerifier(tools());
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toBe(challengeOf(verifier));
    expect(newVerifier(tools()).verifier).not.toBe(verifier);
  });
});

describe('signIn', () => {
  it('signs in: checks the server, opens the browser, and trades the code with its verifier', async () => {
    const using = tools();
    const result = await signIn(' wiki.example.com ', using);
    expect(result).toEqual({ ok: true, session: { server: SERVER, cookie: COOKIE } });

    const [opened] = using.seen.opened;
    const page = new URL(opened ?? '');
    expect(`${page.origin}${page.pathname}`).toBe(`${SERVER}/desktop-sign-in`);
    expect([...page.searchParams.keys()]).toEqual(['challenge']);

    const [asked, redeemed] = using.seen.requests;
    expect(asked?.url).toBe(`${SERVER}/api/installation`);
    expect(redeemed?.url).toBe(`${SERVER}/api/desktop/sessions`);
    expect(redeemed?.method).toBe('POST');
    // The server refuses a redeem that names an origin: only an app redeems.
    expect(redeemed?.headers.get('origin')).toBeNull();
    const body = (await redeemed?.json()) as { code: string; verifier: string; device: string };
    // A phone's session, which Settings lists as one (#1264).
    expect(body.device).toBe('phone');
    expect(body.code).toBe(CODE);
    // The verifier the server is sent is the one whose hash the browser carried.
    expect(challengeOf(body.verifier)).toBe(page.searchParams.get('challenge'));
    // And the browser never carried the verifier itself.
    expect(opened).not.toContain(body.verifier);
  });

  it('asks for an address when given none it signs in to', async () => {
    const using = tools();
    expect(await signIn('http://wiki.example.com', using)).toEqual({
      ok: false,
      problem: { why: 'address' },
    });
    expect(using.seen.requests).toEqual([]);
  });

  const stops: [string, Parameters<typeof tools>[0], object][] = [
    [
      'a server that doesn’t answer',
      { installation: 'down' },
      { why: 'unreachable', server: SERVER },
    ],
    [
      'a page that isn’t a WikiStow server',
      { installation: new Response('<html>', { status: 200 }) },
      { why: 'notWikistow', server: SERVER },
    ],
    [
      'an answer of 404',
      { installation: new Response('{}', { status: 404 }) },
      { why: 'notWikistow', server: SERVER },
    ],
    [
      'a server too old to name itself',
      { installation: { origin: undefined } },
      { why: 'outdated' },
    ],
    [
      'a server that names another address',
      { installation: { origin: 'https://other.example.com' } },
      { why: 'otherAddress', address: 'https://other.example.com' },
    ],
  ];
  it.each(stops)('stops before the browser at %s', async (_name, setup, problem) => {
    const using = tools(setup);
    expect(await signIn(SERVER, using)).toEqual({ ok: false, problem });
    expect(using.seen.opened).toEqual([]);
  });

  it('says so when the browser won’t open', async () => {
    expect(await signIn(SERVER, tools({ browserOpens: false }))).toEqual({
      ok: false,
      problem: { why: 'browser' },
    });
  });

  const notOurs = [
    null,
    'wikistow://signed-in',
    'wikistow://signed-in?code=short',
    `wikistow://signed-in?code=${CODE}&also=this`,
    `wikistow://checks?code=${CODE}`,
    `wikistow-beta://signed-in?code=${CODE}`,
    `https://wiki.example.com/?code=${CODE}`,
  ];
  it.each(notOurs)('redeems nothing when the browser comes back with %s', async (link) => {
    const using = tools({ link });
    expect(await signIn(SERVER, using)).toEqual({ ok: false, problem: { why: 'cancelled' } });
    expect(using.seen.requests).toHaveLength(1);
  });

  describe('after a sign-in that got no code', () => {
    const OTHER = 'https://other.example.com';
    const challengeIn = (opened: string | undefined) =>
      new URL(opened ?? '').searchParams.get('challenge');
    const verifierIn = async (request: Request | undefined) => {
      if (!request) throw new Error('no request');
      return ((await request.clone().json()) as { verifier: string }).verifier;
    };

    it('carries its verifier on, so its page can still sign the app in', async () => {
      // Start from a sign-in that used its verifier up.
      await signIn(SERVER, tools());
      const gaveUp = tools({ link: null });
      expect(await signIn(SERVER, gaveUp)).toMatchObject({ ok: false });
      const next = tools();
      expect(await signIn(SERVER, next)).toMatchObject({ ok: true });
      const first = challengeIn(gaveUp.seen.opened[0]);
      expect(challengeIn(next.seen.opened[0])).toBe(first);
      expect(challengeOf(await verifierIn(next.seen.requests.at(-1)))).toBe(first);
    });

    it('makes a new verifier once a code has gone with the last one', async () => {
      const one = tools();
      const two = tools({ redeemed: new Response(null, { status: 410 }) });
      const three = tools();
      await signIn(SERVER, one);
      await signIn(SERVER, two);
      await signIn(SERVER, three);
      const challenges = [one, two, three].map((used) => challengeIn(used.seen.opened[0]));
      expect(new Set(challenges).size).toBe(3);
    });

    it('makes a new verifier for another server', async () => {
      await signIn(SERVER, tools());
      const gaveUp = tools({ link: null });
      await signIn(SERVER, gaveUp);
      const other = tools({ installation: { origin: OTHER } });
      expect(await signIn(OTHER, other)).toMatchObject({ ok: true });
      expect(challengeIn(other.seen.opened[0])).not.toBe(challengeIn(gaveUp.seen.opened[0]));
      // And the first server's is gone with it.
      const back = tools();
      await signIn(SERVER, back);
      expect(challengeIn(back.seen.opened[0])).not.toBe(challengeIn(gaveUp.seen.opened[0]));
    });
  });

  describe('given up from the app', () => {
    it('stops before the browser when given up while the address is checked', async () => {
      const giving = new AbortController();
      const using = tools();
      const send = using.send;
      using.send = async (input, init) => {
        giving.abort();
        // As `fetch` does for a request whose signal has aborted.
        if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        return send(input, init);
      };
      expect(await signIn(SERVER, using, giving.signal)).toEqual({
        ok: false,
        problem: { why: 'cancelled' },
      });
      expect(using.seen.opened).toEqual([]);
    });

    it('stops waiting for a browser that stays open, and redeems nothing', async () => {
      const giving = new AbortController();
      const using = tools();
      // Android's tab can't be closed by the app: it never comes back.
      using.browse = () => {
        setTimeout(() => giving.abort(), 0);
        return new Promise(() => {});
      };
      expect(await signIn(SERVER, using, giving.signal)).toEqual({
        ok: false,
        problem: { why: 'cancelled' },
      });
      expect(using.seen.requests).toHaveLength(1);
    });

    it('ends the session the server made, when given up just as the server answers', async () => {
      const giving = new AbortController();
      const using = tools();
      const send = using.send;
      using.send = async (input, init) => {
        const answer = await send(input, init);
        // The answer was already on its way when the person gave up.
        if (new Request(input).url.endsWith('/api/desktop/sessions')) giving.abort();
        return answer;
      };
      expect(await signIn(SERVER, using, giving.signal)).toEqual({
        ok: false,
        problem: { why: 'cancelled' },
      });
      await vi.waitFor(() => {
        const last = using.seen.requests.at(-1);
        expect(last?.url).toBe(`${SERVER}/api/auth/sign-out`);
        expect(last?.headers.get('cookie')).toBe(COOKIE);
      });
    });

    it('lets a code already sent be answered, and ends the session that comes', async () => {
      const giving = new AbortController();
      const using = tools();
      const send = using.send;
      let answerNow = () => {};
      let stopped = false;
      using.send = async (input, init) => {
        if (!new Request(input).url.endsWith('/api/desktop/sessions')) return send(input, init);
        // The server has the code and is slow to answer: the person gives up.
        init?.signal?.addEventListener('abort', () => (stopped = true));
        await new Promise<void>((resolve) => {
          answerNow = resolve;
          giving.abort();
        });
        return send(input, init);
      };
      expect(await signIn(SERVER, using, giving.signal)).toEqual({
        ok: false,
        problem: { why: 'cancelled' },
      });
      // Told at once, with the server yet to answer.
      expect(using.seen.requests).toHaveLength(1);
      expect(stopped).toBe(false);
      answerNow();
      await vi.waitFor(() => {
        const last = using.seen.requests.at(-1);
        expect(last?.url).toBe(`${SERVER}/api/auth/sign-out`);
        expect(last?.headers.get('cookie')).toBe(COOKIE);
      });
    });

    it('opens the browser for the next sign-in only once that session is ended', async () => {
      // The server refuses a sign-in approved before a session of the
      // account ended, so the ending comes before the next approval can.
      const giving = new AbortController();
      const using = tools();
      const send = using.send;
      const order: string[] = [];
      let answerNow = () => {};
      let held = false;
      using.send = async (input, init) => {
        const path = new URL(new Request(input).url).pathname;
        if (path === '/api/desktop/sessions' && !held) {
          held = true;
          await new Promise<void>((resolve) => {
            answerNow = resolve;
            giving.abort();
          });
        }
        const answer = await send(input, init);
        order.push(path);
        return answer;
      };
      const browse = using.browse.bind(using);
      using.browse = (url, back) => {
        order.push('browser');
        return browse(url, back);
      };
      await signIn(SERVER, using, giving.signal);
      const again = signIn(SERVER, using);
      // The second sign-in checks the address, and waits there.
      await vi.waitFor(() =>
        expect(order).toEqual(['/api/installation', 'browser', '/api/installation']),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(order).toHaveLength(3);
      answerNow();
      expect(await again).toEqual({ ok: true, session: { server: SERVER, cookie: COOKIE } });
      expect(order.slice(3)).toEqual([
        '/api/desktop/sessions',
        '/api/auth/sign-out',
        'browser',
        '/api/desktop/sessions',
      ]);
    });

    it('can be given up while it waits for that session to be ended', async () => {
      const first = new AbortController();
      const second = new AbortController();
      const using = tools();
      const send = using.send;
      let answerNow = () => {};
      let held = false;
      using.send = async (input, init) => {
        if (new Request(input).url.endsWith('/api/desktop/sessions') && !held) {
          held = true;
          await new Promise<void>((resolve) => {
            answerNow = resolve;
            first.abort();
          });
        }
        return send(input, init);
      };
      await signIn(SERVER, using, first.signal);
      const again = signIn(SERVER, using, second.signal);
      await vi.waitFor(() => expect(using.seen.requests).toHaveLength(2));
      second.abort();
      expect(await again).toEqual({ ok: false, problem: { why: 'cancelled' } });
      expect(using.seen.opened).toHaveLength(1);
      answerNow();
      await vi.waitFor(() =>
        expect(using.seen.requests.at(-1)?.url).toBe(`${SERVER}/api/auth/sign-out`),
      );
    });

    it('redeems nothing when the browser comes back just as it is given up', async () => {
      const giving = new AbortController();
      const using = tools();
      using.browse = async () => {
        giving.abort();
        return `${RETURN_LINK}?code=${CODE}`;
      };
      expect(await signIn(SERVER, using, giving.signal)).toEqual({
        ok: false,
        problem: { why: 'cancelled' },
      });
      expect(using.seen.requests).toHaveLength(1);
    });
  });

  describe('against a server that takes the connection and says nothing', () => {
    /** Never answers, and ends as `fetch` does when its signal aborts. */
    const silent: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });

    it('stops checking the address after the wait', async () => {
      const using = tools();
      using.send = silent;
      expect(await signIn(SERVER, using, undefined, 20)).toEqual({
        ok: false,
        problem: { why: 'unreachable', server: SERVER },
      });
      expect(using.seen.opened).toEqual([]);
    });

    it('stops trading the code after the wait', async () => {
      const using = tools();
      const send = using.send;
      using.send = (input, init) =>
        new Request(input).url.endsWith('/api/installation')
          ? send(input, init)
          : silent(input, init);
      expect(await signIn(SERVER, using, undefined, 20)).toEqual({
        ok: false,
        problem: { why: 'unreachable', server: SERVER },
      });
    });
  });

  it('calls an answer that stops partway unreachable, not the wrong kind of server', async () => {
    /** 200, and then the connection stalls before the body has come. */
    const cutOff = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new TypeError('the connection stalled'));
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    const unreachable = { ok: false, problem: { why: 'unreachable', server: SERVER } };
    expect(await signIn(SERVER, tools({ installation: cutOff() }))).toEqual(unreachable);
    expect(await signIn(SERVER, tools({ redeemed: cutOff() }))).toEqual(unreachable);
  });

  it('says a code the server no longer knows has expired', async () => {
    const using = tools({ redeemed: new Response('{}', { status: 410 }) });
    expect(await signIn(SERVER, using)).toEqual({ ok: false, problem: { why: 'expired' } });
  });

  it('says so when the code can’t be traded', async () => {
    expect(await signIn(SERVER, tools({ redeemed: 'down' }))).toEqual({
      ok: false,
      problem: { why: 'unreachable', server: SERVER },
    });
    for (const redeemed of [new Response('{}', { status: 500 }), { cookie: '' }, {}]) {
      expect(await signIn(SERVER, tools({ redeemed }))).toEqual({
        ok: false,
        problem: { why: 'failed' },
      });
    }
  });
});

describe('a link addressed as the return of a sign-in', () => {
  it.each([
    `${RETURN_LINK}?code=${CODE}`,
    `${RETURN_LINK}?code=short`,
    RETURN_LINK,
    `${RETURN_LINK}/?code=${CODE}&more=1`,
  ])('is %s', (link) => {
    expect(isReturnLink(link)).toBe(true);
  });

  it.each(['wikistow://checks', `wikistow://signed-in-elsewhere?code=${CODE}`, 'https://x', ''])(
    'is not %s',
    (link) => {
      expect(isReturnLink(link)).toBe(false);
    },
  );
});

describe('endUnused', () => {
  it('ends the session on its server, and nothing when there is none', async () => {
    const using = tools();
    endUnused(Promise.resolve(null), using.send);
    endUnused(Promise.resolve({ server: SERVER, cookie: COOKIE }), using.send);
    await vi.waitFor(() => expect(using.seen.requests).toHaveLength(1));
    const [request] = using.seen.requests;
    expect(request?.url).toBe(`${SERVER}/api/auth/sign-out`);
    expect(request?.headers.get('cookie')).toBe(COOKIE);
    expect(request?.headers.get('origin')).toBe(SERVER);
  });

  it('holds nothing up when the session never comes', async () => {
    const using = tools();
    endUnused(Promise.reject(new Error('lost')), using.send);
    expect(await signIn(SERVER, using)).toMatchObject({ ok: true });
  });
});

describe('accountPage', () => {
  it('opens the server’s own page once the address is a WikiStow server’s', async () => {
    const using = tools();
    expect(await accountPage('wiki.example.com', 'register', using.send)).toEqual({
      ok: true,
      url: `${SERVER}/register`,
    });
    expect(await accountPage(SERVER, 'forgot', using.send)).toEqual({
      ok: true,
      url: `${SERVER}/forgot-password`,
    });
    // It asked the server who it is, as signing in does, and nothing else.
    expect(using.seen.requests.map((request) => new URL(request.url).pathname)).toEqual([
      '/api/installation',
      '/api/installation',
    ]);
  });

  it('says what is wrong with the address, as signing in says it', async () => {
    expect(await accountPage('', 'register', tools().send)).toEqual({
      ok: false,
      problem: { why: 'address' },
    });
    expect(await accountPage(SERVER, 'forgot', tools({ installation: 'down' }).send)).toEqual({
      ok: false,
      problem: { why: 'unreachable', server: SERVER },
    });
    expect(
      await accountPage(
        SERVER,
        'register',
        tools({ installation: { origin: 'https://other.example.com' } }).send,
      ),
    ).toEqual({
      ok: false,
      problem: { why: 'otherAddress', address: 'https://other.example.com' },
    });
  });
});
