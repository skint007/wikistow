// The assistant and this phone's own AI settings saves (#1422): nothing is
// sent under a provider a save may have replaced, a message or a running
// reply's next model request alike.
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { aiDispatcher, aiTool, createAiSession } from '@wikistow/client';
import { describe, expect, it } from 'vite-plus/test';
import { z } from 'zod';
import { aiProvider, confirm, confirmedOf, guardedFetch, keepCurrent } from '../src/ai-provider.ts';

const lines = (...events: object[]) =>
  new Response(events.map((event) => `${JSON.stringify(event)}\n`).join(''));

describe('the AI provider’s generation', () => {
  it('holds what was read at the current generation, with no save under way', () => {
    const at = aiProvider.generation();
    expect(aiProvider.holds(at)).toBe(true);
    expect(aiProvider.holds(null)).toBe(false);
    const end = aiProvider.begin();
    expect(aiProvider.saving()).toBe(1);
    expect(aiProvider.holds(at)).toBe(false);
    expect(aiProvider.holds(aiProvider.generation())).toBe(false);
    end();
    expect(aiProvider.saving()).toBe(0);
    // Read before the save, or while it went: read again.
    expect(aiProvider.holds(at)).toBe(false);
    expect(aiProvider.holds(aiProvider.generation())).toBe(true);
  });

  it('ends a save once, however many times its end is reached', () => {
    const before = aiProvider.generation();
    const end = aiProvider.begin();
    end();
    end();
    expect(aiProvider.saving()).toBe(0);
    expect(aiProvider.generation()).toBe(before + 2);
  });

  it('keeps what each conversation was sent under', () => {
    const conversation = {};
    expect(confirmedOf(conversation)).toBeNull();
    confirm(conversation, 7);
    expect(confirmedOf(conversation)).toBe(7);
  });
});

describe('a conversation’s model requests', () => {
  it('go only under the generation the person sent at', async () => {
    const sent: string[] = [];
    let stopped = 0;
    let at: number | null = null;
    const send = guardedFetch(
      async (url) => {
        sent.push(String(url));
        return new Response('');
      },
      () => at,
      () => stopped++,
    );
    await expect(send('/api/ai/stream')).rejects.toThrow();
    at = aiProvider.generation();
    await send('/api/ai/stream');
    const end = aiProvider.begin();
    await expect(send('/api/ai/stream')).rejects.toThrow();
    end();
    await expect(send('/api/ai/stream')).rejects.toThrow();
    expect(sent).toEqual(['/api/ai/stream']);
    expect(stopped).toBe(3);
  });

  it('are stopped as a save starts while their answer hasn’t begun, and the save waits for them', async () => {
    const conversation = {};
    let stopped = 0;
    let giveUp!: (error: Error) => void;
    const send = guardedFetch(
      () =>
        new Promise<Response>((_resolve, reject) => {
          giveUp = reject;
        }),
      () => confirmedOf(conversation),
      () => {
        stopped++;
        // Stopping the reply aborts its request.
        giveUp(new Error('aborted'));
      },
    );
    confirm(conversation, aiProvider.generation());
    const asked = send('/api/ai/stream').catch(() => 'given up');
    let waited = false;
    const end = aiProvider.begin();
    const settled = aiProvider.settled().then(() => (waited = true));
    expect(stopped).toBe(1);
    expect(await asked).toBe('given up');
    await settled;
    expect(waited).toBe(true);
    end();
  });

  it('let a save go at once when no model request waits for its answer', async () => {
    const conversation = {};
    const send = guardedFetch(
      async () => new Response(''),
      () => confirmedOf(conversation),
      () => {},
    );
    confirm(conversation, aiProvider.generation());
    await send('/api/ai/stream');
    const end = aiProvider.begin();
    await aiProvider.settled();
    end();
  });

  it('stop a reply before its next request when a save starts during a tool call', async () => {
    const conversation = {};
    const requests: unknown[] = [];
    let end: (() => void) | null = null;
    const tools = aiDispatcher([
      aiTool({
        name: 'search',
        description: 'Search.',
        input: z.object({}),
        // Administration's Save is pressed while the tool runs.
        run: async () => {
          end = aiProvider.begin();
          return 'found';
        },
      }),
    ]);
    const session = createAiSession({
      dispatcher: tools,
      fetch: guardedFetch(
        async (_url, init) => {
          requests.push(init?.body);
          return lines(
            { type: 'tool-call', call: { id: 'call_0', name: 'search', input: {} } },
            { type: 'finish', reason: 'tool-calls' },
          );
        },
        () => confirmedOf(conversation),
        () => session.stop(),
      ),
    });
    confirm(conversation, aiProvider.generation());
    await session.send('Find soup');
    expect(requests).toHaveLength(1);
    expect(session.state()).toMatchObject({ status: 'idle', finish: 'stopped', failure: null });
    end!();
  });
});

describe('the AI status on the chat’s screen', () => {
  it('is read again after a read begun during a save ends with the same answer', async () => {
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let reads = 0;
    let hold: Promise<void> = Promise.resolve();
    const options = {
      queryKey: ['ai-status'],
      queryFn: async () => {
        reads++;
        const at = aiProvider.generation();
        await hold;
        return { enabled: true, host: 'ai.test', model: 'm', generation: at };
      },
      staleTime: 5 * 60_000,
    };
    const end = aiProvider.begin();
    // Read while the save goes, as by a query client a lock made meanwhile.
    await queries.fetchQuery(options);
    // The screen's own query, and keepCurrent's, which reads only when it asks.
    const shown = new QueryObserver(queries, options).subscribe(() => {});
    const stop = keepCurrent(new QueryObserver(queries, { ...options, enabled: false }));
    // Another read begins while the save goes, as on coming back to the app, and is slow.
    let release!: () => void;
    hold = new Promise((resolve) => (release = resolve));
    const slow = queries.refetchQueries({ queryKey: ['ai-status'] });
    end();
    hold = Promise.resolve();
    release();
    await slow;
    // Its answer was the same as before; the screen read once more, at the generation now.
    await expect
      .poll(() => queries.getQueryData<{ generation: number }>(['ai-status'])?.generation)
      .toBe(aiProvider.generation());
    expect(reads).toBe(3);
    stop();
    shown();
  });

  it('waits for Try again after a read fails', async () => {
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let reads = 0;
    const options = {
      queryKey: ['ai-status'],
      queryFn: async () => {
        reads++;
        if (reads > 1) throw new Error('offline');
        return { enabled: true, host: 'ai.test', model: 'm', generation: aiProvider.generation() };
      },
      staleTime: 5 * 60_000,
    };
    await queries.fetchQuery(options);
    const stop = keepCurrent(new QueryObserver(queries, { ...options, enabled: false }));
    aiProvider.begin()();
    await expect.poll(() => queries.getQueryState(['ai-status'])?.status).toBe('error');
    expect(reads).toBe(2);
    stop();
  });
});
