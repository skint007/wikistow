import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { ApiError, patient, type ClientContext } from '../src/index.ts';

const limited = (seconds: number) =>
  new ApiError(429, 'rate-limited', 'Slow down', {}, { retryAfterSeconds: seconds });

/** A context whose API answers each call with the next of `answers`. */
function answering(answers: (() => unknown)[]) {
  let calls = 0;
  const call = async () => {
    const next = answers[calls++];
    if (!next) throw new Error('called more often than expected');
    return next();
  };
  const ctx = { api: { call, upload: call, download: call } } as unknown as ClientContext;
  return { ctx, calls: () => calls };
}

describe('patient', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('waits out the rate limit and goes again', async () => {
    const { ctx, calls } = answering([
      () => {
        throw limited(60);
      },
      () => 'done',
    ]);
    const answer = patient(ctx, () => new Error('stopped')).api.upload(
      ...([] as unknown as Parameters<ClientContext['api']['upload']>),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(answer).resolves.toBe('done');
    expect(calls()).toBe(2);
  });

  it('does not go again when a suspension carried the wait past its deadline', async () => {
    const first = limited(60);
    const { ctx, calls } = answering([
      () => {
        throw first;
      },
      () => 'done',
    ]);
    const answer = patient(ctx, () => new Error('stopped')).api.upload(
      ...([] as unknown as Parameters<ClientContext['api']['upload']>),
    );
    const caught = answer.catch((error: unknown) => error);
    // The device sleeps for five minutes: the clock moves, the timer doesn't.
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(Date.now() + 5 * 60_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await caught).toBe(first);
    expect(calls()).toBe(1);
  });
});
