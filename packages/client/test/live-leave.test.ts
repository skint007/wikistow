// Leaving a live session with no answer (#1934): said again until the server
// answers, or would list the join as gone anyway (protocol section 5.10).
import { liveRoutes, JoinId, LiveSessionId } from '@wikistow/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { newId } from '../src/index.ts';
import { liveTransport } from '../src/live/operations.ts';
import type { ClientContext } from '../src/operations/session.ts';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const joinId = newId(JoinId);

/** A leave through `answer`, called with how many requests went before; and what each asked. */
function leaving(answer: (before: number, init: RequestInit) => Promise<Response>) {
  const asked: unknown[] = [];
  const transport = liveTransport({} as ClientContext, newId(LiveSessionId), {
    fetch: (_url, init) => {
      asked.push(JSON.parse(String(init.body)));
      return answer(asked.length - 1, init);
    },
  });
  let over = false;
  void transport.leave(joinId).then(() => (over = true));
  return { asked, over: () => over };
}
const offline = () => Promise.reject(new TypeError('Failed to fetch'));

describe('leaving a live session', () => {
  it('is said once where the server answers, a refusal too', async () => {
    for (const status of [200, 401, 404]) {
      const { asked, over } = leaving(async () => new Response('{}', { status }));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(asked).toEqual([{ joinId }]);
      expect(over()).toBe(true);
    }
  });

  it('is said again, for the same join, until the server answers', async () => {
    const { asked, over } = leaving(async (before) =>
      before === 0 ? offline() : new Response('{}', { status: before === 1 ? 502 : 200 }),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toEqual([{ joinId }, { joinId }, { joinId }]);
    expect(over()).toBe(true);
  });

  it('gives up on a request that hangs, and says it again', async () => {
    const { asked, over } = leaving((before, { signal }) =>
      before > 0
        ? Promise.resolve(new Response('{}'))
        : new Promise((_, reject) =>
            signal?.addEventListener('abort', () => reject(new Error('aborted'))),
          ),
    );
    await vi.advanceTimersByTimeAsync(10_000);
    expect(asked).toHaveLength(2);
    expect(over()).toBe(true);
  });

  it('stops once the server lists the join as gone by itself', async () => {
    const { asked, over } = leaving(offline);
    await vi.advanceTimersByTimeAsync(liveRoutes.JOIN_GRACE_MS);
    expect(over()).toBe(true);
    const sent = asked.length;
    expect(sent).toBeGreaterThan(10);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toHaveLength(sent);
  });
});
