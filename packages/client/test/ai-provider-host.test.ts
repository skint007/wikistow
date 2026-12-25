import type { aiRoutes } from '@wikistow/contracts';
import { expect, it } from 'vite-plus/test';
import { z } from 'zod';
import { aiDispatcher, aiTool, createAiSession } from '../src/ai.ts';

// Every request of a reply names the AI provider the person was shown as
// they sent the message, so the server can refuse to forward it to another
// (#1415).

const lines = (...events: aiRoutes.AiEvent[]) =>
  new Response(events.map((event) => `${JSON.stringify(event)}\n`).join(''));
const calls = () =>
  lines(
    { type: 'tool-call', call: { id: 'call_0', name: 'search', input: {} } },
    { type: 'finish', reason: 'tool-calls' },
  );
const changed = () =>
  Response.json({ error: { code: 'ai-changed', message: 'Changed' } }, { status: 409 });

/** A session whose requests are answered in turn, and the host each named. */
function sessionWith(answers: (() => Response)[]) {
  const named: unknown[] = [];
  const session = createAiSession({
    dispatcher: aiDispatcher([
      aiTool({ name: 'search', description: '', input: z.object({}), run: async () => 'found' }),
    ]),
    fetch: async (_url, init) => {
      const body = JSON.parse(init.body as string) as aiRoutes.AiRequest;
      named.push(body.host);
      return answers[named.length - 1]!();
    },
  });
  return { session, named };
}

it('names it with a tool’s results too, and stops when the server has another', async () => {
  const { session, named } = sessionWith([
    calls,
    changed,
    () => lines({ type: 'text', text: 'Hi' }, { type: 'finish', reason: 'stop' }),
  ]);
  await session.send('Find soup', { host: 'old.test' });
  expect(named).toEqual(['old.test', 'old.test']);
  expect(session.state()).toMatchObject({
    status: 'idle',
    finish: null,
    failure: { code: 'changed', host: 'old.test' },
  });

  // What was said stays, for the person to send on where they are now shown.
  await session.send('Go on', { host: 'new.test' });
  expect(named.at(-1)).toBe('new.test');
  expect(session.state()).toMatchObject({ finish: 'stop', failure: null });
  expect(session.state().messages.map((message) => message.role)).toEqual([
    'user',
    'assistant',
    'tool',
    'user',
    'assistant',
  ]);
});
