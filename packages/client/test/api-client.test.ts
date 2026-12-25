import { z } from 'zod';
import { describe, expect, it } from 'vite-plus/test';
import { ApiError, createApiClient, noAnswer } from '../src/index.ts';

const route = {
  method: 'POST',
  path: '/api/things/:id',
  params: z.object({ id: z.string() }),
  query: z.object({ limit: z.number() }),
  body: z.object({ name: z.string() }),
  response: z.object({ ok: z.literal(true) }),
} as const;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('the API client', () => {
  it('sends an Idempotency-Key only on the call given one', async () => {
    const calls: { init: RequestInit }[] = [];
    const api = createApiClient({
      fetch: async (_url, init) => {
        calls.push({ init });
        return json(200, { ok: true });
      },
    });
    const input = { params: { id: 'x' }, query: { limit: 1 }, body: { name: 'x' } };
    await api.call(route, input, { idempotencyKey: 'make-x' });
    await api.call(route, input);
    expect(calls[0]?.init.headers).toEqual({
      'content-type': 'application/json',
      'idempotency-key': 'make-x',
    });
    expect(calls[1]?.init.headers).toEqual({ 'content-type': 'application/json' });
  });

  it('keeps the wait a rate limit asks for, from its Retry-After', async () => {
    const limited = (headers: Record<string, string>) =>
      createApiClient({
        fetch: async () =>
          new Response(
            JSON.stringify({ error: { code: 'rate-limited', message: 'Too many requests' } }),
            { status: 429, headers: { 'content-type': 'application/json', ...headers } },
          ),
      });
    const input = { params: { id: 'x' }, query: { limit: 1 }, body: { name: 'x' } };
    const caught = await limited({ 'retry-after': '7' })
      .call(route, input)
      .catch((e: unknown) => e);
    expect(caught).toBeInstanceOf(ApiError);
    expect(caught).toMatchObject({ status: 429, code: 'rate-limited', retryAfterSeconds: 7 });
    // None asked, or a date, which the server never sends: no wait is known.
    for (const headers of [{}, { 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' }]) {
      const error = await limited(headers)
        .call(route, input)
        .catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'rate-limited', retryAfterSeconds: null });
    }
  });

  it('keeps how long an answer it can’t read asks to wait, whatever its status', async () => {
    const input = { params: { id: 'x' }, query: { limit: 1 }, body: { name: 'x' } };
    for (const status of [200, 429, 503]) {
      const api = createApiClient({
        fetch: async () =>
          new Response('<html>Back soon</html>', { status, headers: { 'retry-after': '120' } }),
      });
      for (const asked of [
        api.call(route, input),
        api.upload('/api/blobs', new Uint8Array([1]), route.response),
      ]) {
        expect(await asked.catch((e: unknown) => e)).toMatchObject({
          status,
          code: 'unreadable-response',
          retryAfterSeconds: 120,
        });
      }
    }
  });

  it('takes an answer cut off in its body for no answer, whatever its status', async () => {
    const cut = (status: number) =>
      createApiClient({
        fetch: async () => {
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"ok":'));
              controller.error(new TypeError('The connection was lost'));
            },
          });
          return new Response(body, { status, headers: { 'content-type': 'application/json' } });
        },
      });
    const input = { params: { id: 'x' }, query: { limit: 1 }, body: { name: 'x' } };
    for (const status of [200, 404, 500]) {
      const error = await cut(status)
        .call(route, input)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ status: 0, code: 'network' });
      expect(noAnswer(error)).toBe(true);
    }
  });

  it('takes an attachment cut off on its way for no answer', async () => {
    const api = createApiClient({
      fetch: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array([1, 2]));
              controller.error(new TypeError('The connection was lost'));
            },
          }),
        ),
    });
    const error = await api.download('/api/blobs/abc').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0, code: 'network' });
    // Its error too.
    const refused = await createApiClient({
      fetch: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"error":'));
              controller.error(new TypeError('The connection was lost'));
            },
          }),
          { status: 404, headers: { 'content-type': 'application/json' } },
        ),
    })
      .download('/api/blobs/abc')
      .catch((e: unknown) => e);
    expect(refused).toMatchObject({ status: 0, code: 'network' });
    // A whole refusal is still read as one.
    const missing = await createApiClient({
      fetch: async () =>
        new Response('{"error":{"code":"not-found","message":"No"}}', {
          status: 404,
          headers: { 'content-type': 'application/json' },
        }),
    })
      .download('/api/blobs/abc')
      .catch((e: unknown) => e);
    expect(missing).toMatchObject({ status: 404, code: 'not-found' });
  });
});
