import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { Connection, PROBE_MS } from '../src/connection.ts';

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
