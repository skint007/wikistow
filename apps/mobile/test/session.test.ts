import { describe, expect, it } from 'vite-plus/test';
import {
  clearSigningOut,
  endSession,
  finishLeftOver,
  forgetSession,
  keepSession,
  keptSession,
  noteSigningOut,
  signingOut,
  startingSession,
  type SecretText,
  sessionFetch,
  whoAmI,
} from '../src/session.ts';

const SESSION = { server: 'https://wiki.example.com', cookie: 'wikistow.session_token=abc.def' };

/** A secret store holding `text`. */
function secret(text: string | null = null): SecretText & { text: string | null } {
  const held = {
    text,
    read: async () => held.text,
    write: async (next: string) => void (held.text = next),
    clear: async () => void (held.text = null),
  };
  return held;
}

describe('the kept session', () => {
  it('comes back as it was kept', async () => {
    const store = secret();
    expect(await keptSession(store)).toBeNull();
    await keepSession(store, SESSION);
    expect(await keptSession(store)).toEqual(SESSION);
  });

  it('keeps nothing when the store takes the session and then fails', async () => {
    const store = secret();
    const write = store.write.bind(store);
    // As a phone with no room left: the value is held, but not for good.
    store.write = async (text) => {
      await write(text);
      throw new Error('not written');
    };
    await expect(keepSession(store, SESSION)).rejects.toThrow('not written');
    store.write = write;
    expect(await keptSession(store)).toBeNull();
  });

  it('is nothing when what was kept isn’t a session', async () => {
    const kept = [
      'not json',
      '"text"',
      '{}',
      JSON.stringify({ server: SESSION.server }),
      JSON.stringify({ server: SESSION.server, cookie: '' }),
      // Addresses the app would not sign in to, which must not be sent the cookie.
      JSON.stringify({ server: 'http://wiki.example.com', cookie: 'a=b' }),
      JSON.stringify({ server: 'https://wiki.example.com/path', cookie: 'a=b' }),
      JSON.stringify({ server: 'wiki.example.com', cookie: 'a=b' }),
    ];
    for (const text of kept) expect(await keptSession(secret(text))).toBeNull();
  });
});

describe('forgetting the session', () => {
  it('removes the one kept', async () => {
    const store = secret();
    await keepSession(store, SESSION);
    await forgetSession(store, SESSION);
    expect(await keptSession(store)).toBeNull();
  });

  it('leaves a later sign-in’s session alone', async () => {
    const store = secret();
    const later = { ...SESSION, cookie: 'wikistow.session_token=later.one' };
    await keepSession(store, later);
    await forgetSession(store, SESSION);
    expect(await keptSession(store)).toEqual(later);
  });

  it('writes over a session the store won’t remove', async () => {
    const store = secret();
    await keepSession(store, SESSION);
    store.clear = async () => {
      throw new Error('the store refused');
    };
    await forgetSession(store, SESSION);
    expect(await keptSession(store)).toBeNull();
  });
});

describe('sessionFetch', () => {
  it('sends the session and the server’s own origin, and none of the phone’s cookies', async () => {
    const sent: { request: Request; init: RequestInit | undefined }[] = [];
    const send: typeof fetch = async (input, init) => {
      sent.push({ request: new Request(input, init), init });
      return new Response('{}');
    };
    await sessionFetch(SESSION, send)(`${SESSION.server}/api/me`, {
      headers: { accept: 'application/json', origin: 'https://elsewhere.example', cookie: 'x=y' },
    });
    const [{ request, init } = { request: undefined, init: undefined }] = sent;
    expect(request?.headers.get('cookie')).toBe(SESSION.cookie);
    expect(request?.headers.get('origin')).toBe(SESSION.server);
    expect(request?.headers.get('accept')).toBe('application/json');
    expect(init?.credentials).toBe('omit');
    expect(init?.redirect).toBe('error');
  });
});

describe('whoAmI', () => {
  const me = {
    account: {
      id: '0190a8e2-7b1c-7c3e-9d2a-5f6b7c8d9e0f',
      email: 'ada@example.com',
      name: 'Ada',
      role: 'user',
      theme: 'system',
      language: 'system',
      languageChosenAt: null,
      avatar: null,
    },
    session: { createdAt: '2026-12-10T08:00:00.000Z' },
    identity: null,
  };
  const answering =
    (answer: () => Response): typeof fetch =>
    async () =>
      answer();

  it('names the account the session is', async () => {
    expect(
      await whoAmI(
        SESSION,
        answering(() => Response.json(me)),
      ),
    ).toMatchObject({
      state: 'signed-in',
      account: {
        id: '0190a8e2-7b1c-7c3e-9d2a-5f6b7c8d9e0f',
        name: 'Ada',
        email: 'ada@example.com',
      },
      // The whole answer, which the phone keeps for opening offline.
      me: { account: { id: '0190a8e2-7b1c-7c3e-9d2a-5f6b7c8d9e0f' } },
    });
  });

  it('says the server answered when WikiStow refused with an error of its own', async () => {
    const own = () =>
      Response.json({ error: { code: 'rate-limited', message: 'Slow down' } }, { status: 429 });
    expect(await whoAmI(SESSION, answering(own))).toEqual({ state: 'unreachable', answered: true });
    const proxy = () => new Response('<html>Bad gateway</html>', { status: 502 });
    expect(await whoAmI(SESSION, answering(proxy))).toEqual({ state: 'unreachable' });
    // WikiStow failing is as good as no answer.
    const failing = () =>
      Response.json({ error: { code: 'internal', message: 'Oops' } }, { status: 500 });
    expect(await whoAmI(SESSION, answering(failing))).toEqual({ state: 'unreachable' });
  });

  it('is signed out when the server no longer knows the session', async () => {
    const refused = () =>
      Response.json({ error: { code: 'unauthenticated', message: 'Sign in' } }, { status: 401 });
    expect(await whoAmI(SESSION, answering(refused))).toEqual({ state: 'signed-out' });
  });

  it('keeps the session when something in front of the server answers 401', async () => {
    const proxy = () =>
      new Response('<html>Authorization required</html>', {
        status: 401,
        headers: { 'www-authenticate': 'Basic realm="maintenance"' },
      });
    expect(await whoAmI(SESSION, answering(proxy))).toEqual({ state: 'unreachable' });
  });

  it('stops waiting for a server that opens a connection and says nothing', async () => {
    const silent: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    expect(await whoAmI(SESSION, silent, 20)).toEqual({ state: 'unreachable' });
  });

  it('is still signed in when the server can’t be reached or answers oddly', async () => {
    const down: typeof fetch = async () => {
      throw new TypeError('Network request failed');
    };
    expect(await whoAmI(SESSION, down)).toEqual({ state: 'unreachable' });
    for (const answer of [
      () => new Response('<html>Bad gateway</html>', { status: 502 }),
      () => new Response('<html>Sign in to the hotel Wi-Fi</html>', { status: 200 }),
    ]) {
      expect(await whoAmI(SESSION, answering(answer))).toEqual({ state: 'unreachable' });
    }
  });
});

describe('the note that a sign-out was begun', () => {
  // A stand-in hash, one way enough for the test: the app's is libsodium's SHA-256.
  const sha256 = (bytes: Uint8Array) => {
    const out = new Uint8Array(32);
    bytes.forEach((byte, at) => {
      out[at % 32] = ((out[at % 32] ?? 0) * 31 + byte + at) & 255;
    });
    return out;
  };
  const plainNote = () => {
    const note = {
      text: null as string | null,
      fail: false,
      read: () => note.text,
      write: (text: string) => {
        if (note.fail) throw new Error('disk full');
        note.text = text;
      },
      clear: () => {
        note.text = null;
      },
    };
    return note;
  };
  const SIGNED = { server: 'https://wiki.example.com', cookie: 'wikistow.session_token=abc.def' };

  it('names the session it is about, and holds no secret', () => {
    const note = plainNote();
    noteSigningOut(note, SIGNED, sha256);
    expect(signingOut(note, SIGNED, sha256)).toBe(true);
    expect(note.text).not.toContain('abc.def');
    expect(signingOut(note, { ...SIGNED, cookie: 'wikistow.session_token=new' }, sha256)).toBe(
      false,
    );
    expect(signingOut(note, { ...SIGNED, server: 'https://other.example.com' }, sha256)).toBe(
      false,
    );
  });

  it('is gone once cleared, and a note that can’t be written stops nothing', () => {
    const note = plainNote();
    noteSigningOut(note, SIGNED, sha256);
    clearSigningOut(note);
    expect(signingOut(note, SIGNED, sha256)).toBe(false);
    note.fail = true;
    expect(() => noteSigningOut(note, SIGNED, sha256)).not.toThrow();
    expect(signingOut(note, SIGNED, sha256)).toBe(false);
  });
});

describe('signing out and starting with the note', () => {
  const sha256 = (bytes: Uint8Array) => {
    const out = new Uint8Array(32);
    bytes.forEach((byte, at) => {
      out[at % 32] = ((out[at % 32] ?? 0) * 31 + byte + at) & 255;
    });
    return out;
  };
  const plainNote = () => {
    const note = {
      text: null as string | null,
      failRead: false,
      read: () => {
        if (note.failRead) throw new Error('unreadable');
        return note.text;
      },
      write: (text: string) => {
        note.text = text;
      },
      clear: () => {
        note.text = null;
      },
    };
    return note;
  };
  /** A secure store that, when `stuck`, neither clears nor writes, as a full or broken one. */
  const store = (text: string | null) => {
    const held = {
      text,
      stuck: false,
      failRead: false,
      read: async () => {
        if (held.failRead) throw new Error('no answer');
        return held.text;
      },
      write: async (next: string) => {
        if (held.stuck) throw new Error('stuck');
        held.text = next;
      },
      clear: async () => {
        if (held.stuck) throw new Error('stuck');
        held.text = null;
      },
    };
    return held;
  };
  const kept = (session: typeof SESSION) => JSON.stringify(session);
  const leaving = () => {
    const did = { keys: 0, kept: 0, keptByServer: 0, failKept: false, told: [] as string[] };
    return {
      did,
      forgetKey: async () => {
        did.keys += 1;
      },
      forgetKept: async (byServer: boolean) => {
        if (byServer) did.keptByServer += 1;
        else did.kept += 1;
        return !did.failKept;
      },
      tellServer: (session: typeof SESSION) => void did.told.push(session.cookie),
    };
  };

  it('forgets the key, what’s kept and the session, and then the note', async () => {
    const secret = store(kept(SESSION));
    const note = plainNote();
    const away = leaving();
    await endSession(secret, note, SESSION, sha256, away);
    expect(secret.text).toBeNull();
    expect(note.text).toBeNull();
    expect(away.did).toMatchObject({ keys: 1, kept: 1 });
  });

  it('keeps the note when the store won’t clear the session, and the next start finishes it', async () => {
    const secret = store(kept(SESSION));
    const note = plainNote();
    secret.stuck = true;
    await endSession(secret, note, SESSION, sha256, leaving());
    expect(secret.text).toBe(kept(SESSION));
    expect(signingOut(note, SESSION, sha256)).toBe(true);

    // Still stuck at the next start: nobody is signed in, and the note stays.
    const first = leaving();
    expect(await startingSession(secret, note, sha256, first)).toBeNull();
    expect(first.did.told).toEqual([SESSION.cookie]);
    expect(first.did).toMatchObject({ keys: 1, kept: 1 });
    expect(signingOut(note, SESSION, sha256)).toBe(true);

    // The store works again: the sign-out is finished, and the note goes.
    secret.stuck = false;
    expect(await startingSession(secret, note, sha256, leaving())).toBeNull();
    expect(secret.text).toBeNull();
    expect(note.text).toBeNull();
  });

  it('opens a later session, and drops a note about another one', async () => {
    const later = { ...SESSION, cookie: 'wikistow.session_token=later' };
    const secret = store(kept(later));
    const note = plainNote();
    noteSigningOut(note, SESSION, sha256);
    const away = leaving();
    expect(await startingSession(secret, note, sha256, away)).toEqual(later);
    expect(note.text).toBeNull();
    expect(away.did.told).toEqual([]);
  });

  it('keeps the note when the store doesn’t answer at the start', async () => {
    const secret = store(kept(SESSION));
    const note = plainNote();
    noteSigningOut(note, SESSION, sha256);
    secret.failRead = true;
    expect(await startingSession(secret, note, sha256, leaving())).toBeNull();
    expect(signingOut(note, SESSION, sha256)).toBe(true);
  });

  it('opens nobody on a note that can’t be read, and finishes the sign-out it may be about', async () => {
    const secret = store(kept(SESSION));
    const note = plainNote();
    noteSigningOut(note, SESSION, sha256);
    note.failRead = true;
    const away = leaving();
    expect(await startingSession(secret, note, sha256, away)).toBeNull();
    expect(away.did.told).toEqual([SESSION.cookie]);
    expect(secret.text).toBeNull();
    // The session gone, so is the note: the next sign-in is kept.
    note.failRead = false;
    expect(note.text).toBeNull();
  });

  it('trusts a read-back only after a clear or overwrite the store made', async () => {
    // As Android's store: what it reads comes from memory, which a failed
    // commit to disk has already changed.
    const durable = { text: kept(SESSION) as string | null };
    let memory: string | null = durable.text;
    const secret = {
      read: async () => memory,
      write: async (next: string) => {
        memory = next;
        throw new Error('not committed');
      },
      clear: async () => {
        memory = null;
        throw new Error('not committed');
      },
    };
    const note = plainNote();
    await endSession(secret, note, SESSION, sha256, leaving());
    expect(memory).toBe('');
    expect(durable.text).toBe(kept(SESSION));
    expect(signingOut(note, SESSION, sha256)).toBe(true);
  });

  it('finishes a sign-out the server began as one, keeping the pages kept', async () => {
    const secret = store(kept(SESSION));
    const note = plainNote();
    secret.stuck = true;
    const away = leaving();
    await endSession(secret, note, SESSION, sha256, away, true);
    expect(away.did).toMatchObject({ keys: 1, kept: 0, keptByServer: 1 });
    expect(signingOut(note, SESSION, sha256)).toBe(true);
    // The app closed before the store cleared: the next start does as the server's would.
    secret.stuck = false;
    const next = leaving();
    expect(await startingSession(secret, note, sha256, next)).toBeNull();
    expect(next.did).toMatchObject({ kept: 0, keptByServer: 1 });
    expect(note.text).toBeNull();
  });

  it('keeps the note until what’s kept is deleted, and finishes it with the session gone', async () => {
    const secret = store(kept(SESSION));
    const note = plainNote();
    const away = leaving();
    away.did.failKept = true;
    await endSession(secret, note, SESSION, sha256, away);
    expect(secret.text).toBeNull();
    expect(signingOut(note, SESSION, sha256)).toBe(true);
    // No session at the next start, and the delete is finished as the note says.
    const next = leaving();
    expect(await startingSession(secret, note, sha256, next)).toBeNull();
    expect(next.did).toMatchObject({ kept: 1, keptByServer: 0 });
    expect(note.text).toBeNull();
  });

  it('finishes a delete an earlier sign-out left undone before a new session opens', async () => {
    const secret = store(kept(SESSION));
    const note = plainNote();
    const away = leaving();
    away.did.failKept = true;
    await endSession(secret, note, SESSION, sha256, away);
    // Signed in again before any restart: the new session is kept, the note isn't about it.
    const later = { ...SESSION, cookie: 'wikistow.session_token=later' };
    secret.text = kept(later);
    const next = leaving();
    expect(await startingSession(secret, note, sha256, next)).toEqual(later);
    expect(next.did).toMatchObject({ kept: 1 });
    expect(note.text).toBeNull();
  });

  it('says a new session mustn’t be kept while an earlier sign-out’s delete still fails', async () => {
    const note = plainNote();
    const away = leaving();
    away.did.failKept = true;
    noteSigningOut(note, SESSION, sha256);
    expect(await finishLeftOver(note, away)).toBe(false);
    expect(note.text).not.toBeNull();
    away.did.failKept = false;
    expect(await finishLeftOver(note, away)).toBe(true);
    expect(note.text).toBeNull();
    expect(await finishLeftOver(plainNote(), away)).toBe(true);
  });

  it('takes a note it can’t read as a sign-out not finished, deleting all that’s kept', async () => {
    const note = plainNote();
    noteSigningOut(note, SESSION, sha256, true);
    note.failRead = true;
    const away = leaving();
    expect(await finishLeftOver(note, away)).toBe(true);
    expect(away.did).toMatchObject({ kept: 1, keptByServer: 0 });
  });

  it('takes a note an app closed while writing as a sign-out of the session kept', async () => {
    const secret = store(kept(SESSION));
    const note = plainNote();
    note.text = '';
    const away = leaving();
    expect(await startingSession(secret, note, sha256, away)).toBeNull();
    expect(away.did).toMatchObject({ keys: 1, kept: 1 });
    expect(secret.text).toBeNull();
  });
});
