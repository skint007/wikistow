// The one JSON-lines reader (#869), and invalid UTF-8 on each stream that
// uses it: refused everywhere, never read as U+FFFD.
import { describe, expect, it, vi } from 'vite-plus/test';
import { createAiSession } from '../src/ai.ts';
import { eventLines, jsonLines, withDeadline } from '../src/json-lines.ts';
import { streamLines } from '../src/live/operations.ts';
import { watchCommentChanges, watchTreeChanges } from '../src/tree-changes.ts';
import { z } from 'zod';

const bytes = (...parts: (string | number[])[]) =>
  parts.map((part) =>
    typeof part === 'string' ? new TextEncoder().encode(part) : Uint8Array.from(part),
  );

/** `parts` as one chunk. */
const oneChunk = (...parts: (string | number[])[]) => {
  const all = bytes(...parts);
  const chunk = new Uint8Array(all.reduce((length, part) => length + part.length, 0));
  let at = 0;
  for (const part of all) {
    chunk.set(part, at);
    at += part.length;
  }
  return [chunk];
};

/** A response whose body sends `chunks`, then ends, or stays open if `open`. */
function streamed(chunks: Uint8Array[], { open = false } = {}) {
  const cancel = vi.fn();
  let send: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      send = controller;
      for (const chunk of chunks) controller.enqueue(chunk);
      if (!open) controller.close();
    },
    cancel,
  });
  return {
    response: new Response(body),
    cancel,
    send: (chunk: Uint8Array) => send?.enqueue(chunk),
  };
}

const collect = async <T>(lines: AsyncGenerator<T>) => {
  const read: T[] = [];
  for await (const line of lines) read.push(line);
  return read;
};

const asText = (line: string) => line;
// 0xC3 starts a two-byte character; 0x28 can't continue it.
const INVALID = [0xc3, 0x28];

describe('jsonLines', () => {
  it('reads lines across chunks, a character split between them too, skipping blank ones', async () => {
    const { response } = streamed(bytes('{"a":"caf', [0xc3], [0xa9, 0x22], '}\n\n  \n{"b":1}\n'));
    const signal = new AbortController().signal;
    expect(await collect(jsonLines(response, signal, { readLine: JSON.parse }))).toEqual([
      { a: 'café' },
      { b: 1 },
    ]);
  });

  it.each([
    ['in chunks of their own', bytes('"one"\n"t', INVALID, '"\n')],
    ['in one chunk', oneChunk('"one"\n"t', INVALID, '"\n')],
  ])('refuses bytes that aren’t UTF-8, after the lines before them, %s', async (_, chunks) => {
    const { response, cancel } = streamed(chunks, { open: true });
    const read: string[] = [];
    const lines = jsonLines(response, new AbortController().signal, { readLine: asText });
    await expect(
      (async () => {
        for await (const line of lines) read.push(line);
      })(),
    ).rejects.toBeInstanceOf(TypeError);
    expect(read).toEqual(['"one"']);
    expect(cancel).toHaveBeenCalled();
  });

  it('refuses bytes that aren’t UTF-8 as they arrive, before their line ends', async () => {
    const { response } = streamed(bytes('"one"\n"t', INVALID), { open: true });
    const lines = jsonLines(response, new AbortController().signal, { readLine: asText });
    expect(await lines.next()).toEqual({ done: false, value: '"one"' });
    await expect(lines.next()).rejects.toBeInstanceOf(TypeError);
  });

  it('drops a byte order mark that starts the stream, and keeps one anywhere else', async () => {
    const { response } = streamed(bytes('\uFEFF"one"\n\uFEFF"two"\n'));
    const signal = new AbortController().signal;
    expect(await collect(jsonLines(response, signal, { readLine: asText }))).toEqual([
      '"one"',
      '\uFEFF"two"',
    ]);
  });

  it('throws the quiet error when nothing arrives in time, and lets the stream go', async () => {
    const { response, cancel } = streamed(bytes('"one"\n'), { open: true });
    const quiet = new Error('quiet');
    const lines = jsonLines(response, new AbortController().signal, {
      readLine: asText,
      quietMs: 20,
      quietError: () => quiet,
    });
    expect(await lines.next()).toEqual({ done: false, value: '"one"' });
    await expect(lines.next()).rejects.toBe(quiet);
    expect(cancel).toHaveBeenCalled();
  });

  it('stops at the abort, letting the rest of the stream go', async () => {
    const stop = new AbortController();
    const { response, cancel, send } = streamed(bytes('"one"\n'), { open: true });
    const lines = jsonLines(response, stop.signal, { readLine: asText });
    expect((await lines.next()).value).toBe('"one"');
    stop.abort();
    send(new TextEncoder().encode('"two"\n'));
    expect(await lines.next()).toEqual({ done: true, value: undefined });
    expect(cancel).toHaveBeenCalled();
  });

  it('lets the rest of the stream go when its reader leaves early', async () => {
    const { response, cancel } = streamed(bytes('"one"\n'), { open: true });
    const lines = jsonLines(response, new AbortController().signal, { readLine: asText });
    expect((await lines.next()).value).toBe('"one"');
    await lines.return(undefined);
    expect(cancel).toHaveBeenCalled();
  });

  it('reads stream route events with eventLines, refusing a line that isn’t one', () => {
    const read = eventLines(z.object({ n: z.number() }));
    expect(read('{"n":1}')).toEqual({ n: 1 });
    expect(() => read('{"n":"1"}')).toThrow('Unreadable stream event');
    expect(() => read('{')).toThrow('Unreadable stream event');
  });
});

describe('withDeadline', () => {
  it('answers the promise, or the error once the time passes', async () => {
    expect(await withDeadline(Promise.resolve(1), 50)).toBe(1);
    await expect(withDeadline(new Promise(() => {}), 10)).rejects.toThrow('Timed out');
    const late = new Error('late');
    await expect(withDeadline(new Promise(() => {}), 10, () => late)).rejects.toBe(late);
  });
});

describe('invalid UTF-8 on each stream', () => {
  // The broken member is one a valid duplicate replaces, so a lenient
  // decoder would have let the event through.
  it.each([
    ['tree-change', watchTreeChanges, 'spaceIds'],
    ['comment-change', watchCommentChanges, 'pageIds'],
  ] as const)(
    'ends the %s stream at the event, which opens again as missed',
    async (_, watch, key) => {
      const stop = new AbortController();
      const heard: string[][] = [];
      let opened = 0;
      let missed = 0;
      const fetch = vi.fn(async () => {
        opened += 1;
        if (opened === 1) {
          return streamed(
            oneChunk(`{"${key}":["one"]}\n{"${key}":["t`, INVALID, `o"],"${key}":["two"]}\n`),
          ).response;
        }
        stop.abort();
        return streamed([]).response;
      });
      await watch({
        fetch,
        signal: stop.signal,
        onChange: (ids: string[]) => heard.push(ids),
        onMissed: () => (missed += 1),
      });
      expect(heard).toEqual([['one']]);
      expect(opened).toBe(2);
      expect(missed).toBe(1);
    },
  );

  it('fails the AI reply as a network failure, keeping the text before, never showing U+FFFD', async () => {
    const fetch = vi.fn(
      async () =>
        streamed(
          oneChunk(
            '{"type":"text","text":"Hello"}\n{"type":"text","text":" caf',
            INVALID,
            '"}\n{"type":"finish","reason":"stop"}\n',
          ),
        ).response,
    );
    const session = createAiSession({ fetch });
    await session.send('Hi');
    const { failure, messages, finish } = session.state();
    expect(failure?.code).toBe('network');
    expect(finish).toBeNull();
    expect(messages.at(-1)).toMatchObject({ role: 'assistant', text: 'Hello' });
    expect(JSON.stringify(messages)).not.toContain('�');
  });

  it('ends the live stream, as it always did', async () => {
    const { response } = streamed(
      oneChunk('{"draftHead":null}\n{"draftHead":null', INVALID, '}\n'),
    );
    const lines = streamLines(response, new AbortController().signal);
    expect(await lines.next()).toEqual({ done: false, value: { draftHead: null } });
    await expect(lines.next()).rejects.toBeInstanceOf(TypeError);
  });
});
