import { describe, expect, it } from 'vite-plus/test';
import {
  authCall,
  codeOf,
  cookieSet,
  needsReauth,
  passkeysOf,
  passwordProblem,
  SecurityError,
  SessionSwaps,
  setupOf,
  totpCode,
  twoFactorOn,
} from '../src/account-security.ts';
import { keptSession, storeTurns, type SecretText, type Session } from '../src/session.ts';

const SERVER = 'https://wiki.example.com';
const NAME = 'better-auth.session_token';

/** A server that answers each request with `answer`, noting what it was sent. */
function server(answer: (request: Request) => Response | Promise<Response>) {
  const seen: Request[] = [];
  const send: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    seen.push(request);
    return answer(request);
  };
  return { send, seen };
}

describe('cookieSet', () => {
  it('finds the session cookie among the answer’s cookies', () => {
    expect(
      cookieSet(
        [
          'better-auth.dont_remember=; Max-Age=0; Path=/',
          `${NAME}=new.sig%3D; Path=/; HttpOnly; SameSite=Lax; Expires=Tue, 22 Dec 2026 06:00:00 GMT`,
        ],
        NAME,
      ),
    ).toBe('new.sig%3D');
  });

  // iOS gives every Set-Cookie joined by commas, as an expiry date has them.
  it('finds it in cookies joined into one header', () => {
    const joined = `better-auth.session_data=x; Expires=Tue, 22 Dec 2026 06:00:00 GMT; Path=/, ${NAME}=fresh.sig; Path=/; Expires=Tue, 22 Dec 2026 06:00:00 GMT`;
    expect(cookieSet([joined], NAME)).toBe('fresh.sig');
  });

  it('takes no cookie of a longer name, and none being cleared', () => {
    expect(cookieSet([`__Secure-${NAME}=other; Path=/`], NAME)).toBeNull();
    expect(cookieSet([`${NAME}=; Max-Age=0; Path=/`], NAME)).toBeNull();
    expect(cookieSet([], NAME)).toBeNull();
  });
});

describe('SessionSwaps', () => {
  const answerWith = (cookies: string[]) => {
    const headers = new Headers({ 'content-type': 'application/json' });
    for (const cookie of cookies) headers.append('set-cookie', cookie);
    return new Response('{"status":true}', { headers });
  };

  it('takes a new session cookie in place, for every request after it', async () => {
    const session: Session = { server: SERVER, cookie: `${NAME}=old.sig` };
    const kept: [Session, Session][] = [];
    const swaps = new SessionSwaps(session, async (next, before) => {
      kept.push([next, before]);
    });
    const { send, seen } = server(() => answerWith([`${NAME}=new.sig; Path=/; HttpOnly`]));
    expect(swaps.unsure()).toBe(false);
    const { kept: keptIt } = await swaps.replacing(
      (signedIn) => authCall(SERVER, signedIn, '/change-password', { body: {} }),
      send,
    );
    expect(keptIt).toBe(true);
    // Sent with the old, and the session itself now holds the new.
    expect(seen[0]?.headers.get('cookie')).toBe(`${NAME}=old.sig`);
    expect(seen[0]?.headers.get('origin')).toBe(SERVER);
    expect(session.cookie).toBe(`${NAME}=new.sig`);
    expect(kept).toEqual([
      [
        { server: SERVER, cookie: `${NAME}=new.sig` },
        { server: SERVER, cookie: `${NAME}=old.sig` },
      ],
    ]);
    // A refusal heard from now on may be the old cookie's.
    expect(swaps.unsure()).toBe(true);
    expect(swaps.busy()).toBe(false);
  });

  it('says when the phone couldn’t keep the new one, which it still uses', async () => {
    const session: Session = { server: SERVER, cookie: `${NAME}=old.sig` };
    const swaps = new SessionSwaps(session, async () => {
      throw new Error('store full');
    });
    const { send } = server(() => answerWith([`${NAME}=new.sig; Path=/`]));
    const { kept } = await swaps.replacing((signedIn) => signedIn(`${SERVER}/api/x`), send);
    expect(kept).toBe(false);
    expect(session.cookie).toBe(`${NAME}=new.sig`);
  });

  it('leaves the session be when the answer gives none', async () => {
    const session: Session = { server: SERVER, cookie: `${NAME}=old.sig` };
    let keeps = 0;
    const swaps = new SessionSwaps(session, async () => {
      keeps += 1;
    });
    const { send } = server(() => answerWith(['other=1; Path=/']));
    await swaps.replacing((signedIn) => signedIn(`${SERVER}/api/x`), send);
    expect(session.cookie).toBe(`${NAME}=old.sig`);
    expect(keeps).toBe(0);
    expect(swaps.unsure()).toBe(false);
  });

  it('is busy while a change is under way, and settles once it ends', async () => {
    const session: Session = { server: SERVER, cookie: `${NAME}=old.sig` };
    const swaps = new SessionSwaps(session, async () => {});
    let answer: (response: Response) => void = () => {};
    const { send } = server(() => new Promise<Response>((resolve) => (answer = resolve)));
    const running = swaps.replacing((signedIn) => signedIn(`${SERVER}/api/x`), send);
    expect(swaps.busy()).toBe(true);
    expect(swaps.unsure()).toBe(true);
    let settled = false;
    const waiting = swaps.settled().then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(settled).toBe(false);
    answer(answerWith([`${NAME}=new.sig`]));
    await running;
    await waiting;
    expect(settled).toBe(true);
    expect(swaps.busy()).toBe(false);
  });

  it('sends one change at a time, each with the cookie the one before left', async () => {
    const session: Session = { server: SERVER, cookie: `${NAME}=first` };
    const swaps = new SessionSwaps(session, async () => {});
    const seen: string[] = [];
    let answerFirst: () => void = () => {};
    const { send } = server(
      (request) =>
        new Promise<Response>((resolve) => {
          const cookie = request.headers.get('cookie') ?? '';
          seen.push(cookie);
          const next = cookie === `${NAME}=first` ? 'second' : 'third';
          const answer = () => resolve(answerWith([`${NAME}=${next}; Path=/`]));
          if (next === 'second') answerFirst = answer;
          else answer();
        }),
    );
    const first = swaps.replacing(
      (signedIn) => signedIn(`${SERVER}/api/auth/change-password`),
      send,
    );
    const second = swaps.replacing(
      (signedIn) => signedIn(`${SERVER}/api/auth/two-factor/verify-totp`),
      send,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The second waits for the first: nothing of it went yet.
    expect(seen).toEqual([`${NAME}=first`]);
    answerFirst();
    await first;
    await second;
    expect(seen).toEqual([`${NAME}=first`, `${NAME}=second`]);
    expect(session.cookie).toBe(`${NAME}=third`);
  });

  // The answer to a password change comes once the phone began signing out.
  it('takes no new session once signing out began, and has it ended', async () => {
    const session: Session = { server: SERVER, cookie: `${NAME}=old.sig` };
    const store: SecretText & { text: string | null } = {
      text: JSON.stringify(session),
      read: async () => store.text,
      write: async (text) => void (store.text = text),
      clear: async () => void (store.text = null),
    };
    const ended: Session[] = [];
    const turns = storeTurns(store, (gone) => ended.push(gone));
    const swaps = new SessionSwaps(session, (next, before) => turns.keep(session, next, before));
    let answer: () => void = () => {};
    const { send } = server(
      () =>
        new Promise<Response>((resolve) => {
          answer = () => resolve(answerWith([`${NAME}=new.sig; Path=/`]));
        }),
    );
    const changing = swaps.replacing((signedIn) => signedIn(`${SERVER}/api/auth/x`), send);
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Signing out: its clearing goes in turn, with the session as it is.
    let release: () => void = () => {};
    const clearing = turns.leave(session, async () => {
      await new Promise<void>((resolve) => (release = resolve));
      await store.clear();
    });
    answer();
    await changing;
    release();
    await clearing;
    expect(session.cookie).toBe(`${NAME}=old.sig`);
    expect(await keptSession(store)).toBeNull();
    expect(ended).toEqual([{ server: SERVER, cookie: `${NAME}=new.sig` }]);
  });

  it('settles even when the change fails', async () => {
    const session: Session = { server: SERVER, cookie: `${NAME}=old.sig` };
    const swaps = new SessionSwaps(session, async () => {});
    const { send } = server(() => Promise.reject(new TypeError('Network request failed')));
    await expect(
      swaps.replacing((signedIn) => authCall(SERVER, signedIn, '/x'), send),
    ).rejects.toMatchObject({ code: 'network' });
    expect(swaps.busy()).toBe(false);
    await swaps.settled();
  });
});

describe('authCall', () => {
  it('posts JSON to Better Auth’s route and answers its body', async () => {
    const { send, seen } = server(() => Response.json({ status: true }));
    expect(await authCall(SERVER, send, '/change-password', { body: { a: 1 } })).toEqual({
      status: true,
    });
    expect(seen[0]?.url).toBe(`${SERVER}/api/auth/change-password`);
    expect(seen[0]?.method).toBe('POST');
    expect(await seen[0]?.json()).toEqual({ a: 1 });
  });

  it('reads Better Auth’s refusals and WikiStow’s own', async () => {
    const theirs = server(() =>
      Response.json({ code: 'INVALID_PASSWORD', message: 'Invalid password' }, { status: 400 }),
    );
    await expect(authCall(SERVER, theirs.send, '/change-password')).rejects.toMatchObject({
      code: 'INVALID_PASSWORD',
      status: 400,
    });
    const ours = server(() =>
      Response.json(
        { error: { code: 'reauth-required', message: 'Sign in again' } },
        { status: 403 },
      ),
    );
    const refused = await authCall(SERVER, ours.send, '/two-factor/enable').catch((e) => e);
    expect(refused).toBeInstanceOf(SecurityError);
    expect(needsReauth(refused)).toBe(true);
    expect(codeOf(refused)).toBe('reauth-required');
  });

  it('takes a proxy’s page, a failing server or no answer as no answer', async () => {
    for (const answer of [
      () => new Response('<html>Bad gateway</html>', { status: 502 }),
      () => Response.json({ nope: true }, { status: 500 }),
      () => Promise.reject(new TypeError('Network request failed')),
    ]) {
      const { send } = server(answer);
      await expect(authCall(SERVER, send, '/x')).rejects.toMatchObject({ code: 'network' });
    }
    const busy = server(() => new Response('slow down', { status: 429 }));
    await expect(authCall(SERVER, busy.send, '/x')).rejects.toMatchObject({
      code: 'rate-limited',
    });
    const garbled = server(() => new Response('not json', { status: 200 }));
    await expect(authCall(SERVER, garbled.send, '/x')).rejects.toMatchObject({
      code: 'unreadable-response',
    });
  });
});

describe('twoFactorOn', () => {
  it('reads the session’s account, and takes no session as signed out', async () => {
    const on = server(() => Response.json({ user: { twoFactorEnabled: true }, session: {} }));
    expect(await twoFactorOn(SERVER, on.send)).toBe(true);
    expect(on.seen[0]?.method).toBe('GET');
    expect(on.seen[0]?.url).toBe(`${SERVER}/api/auth/get-session`);
    const off = server(() => Response.json({ user: { twoFactorEnabled: false }, session: {} }));
    expect(await twoFactorOn(SERVER, off.send)).toBe(false);
    const none = server(() => Response.json(null));
    await expect(twoFactorOn(SERVER, none.send)).rejects.toMatchObject({
      code: 'unauthenticated',
    });
  });
});

describe('what the server answers', () => {
  it('reads a two-factor setup with its key', () => {
    expect(
      setupOf({
        totpURI:
          'otpauth://totp/WikiStow:pat%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=WikiStow',
        backupCodes: ['aaaa-bbbb', 7, 'cccc-dddd'],
      }),
    ).toEqual({
      uri: 'otpauth://totp/WikiStow:pat%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=WikiStow',
      secret: 'JBSWY3DPEHPK3PXP',
      backupCodes: ['aaaa-bbbb', 'cccc-dddd'],
    });
    expect(() => setupOf({ backupCodes: [] })).toThrow(SecurityError);
  });

  it('reads passkeys, naming the unnamed as such', () => {
    expect(
      passkeysOf([
        { id: 'a', name: 'Work laptop', createdAt: '2026-12-01T00:00:00.000Z' },
        { id: 'b', name: '', createdAt: '2026-12-02T00:00:00.000Z' },
        { name: 'no id' },
      ]),
    ).toEqual([
      { id: 'a', name: 'Work laptop', createdAt: '2026-12-01T00:00:00.000Z' },
      { id: 'b', name: null, createdAt: '2026-12-02T00:00:00.000Z' },
    ]);
  });
});

describe('the forms’ checks', () => {
  it('check a new password as the web does', () => {
    expect(passwordProblem('', 'x'.repeat(12), 'x'.repeat(12))).toBe('currentEmpty');
    expect(passwordProblem('old', 'x'.repeat(11), 'x'.repeat(11))).toBe('short');
    expect(passwordProblem('old', 'x'.repeat(257), 'x'.repeat(257))).toBe('long');
    expect(passwordProblem('old', 'x'.repeat(12), 'y'.repeat(12))).toBe('mismatch');
    expect(passwordProblem('old', 'x'.repeat(12), 'x'.repeat(12))).toBeNull();
  });

  it('take a six-digit code, spaces around it dropped', () => {
    expect(totpCode(' 123456 ')).toBe('123456');
    expect(totpCode('12345')).toBeNull();
    expect(totpCode('12 3456')).toBeNull();
  });
});
