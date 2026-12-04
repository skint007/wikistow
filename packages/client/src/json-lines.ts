import type { z } from 'zod';

export type JsonLinesOptions<T> = {
  /** Each line's value, from its text; throws for a line that isn't one. */
  readLine: (line: string) => T;
  /** How long the stream may stay quiet, if limited. */
  quietMs?: number;
  /** What a quiet stream throws. */
  quietError?: () => Error;
};

/**
 * A JSON-lines stream's values (the tree-change, AI and live streams), each
 * line read with `readLine` as it arrives, until the stream ends or `signal`
 * aborts. Blank lines, which keep a quiet stream open, are skipped. The
 * stream must be UTF-8: bytes that aren't throw a `TypeError` rather than
 * becoming U+FFFD in a value. So does nothing at all arriving for
 * `quietMs`, if given (`quietError`): a connection that died unseen, as
 * across a laptop's sleep.
 */
export async function* jsonLines<T>(
  response: Response,
  signal: AbortSignal,
  { readLine, quietMs, quietError = () => new Error('The stream went quiet') }: JsonLinesOptions<T>,
): AsyncGenerator<T> {
  if (!response.body) return;
  // A reader rather than `for await`, which Safari only has from version 27.
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await (quietMs === undefined
        ? reader.read()
        : withDeadline(reader.read(), quietMs, quietError));
      if (done || signal.aborted) return;
      buffer += decoder.decode(value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (line.trim() === '') continue;
        yield readLine(line);
      }
    }
  } finally {
    // Leaving early lets the rest of the stream go.
    reader.cancel().catch(() => {});
  }
}

/** `readLine` for a stream route's events (`StreamRouteDef`): each line one `event`. */
export const eventLines =
  <S extends z.ZodType>(event: S) =>
  (line: string): z.output<S> => {
    const parsed = event.safeParse(parseLine(line));
    if (!parsed.success) throw new Error('Unreadable stream event');
    return parsed.data;
  };

/** `promise`, or `error` once `ms` pass first. */
export function withDeadline<T>(
  promise: Promise<T>,
  ms: number,
  error: () => Error = () => new Error('Timed out'),
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(error()), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

function parseLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}
