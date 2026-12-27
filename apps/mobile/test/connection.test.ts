import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { Connection, PROBE_MS } from '../src/connection.ts';
import { answerWithin } from '../src/deadline.ts';

afterEach(() => {
  vi.useRealTimers();
});

const answering =
  (answer: () => Response | Promise<Response>): typeof fetch =>
  async () =>
    answer();

describe('the connection', () => {
  it('goes offline at a request with no answer, and online once an answer comes', async () => {
    const connection = new Connection();
    const heard: boolean[] = [];
    connection.subscribe(() => heard.push(connection.get().online));
    const failing = connection.watch(answering(() => Promise.reject(new TypeError('offline'))));
    await expect(failing('https://w.example/api')).rejects.toThrow();
    expect(connection.get()).toEqual({ online: false, heardAt: null });
    // Headers alone, which can come and then nothing, aren't an answer.
    await connection.watch(answering(() => Response.json({})))('https://w.example/api');
    expect(connection.get().online).toBe(false);
    connection.heard();
    expect(connection.get()).toEqual({ online: true });
    expect(heard).toEqual([false, true]);
    connection.stop();
  });

  it('says when the server last answered', async () => {
    const connection = new Connection();
    connection.heard();
    await connection
      .watch(answering(() => Promise.reject(new TypeError('offline'))))('https://w')
      .catch(() => {});
    const state = connection.get();
    expect(!state.online && state.heardAt).toBeInstanceOf(Date);
    connection.stop();
  });

  it('takes a 5xx as no answer, a proxy’s page or a JSON error alike, and a 4xx as none lost', async () => {
    const connection = new Connection();
    await connection.watch(
      answering(() => Response.json({ error: { code: 'no' } }, { status: 404 })),
    )('https://w');
    expect(connection.get().online).toBe(true);
    await connection.watch(answering(() => Response.json({ message: 'down' }, { status: 502 })))(
      'https://w',
    );
    expect(connection.get().online).toBe(false);
    connection.stop();
  });

  it('isn’t told anything by a request the app gave up itself', async () => {
    const connection = new Connection();
    const stop = new AbortController();
    stop.abort(new DOMException('Locked', 'AbortError'));
    const send = connection.watch(async (_input, init) => {
      throw init?.signal?.reason;
    });
    await expect(send('https://w', { signal: stop.signal })).rejects.toThrow();
    expect(connection.get().online).toBe(true);
    // Given up for want of an answer, though, it is offline.
    const late = new AbortController();
    late.abort(new DOMException('Too slow', 'TimeoutError'));
    await expect(send('https://w', { signal: late.signal })).rejects.toThrow();
    expect(connection.get().online).toBe(false);
    connection.stop();
  });

  it('asks the server every 30 seconds while offline, and stops once it answers', async () => {
    vi.useFakeTimers();
    const connection = new Connection({ online: false });
    let asked = 0;
    let answers = false;
    // As the app's probe: it says it heard the server itself, as the answer comes.
    connection.setProbe(async () => {
      asked += 1;
      if (answers) connection.heard();
      return answers;
    });
    await vi.advanceTimersByTimeAsync(PROBE_MS);
    expect(asked).toBe(1);
    answers = true;
    await vi.advanceTimersByTimeAsync(PROBE_MS);
    expect(asked).toBe(2);
    expect(connection.get().online).toBe(true);
    await vi.advanceTimersByTimeAsync(PROBE_MS * 3);
    expect(asked).toBe(2);
    connection.stop();
  });

  it('asks at once when told to, one question at a time', async () => {
    const connection = new Connection({ online: false });
    let asked = 0;
    let answer = (_answered: boolean) => {};
    connection.setProbe(() => {
      asked += 1;
      return new Promise<boolean>((resolve) => (answer = resolve)).then((answered) => {
        if (answered) connection.heard();
        return answered;
      });
    });
    const first = connection.check();
    const second = connection.check();
    answer(true);
    await Promise.all([first, second]);
    expect(asked).toBe(1);
    expect(connection.get().online).toBe(true);
    connection.stop();
  });

  it('asks nothing once stopped', async () => {
    vi.useFakeTimers();
    const connection = new Connection({ online: false });
    let asked = 0;
    connection.setProbe(async () => {
      asked += 1;
      return false;
    });
    connection.stop();
    await vi.advanceTimersByTimeAsync(PROBE_MS * 2);
    await connection.check();
    expect(asked).toBe(0);
  });

  it('isn’t taken offline again by a request from before it came back', () => {
    const connection = new Connection();
    const before = connection.now();
    connection.lost();
    connection.heard();
    // A body that stalled since before the app came back online times out now.
    connection.lost(before);
    expect(connection.get().online).toBe(true);
    connection.lost(connection.now());
    expect(connection.get().online).toBe(false);
    connection.stop();
  });

  it('isn’t brought online again by a probe whose answer came before the connection went', async () => {
    const connection = new Connection({ online: false });
    let finish = () => {};
    connection.setProbe(async () => {
      connection.heard();
      // The account's answer is being kept meanwhile; a read fails then.
      await new Promise<void>((resolve) => (finish = resolve));
      return true;
    });
    const checking = connection.check();
    connection.lost(connection.now());
    finish();
    await checking;
    expect(connection.get().online).toBe(false);
    connection.stop();
  });

  it('isn’t brought back online by a request from before it went offline', () => {
    const connection = new Connection();
    const shared = connection.now();
    // Spaces fails with a 5xx, then Shared, sent with it, answers.
    connection.lost(connection.now());
    connection.heard(shared);
    expect(connection.get().online).toBe(false);
    // The account check, asking afresh, does.
    connection.heard();
    expect(connection.get().online).toBe(true);
    connection.stop();
  });
});

describe('requests that keep failing while the server answers others (#1688)', () => {
  const SPACE = '0197a1b2-0000-7000-8000-000000000001';
  const OTHER = '0197a1b2-0000-7000-8000-000000000002';
  const statements = (id: string) => `/api/spaces/${id}/owner-statements`;

  /**
   * An app as the tabs are (`useFollowing`): it loads what's shown as it
   * starts, and again each time the connection goes or comes back, asking
   * the server nothing while offline. A load asks for `alone`, each by
   * itself, and for lists in turn, which go on once begun. Every answer
   * takes 20 ms, with the status `status` gives for its path.
   */
  function app(alone: string[], status: (path: string) => number) {
    vi.useFakeTimers();
    const connection = new Connection();
    const asked: string[] = [];
    const turns: boolean[] = [];
    let loads = 0;
    const server: typeof fetch = async (input) => {
      const { pathname, search } = new URL(input as string);
      const path = pathname + search;
      asked.push(path);
      await new Promise((resolve) => setTimeout(resolve, 20));
      return Response.json({}, { status: status(path) });
    };
    const send = answerWithin(connection.watch(server), 30_000, undefined, connection);
    const ask = async (path: string) => {
      const answer = await send(`https://w.example${path}`);
      await answer.text();
      return answer.ok;
    };
    const load = () => {
      loads += 1;
      if (!connection.get().online) return;
      for (const path of alone) void ask(path);
      void (async () => {
        for (const path of ['/api/spaces', '/api/shared', '/api/moves']) {
          if (!(await ask(path))) return;
        }
      })();
    };
    connection.setProbe(async () => {
      const answered = await ask('/api/me');
      if (answered) connection.heard();
      return answered;
    });
    connection.subscribe(() => {
      turns.push(connection.get().online);
      load();
    });
    load();
    return { connection, asked, turns, ask, load, loads: () => loads };
  }

  it('starts everything over once at most, not at each answer', async () => {
    const { connection, turns, loads } = app([statements(SPACE)], (path) =>
      path === statements(SPACE) ? 502 : 200,
    );
    await vi.advanceTimersByTimeAsync(6_000);
    expect(loads()).toBeLessThanOrEqual(3);
    expect(turns).toEqual([false, true]);
    connection.stop();
  });

  it('nor with several failing at once, of one kind or more', async () => {
    const failing = [statements(SPACE), statements(OTHER), '/api/comments/new'];
    const { connection, turns } = app(failing, (path) => (failing.includes(path) ? 500 : 200));
    await vi.advanceTimersByTimeAsync(6_000);
    expect(turns).toEqual([false, true]);
    connection.stop();
  });

  it('nor as one after another of a kind fails for the first time', async () => {
    const page = (n: number) => `/api/pages/0197a1b2-0000-7000-8000-${String(n).padStart(12, '0')}`;
    const { connection, turns, ask } = app([page(0)], (path) =>
      path.startsWith('/api/pages/') ? 500 : 200,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    void (async () => {
      for (let n = 1; n <= 100; n += 1) {
        await ask(page(n));
        await ask('/api/spaces');
      }
    })();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(turns).toEqual([false, true]);
    connection.stop();
  });

  it('asks again now and then for what fails, until it is answered', async () => {
    let mended = false;
    const { connection, asked, turns, load } = app([statements(SPACE)], (path) =>
      path === statements(SPACE) && !mended ? 502 : 200,
    );
    connection.onAskAgain(load);
    await vi.advanceTimersByTimeAsync(1_000);
    const count = () => asked.filter((path) => path === statements(SPACE)).length;
    const before = count();
    await vi.advanceTimersByTimeAsync(PROBE_MS * 4);
    expect(count()).toBe(before + 4);
    expect(turns).toEqual([false, true]);
    mended = true;
    await vi.advanceTimersByTimeAsync(PROBE_MS * 4);
    // Asked once more, answered, and then no more.
    expect(count()).toBe(before + 5);
    connection.stop();
  });

  it('shows the app offline at the first failure of anything else, as when the server goes', async () => {
    let down = false;
    const { connection, turns, ask } = app([statements(SPACE)], (path) =>
      down || path === statements(SPACE) ? 502 : 200,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(turns).toEqual([false, true]);
    down = true;
    void ask('/api/spaces');
    await vi.advanceTimersByTimeAsync(20);
    expect(connection.get().online).toBe(false);
    // Found by the first check after it is back, and everything loaded again.
    await vi.advanceTimersByTimeAsync(PROBE_MS * 3);
    expect(connection.get().online).toBe(false);
    down = false;
    await vi.advanceTimersByTimeAsync(PROBE_MS + 6_000);
    // Once more for what still fails: what failed before the outage says nothing after it.
    expect(turns).toEqual([false, true, false, true, false, true]);
    connection.stop();
  });

  it('shows it offline though only what was failing is asked for, once nothing has answered for a while', async () => {
    const { connection, ask } = app([statements(SPACE)], (path) =>
      path === statements(SPACE) ? 502 : 200,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(connection.get().online).toBe(true);
    await vi.advanceTimersByTimeAsync(PROBE_MS * 2);
    void ask(statements(SPACE));
    await vi.advanceTimersByTimeAsync(20);
    expect(connection.get().online).toBe(false);
    connection.stop();
  });

  it('takes the first failure after an outage as one, what failed in it being answered since', async () => {
    let down = true;
    const { connection, ask, turns } = app(['/api/comments/new'], () => (down ? 502 : 200));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(turns).toEqual([false]);
    down = false;
    await vi.advanceTimersByTimeAsync(PROBE_MS + 100);
    expect(turns).toEqual([false, true]);
    down = true;
    void ask('/api/comments/new');
    await vi.advanceTimersByTimeAsync(20);
    expect(turns).toEqual([false, true, false]);
    connection.stop();
  });

  it('nor as one lookup fails and another of the same path is answered', async () => {
    const [one, other] = ['/api/directory?ids=a', '/api/directory?ids=b'];
    const { connection, turns } = app([one!, other!], (path) => (path === other ? 502 : 200));
    await vi.advanceTimersByTimeAsync(6_000);
    expect(turns).toEqual([false, true]);
    connection.stop();
  });

  /** A connection whose requests are answered when told, all for one path. */
  function late() {
    const connection = new Connection();
    const answers: ((status: number) => Promise<void>)[] = [];
    const send = connection.watch(
      () =>
        new Promise((resolve) => {
          answers.push(async (status) => {
            resolve(Response.json({}, { status }));
            await new Promise((done) => setTimeout(done, 0));
            if (status < 500) connection.heard();
          });
        }),
    );
    return { connection, answers, ask: () => void send('https://w.example/api/spaces') };
  }

  it('isn’t told a request fails by an answer older than one that worked', async () => {
    const { connection, answers, ask } = late();
    ask();
    connection.lost();
    connection.heard();
    ask();
    await answers[1]!(200);
    await answers[0]!(502);
    ask();
    await answers[2]!(502);
    expect(connection.get().online).toBe(false);
    connection.stop();
  });

  it('nor that it works by one older than a failure', async () => {
    const { connection, answers, ask } = late();
    ask();
    ask();
    await answers[1]!(502);
    await answers[0]!(200);
    ask();
    await answers[2]!(502);
    expect(connection.get().online).toBe(true);
    connection.stop();
  });

  it('asks again for one that failed just before the last time it asked', async () => {
    const { connection, ask } = app([statements(SPACE)], (path) =>
      path === statements(SPACE) ? 502 : 200,
    );
    const again: number[] = [];
    connection.onAskAgain(() => again.push(Date.now()));
    await vi.advanceTimersByTimeAsync(PROBE_MS);
    const failed = Date.now();
    void ask(statements(SPACE));
    await vi.advanceTimersByTimeAsync(PROBE_MS * 3);
    expect(again.filter((at) => at >= failed + PROBE_MS)).toHaveLength(1);
    expect(again).toHaveLength(2);
    connection.stop();
  });
});
