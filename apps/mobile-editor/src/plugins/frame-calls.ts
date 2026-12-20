// What a plugin's frame (`frame.ts`) asks of the page that made it, and the
// page's answers (`frames.ts`), tied to the frame's load (#1495). A frame
// that loads afresh, as one that reloads itself (`location.reload()`) or
// one moved in the page, numbers its calls from zero again. So each call
// carries an ID its load picked at random, and the page's answer carries
// it back: an answer to a call from a load before is dropped, rather than
// settling the call the new load gave the same number. Pure, so Node's
// tests run it.
import { PluginError, type PluginErrorCode } from '@wikistow/plugin-sdk';

/** A call as the frame sends it. */
export type CallMessage = { type: 'call'; id: number; load: string; call: string; args: unknown[] };

/** The page's answer to a call, for the load that asked it. */
export type AnswerMessage =
  | { type: 'answer'; id: number; load: string; value: unknown }
  | {
      type: 'answer';
      id: number;
      load: string;
      error: { code: PluginErrorCode; message: string };
    };

/** A load's own ID: at random, as no other load of any frame picks it. */
export function newLoad(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The calls one load of a frame asks, by number, sent with `post`: each
 * settles with the page's answer for this load only (`answered`).
 */
export function frameCalls(post: (message: CallMessage) => void, load: string = newLoad()) {
  const waiting = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  let next = 0;
  return {
    load,
    /** Ask the page to do `call` with `args`: its answer, or its refusal as a `PluginError`. */
    ask(call: string, args: unknown[]): Promise<unknown> {
      const id = next++;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        try {
          post({ type: 'call', id, load, call, args });
        } catch {
          // A function, a DOM node: nothing a host call takes.
          waiting.delete(id);
          reject(new PluginError('invalid', 'Invalid arguments or ID'));
        }
      });
    },
    /** The page's answer: it settles its call if it is this load's, and is dropped otherwise. */
    answered(message: AnswerMessage): void {
      if (message.load !== load) return;
      const call = waiting.get(message.id);
      if (!call) return;
      waiting.delete(message.id);
      if ('error' in message)
        call.reject(new PluginError(message.error.code, message.error.message));
      else call.resolve(message.value);
    },
  };
}

const errorOf = (error: unknown): { code: PluginErrorCode; message: string } => {
  const code =
    typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : 'failed';
  const message = error instanceof Error ? error.message : 'Something went wrong';
  return {
    code: (error instanceof Error && error.name === 'PluginError' ? code : 'failed') as never,
    message,
  };
};

/**
 * The page's side: `message`, a frame's call, done by `run`, then its
 * answer posted with `post`, for the load that asked it. Null where it
 * isn't a call as a frame sends one, which goes unanswered.
 */
export function answer(
  message: { id?: unknown; load?: unknown; call?: unknown; args?: unknown },
  run: (call: string, args: unknown[]) => Promise<unknown>,
  post: (message: AnswerMessage) => void,
): Promise<void> | null {
  const { id, load, call, args } = message;
  if (
    typeof id !== 'number' ||
    typeof load !== 'string' ||
    typeof call !== 'string' ||
    !Array.isArray(args)
  )
    return null;
  return run(call, args).then(
    (value) => {
      try {
        post({ type: 'answer', id, load, value });
      } catch {
        post({ type: 'answer', id, load, error: { code: 'failed', message: 'It can’t be sent' } });
      }
    },
    (error: unknown) => post({ type: 'answer', id, load, error: errorOf(error) }),
  );
}
