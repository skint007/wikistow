import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { Connection, LONGEST_AGAIN_MS, PROBE_MS } from '../src/connection.ts';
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

// Android runs no timer in the background, so a lock on leaving ends them itself (#1910).
describe('giving up the server as the app is left', () => {
  const held = () => {
    const connection = new Connection();
    const sent: AbortSignal[] = [];
    const never: typeof fetch = (_url, init) => {
      sent.push(init!.signal!);
      return new Promise(() => {});
    };
    const send = answerWithin(connection.watch(never), 30_000, undefined, connection);
    const ended: string[] = [];
    const ask = (name: string) =>
      void send(`https://w/${name}`).catch((error: Error) => ended.push(`${name} ${error.name}`));
    return { connection, sent, ended, ask };
  };
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

  it('ends each request that waits as its deadline would, and is offline', async () => {
    const { connection, sent, ended, ask } = held();
    ask('save');
    ask('read');
    connection.giveUp({ overdue: false });
    await turn();
    expect(ended).toEqual(['save TimeoutError', 'read TimeoutError']);
    expect(sent.every((signal) => signal.aborted)).toBe(true);
    expect(connection.get().online).toBe(false);
  });

  it('is offline though nothing waits now, so what is saved next asks no server', () => {
    const { connection } = held();
    connection.giveUp({ overdue: false });
    expect(connection.get().online).toBe(false);
  });

  it('ends with `overdue` only what is past its deadline, and stays online for none', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 0 });
    try {
      const { connection, ended, ask } = held();
      ask('early');
      vi.setSystemTime(10_000);
      ask('late');
      vi.setSystemTime(29_999);
      connection.giveUp({ overdue: true });
      await turn();
      expect(ended).toEqual([]);
      expect(connection.get().online).toBe(true);
      vi.setSystemTime(30_000);
      connection.giveUp({ overdue: true });
      await turn();
      expect(ended).toEqual(['early TimeoutError']);
      expect(connection.get().online).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves alone an answer read to its end, and one between two parts', async () => {
    const connection = new Connection();
    let more!: (text: string | null) => void;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        more = (text) =>
          text === null ? controller.close() : controller.enqueue(new TextEncoder().encode(text));
      },
    });
    const send = answerWithin(async () => new Response(body), 30_000, undefined, connection);
    const reader = (await send('https://w/feed')).body!.getReader();
    more('a');
    await reader.read();
    // Nothing asked for: it waits for nothing.
    connection.giveUp({ overdue: false });
    more('b');
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('b');
    more(null);
    expect((await reader.read()).done).toBe(true);
    connection.giveUp({ overdue: false });
    expect((await reader.read()).done).toBe(true);
  });
});

describe('requests that fail while the server answers others (#1688)', () => {
  const STATEMENTS = '/api/spaces/garden/owner-statements';

  /**
   * An app as the tabs are (`useFollowing`): it loads what's shown as it
   * starts, each time the connection goes or comes back, and when told to
   * ask again, asking the server nothing while offline. A load asks for
   * `alone`, each by itself, and for lists in turn. Every answer takes
   * 20 ms, with the status `status` gives for its path.
   */
  function app(alone: string[], status: (path: string) => number) {
    vi.useFakeTimers();
    const connection = new Connection();
    const asked: { path: string; at: number }[] = [];
    const turns: boolean[] = [];
    let loads = 0;
    const server: typeof fetch = async (input) => {
      const { pathname, search } = new URL(input as string);
      asked.push({ path: pathname + search, at: Date.now() });
      await new Promise((resolve) => setTimeout(resolve, 20));
      return Response.json({}, { status: status(pathname + search) });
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
    // The account check, which nothing watches.
    const answers = async () => (await server('https://w.example/api/me')).ok;
    connection.setProbe(async () => {
      const answered = await answers();
      if (answered) connection.heard();
      return answered;
    }, answers);
    connection.subscribe(() => {
      turns.push(connection.get().online);
      load();
    });
    connection.onAskAgain(load);
    const started = Date.now();
    load();
    return {
      connection,
      turns,
      ask,
      loads: () => loads,
      /** When each request for `path` was sent, in seconds since the start. */
      times: (path: string) =>
        asked
          .filter((each) => each.path === path)
          .map(({ at }) => Math.floor((at - started) / 1_000)),
    };
  }

  it('loads once, not at each answer, and stays online', async () => {
    const { connection, turns, loads } = app([STATEMENTS], (path) =>
      path === STATEMENTS ? 502 : 200,
    );
    await vi.advanceTimersByTimeAsync(6_000);
    expect(loads()).toBe(1);
    expect(turns).toEqual([]);
    connection.stop();
  });

  it('nor with several failing at once, one of them answered at another time', async () => {
    const [one, other] = ['/api/directory?ids=a', '/api/directory?ids=b'];
    let turn = 0;
    const { connection, turns, loads, times } = app([STATEMENTS, one!, other!, one!], (path) => {
      if (path === one) return (turn += 1) % 2 ? 200 : 500;
      return path === STATEMENTS || path === other ? 502 : 200;
    });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(loads()).toBe(1);
    expect(turns).toEqual([]);
    // One question for all of them.
    expect(times('/api/me')).toEqual([0]);
    connection.stop();
  });

  it('asks again for what fails, waiting longer each time, until it is answered', async () => {
    let mended = false;
    const { connection, times } = app([STATEMENTS], (path) =>
      path === STATEMENTS && !mended ? 502 : 200,
    );
    await vi.advanceTimersByTimeAsync(LONGEST_AGAIN_MS * 4);
    const sent = times(STATEMENTS);
    expect(sent.slice(0, 5)).toEqual([0, 30, 90, 210, 450]);
    // Never longer than the longest.
    const waits = sent.slice(1).map((at, n) => at - sent[n]!);
    expect(Math.max(...waits)).toBeLessThanOrEqual(LONGEST_AGAIN_MS / 1_000 + 1);
    mended = true;
    await vi.advanceTimersByTimeAsync(LONGEST_AGAIN_MS * 4);
    expect(times(STATEMENTS)).toHaveLength(sent.length + 1);
    connection.stop();
  });

  it('shows the app offline at once when the server is down behind a proxy, and finds it again', async () => {
    let down = false;
    const { connection, turns, ask } = app([STATEMENTS], (path) =>
      down || path === STATEMENTS ? 502 : 200,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    down = true;
    // The very request that was failing already.
    void ask(STATEMENTS);
    await vi.advanceTimersByTimeAsync(40);
    expect(turns).toEqual([false]);
    await vi.advanceTimersByTimeAsync(PROBE_MS * 3);
    expect(turns).toEqual([false]);
    down = false;
    await vi.advanceTimersByTimeAsync(PROBE_MS + 6_000);
    expect(turns).toEqual([false, true]);
    connection.stop();
  });

  /** A connection whose request and questions of the server are answered when told. */
  function told() {
    const connection = new Connection();
    const questions: ((answered: boolean) => void)[] = [];
    connection.setProbe(
      async () => false,
      () => new Promise((resolve) => questions.push(resolve)),
    );
    const requests: ((status: number) => void)[] = [];
    const send = connection.watch(
      () =>
        new Promise((resolve) => {
          requests.push((status) => resolve(Response.json({}, { status })));
        }),
    );
    return {
      connection,
      questions,
      requests,
      ask: () => void send('https://w.example/api/spaces'),
      settled: () => new Promise((resolve) => setTimeout(resolve, 0)),
    };
  }

  it('asks nothing for a failure from before the app last came back, and once for later ones', async () => {
    const { connection, questions, requests, ask, settled } = told();
    ask();
    connection.lost();
    connection.heard();
    requests[0]!(502);
    await settled();
    expect(questions).toHaveLength(0);
    ask();
    ask();
    requests[1]!(502);
    requests[2]!(502);
    await settled();
    expect(questions).toHaveLength(1);
    connection.stop();
  });

  it('takes no answer to a question from before it went offline or came back', async () => {
    const { connection, questions, requests, ask, settled } = told();
    ask();
    requests[0]!(502);
    await settled();
    // Another request gets no answer at all.
    connection.lost();
    questions[0]!(true);
    await settled();
    expect(connection.get().online).toBe(false);
    connection.heard();
    ask();
    requests[1]!(502);
    await settled();
    // Asked anew, not joined to the one before.
    expect(questions).toHaveLength(2);
    questions[1]!(false);
    await settled();
    expect(connection.get().online).toBe(false);
    connection.stop();
  });

  it('asks once more where something else was answered meanwhile', async () => {
    const { connection, questions, requests, ask, settled } = told();
    ask();
    requests[0]!(502);
    await settled();
    connection.heard();
    questions[0]!(false);
    await settled();
    expect(connection.get().online).toBe(true);
    questions[1]!(true);
    await settled();
    expect(connection.get().online).toBe(true);
    connection.stop();
  });

  it('finds a server that is back as soon as if it had gone at the 5xx', async () => {
    vi.useFakeTimers();
    const connection = new Connection();
    const asked: number[] = [];
    const started = Date.now();
    connection.setProbe(
      async () => {
        asked.push(Date.now() - started);
        return false;
      },
      // Given up after 15 seconds, as the account check is.
      () => new Promise((resolve) => setTimeout(() => resolve(false), 15_000)),
    );
    await connection.watch(answering(() => Response.json({}, { status: 502 })))('https://w');
    await vi.advanceTimersByTimeAsync(PROBE_MS * 2);
    expect(connection.get().online).toBe(false);
    expect(asked).toEqual([PROBE_MS, PROBE_MS * 2]);
    connection.stop();
  });

  it('asks once more for what fails while it waits to ask again', async () => {
    vi.useFakeTimers();
    const connection = new Connection();
    connection.setProbe(
      async () => true,
      async () => true,
    );
    const failing = connection.watch(answering(() => Response.json({}, { status: 502 })));
    // It sends nothing itself, as an editor whose save is still being answered.
    const again = vi.fn();
    connection.onAskAgain(again);
    await failing('https://w.example/api/spaces');
    await vi.advanceTimersByTimeAsync(PROBE_MS - 1_000);
    await failing('https://w.example/api/spaces');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(again).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(LONGEST_AGAIN_MS);
    expect(again).toHaveBeenCalledTimes(2);
    connection.stop();
  });

  it('asks anew though a question from before it came back is still out', async () => {
    const { connection, questions, requests, ask, settled } = told();
    ask();
    requests[0]!(502);
    await settled();
    connection.lost();
    connection.heard();
    ask();
    requests[1]!(502);
    await settled();
    expect(questions).toHaveLength(2);
    connection.stop();
  });
});
