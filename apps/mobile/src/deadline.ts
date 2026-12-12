// How long an open session waits on the server: for an answer's headers, and
// then for each part of its body, as the browser does (ADR 0009, decision 4,
// `packages/ui/src/data/answer-deadline.ts`). A large answer on a slow link
// takes as long as it needs; one that stalls is given up.

// Statuses whose answer has no body, which a `Response` can't be made with.
const NO_BODY = new Set([101, 204, 205, 304]);

/** What a request given up for want of an answer rejects with, as `AbortSignal.timeout` does. */
const noAnswer = () => new DOMException('The server sent nothing in time', 'TimeoutError');

/**
 * `send`, giving up on an answer whose headers don't come within `ms`, or
 * whose body then sends nothing for as long. The body is read here, whole,
 * and handed on as a new answer: a body still coming in after the call
 * returns would have no deadline. The caller's own signal still gives the
 * request up at any point. Where the phone's `fetch` gives no stream of the
 * body, it has read the body before answering, inside the headers' wait.
 */
export function answerWithin(send: typeof fetch, ms: number): typeof fetch {
  return async (input, init) => {
    const stop = new AbortController();
    const own = init?.signal;
    const signal = own ? AbortSignal.any([own, stop.signal]) : stop.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = () => {
      clearTimeout(timer);
      timer = setTimeout(() => stop.abort(noAnswer()), ms);
    };
    // A read that rejects as soon as the request is given up, whether or
    // not the phone's stream notices the abort itself.
    const given = new Promise<never>((_, reject) => {
      const fail = () => reject(signal.reason ?? noAnswer());
      if (signal.aborted) fail();
      else signal.addEventListener('abort', fail, { once: true });
    });
    given.catch(() => {});
    try {
      wait();
      const response = await Promise.race([send(input, { ...init, signal }), given]);
      const reader = NO_BODY.has(response.status) ? undefined : response.body?.getReader();
      if (!reader) return response;
      const parts: Uint8Array[] = [];
      try {
        for (;;) {
          wait();
          const { done, value } = await Promise.race([reader.read(), given]);
          if (done) break;
          parts.push(value);
        }
      } catch (error) {
        void reader.cancel(error).catch(() => {});
        throw error;
      }
      return new Response(joined(parts), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    } finally {
      clearTimeout(timer);
    }
  };
}

function joined(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}
