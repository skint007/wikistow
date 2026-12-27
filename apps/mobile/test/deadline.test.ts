import { describe, expect, it } from 'vite-plus/test';
import { answerWithin, SLOWEST_SEND, type Link } from '../src/deadline.ts';

/** A link that counts the requests given up for want of an answer. */
const losing = (lost: () => void): Link => ({
  now: () => 0,
  lost: () => lost(),
  heard: () => true,
});
/** A link that counts the parts of answers heard. */
const hearing = (heard: () => void): Link => ({
  now: () => 0,
  lost: () => {},
  heard: () => {
    heard();
    return true;
  },
});

const WAIT = 100;
// The fake server's answers are real ones, whatever a test puts in `Response`'s place.
const RealResponse = globalThis.Response;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A server that sends its headers after `headersAfter`, then each of
 * `parts` after its delay, and honours the request's signal as `fetch`
 * does, unless `deaf`, which ignores it.
 */
function server({
  headersAfter = 0,
  parts = [] as { after: number; text?: string; bytes?: number[] }[],
  status = 200,
  deaf = false,
}) {
  const sent: { signal: AbortSignal | undefined }[] = [];
  const send: typeof fetch = async (_input, init) => {
    const signal = init?.signal ?? undefined;
    sent.push({ signal });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, headersAfter);
      if (!deaf)
        signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(signal.reason);
        });
    });
    if (status === 204) return new RealResponse(null, { status });
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        for (const part of parts) {
          await sleep(part.after);
          if (!deaf && signal?.aborted) return controller.error(signal.reason);
          controller.enqueue(
            part.bytes ? new Uint8Array(part.bytes) : new TextEncoder().encode(part.text),
          );
        }
        controller.close();
      },
    });
    return new RealResponse(body, { status, headers: { 'content-type': 'application/json' } });
  };
  return { send, sent };
}

describe('answerWithin', () => {
  it('takes a body that keeps coming for longer than the wait, part by part', async () => {
    const { send } = server({
      headersAfter: 60,
      parts: [
        { after: 60, text: '{"a":' },
        { after: 60, text: '"long ' },
        { after: 60, text: 'answer"' },
        { after: 60, text: '}' },
      ],
    });
    const started = Date.now();
    const answer = await answerWithin(send, WAIT)('https://wiki.example.com/api/x');
    expect(answer.status).toBe(200);
    expect(answer.ok).toBe(true);
    expect(answer.headers.get('content-type')).toBe('application/json');
    expect(await answer.json()).toEqual({ a: 'long answer' });
    expect(Date.now() - started).toBeGreaterThan(2 * WAIT);
  });

  it('gives up on headers that don’t come in time', async () => {
    const { send, sent } = server({ headersAfter: 3 * WAIT, parts: [{ after: 0, text: '{}' }] });
    const asked = answerWithin(send, WAIT)('https://wiki.example.com/api/x');
    await expect(asked).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(sent[0]?.signal?.aborted).toBe(true);
  });

  it('gives up on a body that stops coming, and aborts its request', async () => {
    const { send, sent } = server({
      parts: [
        { after: 10, text: '{"a":' },
        { after: 3 * WAIT, text: '1}' },
      ],
    });
    const answer = await answerWithin(send, WAIT)('https://wiki.example.com/api/x');
    await expect(answer.json()).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(sent[0]?.signal?.aborted).toBe(true);
  });

  it('says each request it gives up for want of an answer, once, and none it was told to stop', async () => {
    let silent = 0;
    const stalled = server({
      parts: [
        { after: 10, text: '{"a":' },
        { after: 3 * WAIT, text: '1}' },
      ],
    });
    const answer = await answerWithin(
      stalled.send,
      WAIT,
      undefined,
      losing(() => (silent += 1)),
    )('https://w/x');
    await expect(answer.json()).rejects.toMatchObject({ name: 'TimeoutError' });
    const late = server({ headersAfter: 3 * WAIT });
    await expect(
      answerWithin(
        late.send,
        WAIT,
        undefined,
        losing(() => (silent += 1)),
      )('https://w/x'),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(silent).toBe(2);
    const stop = new AbortController();
    const asked = answerWithin(
      late.send,
      WAIT,
      stop.signal,
      losing(() => (silent += 1)),
    )('https://w/x');
    stop.abort(new DOMException('Locked', 'AbortError'));
    await expect(asked).rejects.toMatchObject({ name: 'AbortError' });
    await sleep(2 * WAIT);
    expect(silent).toBe(2);
  });

  it('says a body whose connection drops at once was lost too', async () => {
    let silent = 0;
    const send: typeof fetch = async () =>
      new RealResponse(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"a":'));
            setTimeout(() => controller.error(new TypeError('Network connection lost')), 5);
          },
        }),
      );
    const answer = await answerWithin(
      send,
      WAIT,
      undefined,
      losing(() => (silent += 1)),
    )('https://w/x');
    await expect(answer.json()).rejects.toThrow('Network connection lost');
    expect(silent).toBe(1);
  });

  it('says the server is there with each part of a body, not with headers alone', async () => {
    let heard = 0;
    const count = () => (heard += 1);
    const stalled = server({
      parts: [
        { after: 10, text: '{"a":' },
        { after: 3 * WAIT, text: '1}' },
      ],
    });
    const answer = await answerWithin(stalled.send, WAIT, undefined, hearing(count))('https://w/x');
    expect(heard).toBe(0);
    await expect(answer.json()).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(heard).toBe(1);
    await answerWithin(server({ status: 204 }).send, WAIT, undefined, hearing(count))('https://w');
    expect(heard).toBe(2);
  });

  it('hears nothing of the server in a proxy’s page for it', async () => {
    let heard = 0;
    const proxy = server({ status: 502, parts: [{ after: 5, text: '<html>Bad gateway</html>' }] });
    const send: typeof fetch = async (input, init) => {
      const answer = await proxy.send(input, init);
      return new RealResponse(answer.body, {
        status: 502,
        headers: { 'content-type': 'text/html' },
      });
    };
    const answer = await answerWithin(
      send,
      WAIT,
      undefined,
      hearing(() => (heard += 1)),
    )('https://w');
    await answer.text();
    expect(heard).toBe(0);
  });

  it('says nothing more of a proxy’s page once its headers told the server was down', async () => {
    let silent = 0;
    const proxy = server({ status: 502, parts: [{ after: 3 * WAIT, text: '<html>' }] });
    const send: typeof fetch = async (input, init) => {
      const answer = await proxy.send(input, init);
      return new RealResponse(answer.body, {
        status: 502,
        headers: { 'content-type': 'text/html' },
      });
    };
    const answer = await answerWithin(
      send,
      WAIT,
      undefined,
      losing(() => (silent += 1)),
    )('https://w');
    await expect(answer.text()).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(silent).toBe(0);
  });

  it('hears nothing of the server in the body of a 5xx, its JSON too', async () => {
    let heard = 0;
    const gateway = server({ status: 502, parts: [{ after: 5, text: '{"message":"down"}' }] });
    const answer = await answerWithin(
      gateway.send,
      WAIT,
      undefined,
      hearing(() => (heard += 1)),
    )('https://w');
    await answer.text();
    expect(heard).toBe(0);
  });

  it('nor in one that stalls, as its headers told already (#1688)', async () => {
    let silent = 0;
    const gateway = server({ status: 502, parts: [{ after: 3 * WAIT, text: '{}' }] });
    const answer = await answerWithin(
      gateway.send,
      WAIT,
      undefined,
      losing(() => (silent += 1)),
    )('https://w');
    await expect(answer.text()).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(silent).toBe(0);
  });

  it('gives up even where the phone’s fetch ignores the signal', async () => {
    const late = server({ deaf: true, headersAfter: 3 * WAIT });
    await expect(
      answerWithin(late.send, WAIT)('https://wiki.example.com/api/x'),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
    const stalled = server({ deaf: true, parts: [{ after: 3 * WAIT, text: '{}' }] });
    const answer = await answerWithin(stalled.send, WAIT)('https://wiki.example.com/api/x');
    await expect(answer.text()).rejects.toMatchObject({ name: 'TimeoutError' });
  });

  it('waits for the headers as long besides as the body takes to send at the slowest', async () => {
    const { send } = server({ headersAfter: 3 * WAIT, parts: [{ after: 0, text: '{}' }] });
    // A second's sending, at the slowest, for headers late by three waits.
    const body = new Uint8Array(SLOWEST_SEND);
    const asked = answerWithin(send, WAIT)('https://wiki.example.com/api/x', {
      method: 'PUT',
      body,
    });
    expect(await (await asked).text()).toBe('{}');
  });

  it('gives a fresh wait to each request', async () => {
    const { send } = server({
      headersAfter: 0.7 * WAIT,
      parts: [{ after: 0.7 * WAIT, text: '1' }],
    });
    const asking = answerWithin(send, WAIT);
    // Each takes longer than one wait in all, but never waits that long for one thing.
    for (let i = 0; i < 2; i += 1) {
      expect(await (await asking('https://wiki.example.com/api/x')).text()).toBe('1');
    }
  });

  it('stops when the caller gives the request up, with the caller’s reason', async () => {
    const { send } = server({
      parts: [
        { after: 10, text: '{' },
        { after: 50, text: '}' },
      ],
    });
    const mine = new AbortController();
    const answer = await answerWithin(send, WAIT)('https://wiki.example.com/api/x', {
      signal: mine.signal,
    });
    setTimeout(() => mine.abort(new Error('not wanted')), 20);
    await expect(answer.text()).rejects.toThrow('not wanted');
  });

  it('passes on an answer with no body as it is', async () => {
    const { send } = server({ status: 204 });
    const answer = await answerWithin(send, WAIT)('https://wiki.example.com/api/x');
    expect(answer.status).toBe(204);
  });

  it('reads UTF-8 whole, a character split between two parts too', async () => {
    const bytes = [...new TextEncoder().encode('{"name":"Café 日本"}')];
    // 'é' is two bytes and '日' three: the first part ends inside each.
    const cut = bytes.indexOf(0xc3) + 1;
    const { send } = server({
      parts: [
        { after: 5, bytes: bytes.slice(0, cut) },
        { after: 5, bytes: bytes.slice(cut, cut + 4) },
        { after: 5, bytes: bytes.slice(cut + 4) },
      ],
    });
    // React Native's own `Response` reads a body of bytes as Latin-1: the
    // answer must never be one made anew with it.
    const real = globalThis.Response;
    class Latin1 extends real {
      override async text() {
        return String.fromCharCode(...new Uint8Array(await this.arrayBuffer()));
      }
      override async json() {
        return JSON.parse(await this.text()) as unknown;
      }
    }
    globalThis.Response = Latin1;
    try {
      const answer = await answerWithin(send, WAIT)('https://wiki.example.com/api/x');
      expect(await answer.json()).toEqual({ name: 'Café 日本' });
    } finally {
      globalThis.Response = real;
    }
  });

  it('keeps the body a stream, each part read with its own wait', async () => {
    const { send } = server({
      parts: [
        { after: 0.7 * WAIT, text: 'one' },
        { after: 0.7 * WAIT, text: 'two' },
        { after: 0.7 * WAIT, text: 'three' },
      ],
    });
    const answer = await answerWithin(send, WAIT)('https://wiki.example.com/api/x');
    const reader = answer.body!.getReader();
    const read: string[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      read.push(new TextDecoder().decode(value));
    }
    expect(read.join('')).toBe('onetwothree');
    expect(answer.bodyUsed).toBe(true);
    await expect(answer.text()).rejects.toThrow(TypeError);
  });

  it('gives a body read as a stream up when a part doesn’t come', async () => {
    const { send } = server({
      parts: [
        { after: 5, text: 'one' },
        { after: 3 * WAIT, text: 'x' },
      ],
    });
    const answer = await answerWithin(send, WAIT)('https://wiki.example.com/api/x');
    const reader = answer.body!.getReader();
    expect((await reader.read()).done).toBe(false);
    await expect(reader.read()).rejects.toMatchObject({ name: 'TimeoutError' });
  });

  it('sends nothing for a request given up already, and keeps the caller’s reason as it is', async () => {
    const { send, sent } = server({ status: 204, deaf: true });
    const mine = new AbortController();
    mine.abort(null);
    await expect(
      answerWithin(send, WAIT)('https://wiki.example.com/api/x', { signal: mine.signal }),
    ).rejects.toBeNull();
    expect(sent).toHaveLength(0);
  });

  it('stops listening to the caller’s signal once the answer is read', async () => {
    const mine = new AbortController();
    let listening = 0;
    const add = mine.signal.addEventListener.bind(mine.signal);
    const remove = mine.signal.removeEventListener.bind(mine.signal);
    mine.signal.addEventListener = ((...args: Parameters<typeof add>) => {
      listening += 1;
      add(...args);
    }) as typeof add;
    mine.signal.removeEventListener = ((...args: Parameters<typeof remove>) => {
      listening -= 1;
      remove(...args);
    }) as typeof remove;
    const { send } = server({ parts: [{ after: 5, text: '{}' }] });
    const asking = answerWithin(send, WAIT);
    for (let i = 0; i < 3; i += 1) {
      await (await asking('https://wiki.example.com/api/x', { signal: mine.signal })).json();
    }
    await asking('https://wiki.example.com/api/x', { signal: mine.signal }).then((a) => a.text());
    expect(listening).toBe(0);
  });

  it('reads nothing more once the session ends, though the phone holds the answer already', async () => {
    const { send } = server({ deaf: true, parts: [{ after: 0, text: '{"held":true}' }] });
    const ended = new AbortController();
    const answer = await answerWithin(send, WAIT, ended.signal)('https://wiki.example.com/api/x');
    await sleep(10);
    ended.abort(new Error('locked'));
    await expect(answer.text()).rejects.toThrow('locked');
    await expect(
      answerWithin(send, WAIT, ended.signal)('https://wiki.example.com/api/x'),
    ).rejects.toThrow('locked');
  });

  it('closes the connection when a reader stops early', async () => {
    const { send, sent } = server({
      parts: [
        { after: 5, text: 'one' },
        { after: 5, text: 'two' },
      ],
    });
    const answer = await answerWithin(send, WAIT)('https://wiki.example.com/api/x');
    const reader = answer.body!.getReader();
    await reader.read();
    await reader.cancel();
    expect(sent[0]?.signal?.aborted).toBe(true);
  });

  it('leaves no read rejecting unheard when the phone errors the body on Lock', async () => {
    const unheard: unknown[] = [];
    const listen = (reason: unknown) => unheard.push(reason);
    process.on('unhandledRejection', listen);
    try {
      // As Expo's fetch: the body holds a part already, and errors once the request aborts.
      const send: typeof fetch = async (_input, init) => {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"held":'));
            init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason));
          },
        });
        return new RealResponse(body);
      };
      const ended = new AbortController();
      const answer = await answerWithin(send, WAIT, ended.signal)('https://wiki.example.com/api/x');
      ended.abort(new Error('locked'));
      await expect(answer.text()).rejects.toThrow('locked');
      await sleep(20);
      expect(unheard).toEqual([]);
    } finally {
      process.off('unhandledRejection', listen);
    }
  });

  it('keeps a body read to its end as it is when the reader is cancelled after', async () => {
    const { send, sent } = server({ parts: [{ after: 5, text: 'all' }] });
    const answer = await answerWithin(send, WAIT)('https://wiki.example.com/api/x');
    const reader = answer.body!.getReader();
    expect((await reader.read()).done).toBe(false);
    expect((await reader.read()).done).toBe(true);
    // As the client's JSON-lines reader does, in its `finally`.
    await reader.cancel();
    expect((await reader.read()).done).toBe(true);
    expect(sent[0]?.signal?.aborted).toBe(false);
  });

  it('gives up a request whose sending ends the session as it starts', async () => {
    const ended = new AbortController();
    const send: typeof fetch = () => {
      ended.abort(new Error('locked'));
      return new Promise<Response>(() => {});
    };
    await expect(
      answerWithin(send, 10 * WAIT, ended.signal)('https://wiki.example.com/api/x'),
    ).rejects.toThrow('locked');
  });
});
