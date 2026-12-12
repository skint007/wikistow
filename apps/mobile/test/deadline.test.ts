import { describe, expect, it } from 'vite-plus/test';
import { answerWithin } from '../src/deadline.ts';

const WAIT = 100;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A server that sends its headers after `headersAfter`, then each of
 * `parts` after its delay, and honours the request's signal as `fetch`
 * does, unless `deaf`, which ignores it.
 */
function server({
  headersAfter = 0,
  parts = [] as { after: number; text: string }[],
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
    if (status === 204) return new Response(null, { status });
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        for (const part of parts) {
          await sleep(part.after);
          if (!deaf && signal?.aborted) return controller.error(signal.reason);
          controller.enqueue(new TextEncoder().encode(part.text));
        }
        controller.close();
      },
    });
    return new Response(body, { status, headers: { 'content-type': 'application/json' } });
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
    expect(Date.now() - started).toBeGreaterThan(2 * WAIT);
    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-type')).toBe('application/json');
    expect(await answer.json()).toEqual({ a: 'long answer' });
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
    const asked = answerWithin(send, WAIT)('https://wiki.example.com/api/x');
    await expect(asked).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(sent[0]?.signal?.aborted).toBe(true);
  });

  it('gives up even where the phone’s fetch ignores the signal', async () => {
    const { send } = server({ deaf: true, parts: [{ after: 3 * WAIT, text: '{}' }] });
    await expect(answerWithin(send, WAIT)('https://wiki.example.com/api/x')).rejects.toMatchObject({
      name: 'TimeoutError',
    });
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
    const asked = answerWithin(send, WAIT)('https://wiki.example.com/api/x', {
      signal: mine.signal,
    });
    setTimeout(() => mine.abort(new Error('not wanted')), 20);
    await expect(asked).rejects.toThrow('not wanted');
  });

  it('passes on an answer with no body as it is', async () => {
    const { send } = server({ status: 204 });
    const answer = await answerWithin(send, WAIT)('https://wiki.example.com/api/x');
    expect(answer.status).toBe(204);
  });
});
