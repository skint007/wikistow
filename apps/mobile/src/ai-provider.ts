// Which AI provider the assistant's conversation may go to (#1422). The
// chat names the provider from the server's AI status. This phone's own
// Administration save may change it at any moment, so each save moves a
// generation on, at its start and again at its end, and the status says
// which generation it was read at. A message goes only while the status on
// screen is the current generation's, and a reply's every model request
// only while the generation is still the one the person sent it under: a
// save starting mid-reply stops the reply before its next request. A model
// request already sent, whose answer hasn't begun, is stopped as the save
// starts, and the save waits until each has its answer or was given up: the
// server picks the provider before it answers, so none can reach the new one.
//
// A change this phone can't know of, made on another device or by a save it
// gave up on, the server refuses: each message names the provider's host as
// it was shown (#1415). A server too old for that has only this guard.

type Listener = () => void;

let generation = 0;
let saving = 0;
const listeners = new Set<Listener>();
// Model requests sent whose answer hasn't begun, each with how to stop its reply.
const asking = new Map<Promise<unknown>, () => void>();
const tell = () => {
  for (const listener of listeners) listener();
};

export const aiProvider = {
  /** Moves on at each save's start and end. */
  generation: () => generation,
  /** Saves of the AI settings under way on this phone. */
  saving: () => saving,
  subscribe(listener: Listener) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  /**
   * A save of the AI settings starts: answers its end, which only its first
   * call counts, however many times the save's work runs (a sign-in prompt
   * sends it again) or its end is reached.
   */
  begin(): () => void {
    generation += 1;
    saving += 1;
    for (const stop of asking.values()) stop();
    tell();
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      generation += 1;
      saving -= 1;
      tell();
    };
  },
  /**
   * Once every model request sent before now has its answer begun, when the
   * server has picked its provider, or was given up: for a save to wait on.
   */
  settled: async () => {
    await Promise.allSettled([...asking.keys()]);
  },
  /** Whether what was read or sent at `at` still holds: no save since, nor under way. */
  holds: (at: number | null) => at !== null && saving === 0 && at === generation,
};

// Each conversation's generation, from the person's Send (`confirm`).
const confirmed = new WeakMap<object, number>();

/** The person sends a message in `conversation` under the status read at `at`. */
export function confirm(conversation: object, at: number) {
  confirmed.set(conversation, at);
}

/** The generation `conversation` was last sent under, or null before its first message. */
export const confirmedOf = (conversation: object) => confirmed.get(conversation) ?? null;

/**
 * `send`, for one AI conversation's model requests, refusing each one that
 * would go after the provider may have changed since the person sent it
 * (`at`): `stop` ends the reply first, so it reads as a stopped reply
 * rather than a failed one, and nothing reaches the server.
 */
export function guardedFetch(
  send: typeof fetch,
  at: () => number | null,
  stop: () => void,
): typeof fetch {
  return (url, init) => {
    if (!aiProvider.holds(at())) {
      stop();
      const refused = new Error('The AI provider may have changed.');
      refused.name = 'AbortError';
      return Promise.reject(refused);
    }
    // Until the answer begins, a save starting stops the reply, giving it up, and waits for it.
    const asked = send(url, init);
    asking.set(asked, stop);
    const done = () => void asking.delete(asked);
    asked.then(done, done);
    return asked;
  };
}

/** What `keepCurrent` needs of a query's observer for the AI status. */
export type StatusObserver = {
  getCurrentResult(): {
    data?: { generation: number } | undefined;
    isFetching: boolean;
    isError: boolean;
  };
  subscribe(listener: () => void): () => void;
  refetch(): Promise<unknown>;
};

/**
 * Read the AI status again once no save goes and no read does, the save's
 * own included, and again after each read that ends still at an older
 * generation, as one begun while a save went: its answer may be the same
 * data, so each change of the read is heard, not only of what it said. A
 * failed read waits for Try again. Answers how to stop.
 */
export function keepCurrent(observer: StatusObserver): () => void {
  const check = () => {
    const read = observer.getCurrentResult();
    if (read.isFetching || read.isError || saving !== 0) return;
    if (read.data !== undefined && read.data.generation !== generation) void observer.refetch();
  };
  const stopReads = observer.subscribe(check);
  const stopSaves = aiProvider.subscribe(check);
  check();
  return () => {
    stopReads();
    stopSaves();
  };
}
