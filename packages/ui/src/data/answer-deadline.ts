/** How one request may wait on the server (ADR 0009, decision 4). */
export type Wait = {
  /**
   * How long the answer's headers may take, and then how long its body may
   * send nothing; null for no deadline.
   */
  ms: number | null;
  /** Gives the request up from outside, as going offline does a write. */
  stop?: AbortController;
  /**
   * Told when the server didn't answer: no headers in time, a body that
   * stopped coming, or a connection that failed. Never for the caller's own
   * cancel (its `signal`), nor for a body the caller stopped reading.
   */
  gone?: () => void;
  /** `fetch`, or a test's. */
  send?: (url: string, init: RequestInit) => Promise<Response>;
};

// Statuses whose answer has no body, which a `Response` can't be made with.
const NO_BODY = new Set([204, 205, 304]);

/**
 * `fetch`, giving up on an answer whose headers don't come within `wait.ms`,
 * or whose body then sends nothing for as long. The body's wait starts again
 * with each part that comes, so a large answer on a slow link takes as long
 * as it needs, while one that stalls is given up. Giving up aborts the
 * request, which closes its connection. The caller's `signal` gives up the
 * body as well as the headers.
 */
export async function fetchWithin(
  url: string,
  init: RequestInit,
  { ms, stop = new AbortController(), gone, send = (to, how) => fetch(to, how) }: Wait,
): Promise<Response> {
  const own = init.signal;
  // Whether the caller gave it up, rather than the deadline or the server.
  let cancelled = false;
  const cancel = () => {
    if (stop.signal.aborted) return;
    cancelled = true;
    stop.abort(own?.reason);
  };
  if (own?.aborted) cancel();
  else own?.addEventListener('abort', cancel, { once: true });
  const late = () => {
    if (!stop.signal.aborted) stop.abort(new DOMException('No answer in time', 'TimeoutError'));
  };
  /** The request is over, and `failed` says whether the server let it down. */
  const ended = (failed: boolean) => {
    own?.removeEventListener('abort', cancel);
    if (failed && !cancelled) gone?.();
  };

  const timer = ms === null ? undefined : setTimeout(late, ms);
  let response: Response;
  try {
    response = await send(url, { ...init, signal: stop.signal });
  } catch (error) {
    ended(true);
    throw error;
  } finally {
    clearTimeout(timer);
  }
  const { body, status } = response;
  if (ms === null || body === null || NO_BODY.has(status) || status < 200 || status > 599) {
    return response;
  }
  return new Response(watched(body, ms, stop.signal, late, ended), {
    status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

/**
 * `body`, failing once it sends nothing for `ms` while it's read (`late`
 * aborts the request), or once `stopped` aborts, and telling `ended` when
 * it's over. A fake `fetch` that ignores its signal is given up too.
 */
function watched(
  body: ReadableStream<Uint8Array>,
  ms: number,
  stopped: AbortSignal,
  late: () => void,
  ended: (failed: boolean) => void,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  const given = new Promise<never>((_resolve, reject) => {
    if (stopped.aborted) reject(stopped.reason);
    else stopped.addEventListener('abort', () => reject(stopped.reason), { once: true });
  });
  // Only ever awaited in a race, which may have settled first.
  given.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        // The wait runs only while a part is asked for, so a caller that
        // reads slowly doesn't count against the server.
        timer = setTimeout(late, ms);
        try {
          const read = await Promise.race([reader.read(), given]);
          if (read.done) {
            controller.close();
            ended(false);
          } else controller.enqueue(read.value);
        } catch (error) {
          reader.cancel(error).catch(() => {});
          ended(true);
          throw error;
        } finally {
          clearTimeout(timer);
        }
      },
      cancel(reason) {
        clearTimeout(timer);
        ended(false);
        return reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
}
