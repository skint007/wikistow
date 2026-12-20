// A plugin's frame that loads afresh while a call is under way (#1495): its
// new load numbers its calls from zero again, so the page's answer to the
// earlier load's call must not settle the new load's call of that number.
import { describe, expect, it } from 'vite-plus/test';
import {
  answer,
  frameCalls,
  newLoad,
  type AnswerMessage,
  type CallMessage,
} from '../src/plugins/frame-calls';

/**
 * A page that holds each call until the test answers it, as one waiting
 * on the app, and a frame window whose loads take what it posts.
 */
function page() {
  const held: { message: CallMessage; settle: (value: unknown) => void }[] = [];
  let frame: ((message: AnswerMessage) => void) | null = null;
  const run = (message: CallMessage) => () =>
    new Promise<unknown>((settle) => held.push({ message, settle }));
  return {
    held,
    /** The frame's window: what loads in it now hears the page's posts. */
    load(): ReturnType<typeof frameCalls> {
      const calls = frameCalls((message) => {
        void answer(message, run(message), (answered) => frame?.(answered));
      });
      frame = (message) => calls.answered(message);
      return calls;
    },
  };
}

describe('a frame’s calls, by its load (#1495)', () => {
  it('drops the answer to a call from the load before a reload', async () => {
    const at = page();
    const before = at.load();
    const old = before.ask('pages.create', [{ title: 'Started 1.0.0' }]);
    // It reloads itself while that call waits; its new load numbers from zero again.
    const after = at.load();
    const fresh = after.ask('pages.read', ['p1']);
    expect(at.held.map(({ message }) => message.id)).toEqual([0, 0]);
    expect(before.load).not.toBe(after.load);

    let freshValue: unknown = 'waiting';
    void fresh.then((value) => (freshValue = value));
    // The earlier load's call is answered first: the new load doesn't take it.
    at.held[0]!.settle({ id: 'made' });
    await Promise.resolve();
    await Promise.resolve();
    expect(freshValue).toBe('waiting');
    at.held[1]!.settle({ body: 'read' });
    await expect(fresh).resolves.toEqual({ body: 'read' });
    // The earlier load is gone: nothing there takes its answer either.
    let oldSettled = false;
    void old.then(
      () => (oldSettled = true),
      () => (oldSettled = true),
    );
    await Promise.resolve();
    expect(oldSettled).toBe(false);
  });

  it('settles each call of a load with its own answer, or its refusal', async () => {
    const posted: AnswerMessage[] = [];
    const calls = frameCalls((message) => {
      void answer(
        message,
        (call) =>
          call === 'pages.trash'
            ? Promise.reject(
                Object.assign(new Error('Not allowed'), { name: 'PluginError', code: 'forbidden' }),
              )
            : Promise.resolve(call),
        (answered) => {
          posted.push(answered);
          calls.answered(answered);
        },
      );
    });
    await expect(calls.ask('pages.list', [])).resolves.toBe('pages.list');
    await expect(calls.ask('pages.trash', ['p1'])).rejects.toMatchObject({
      name: 'PluginError',
      code: 'forbidden',
      message: 'Not allowed',
    });
    expect(posted.map(({ id, load }) => [id, load])).toEqual([
      [0, calls.load],
      [1, calls.load],
    ]);
  });

  it('answers nothing that isn’t a call of a load', () => {
    const run = () => Promise.resolve(null);
    const post = () => {};
    expect(answer({ id: 0, call: 'pages.list', args: [] }, run, post)).toBeNull();
    expect(answer({ id: 0, load: 1, call: 'pages.list', args: [] }, run, post)).toBeNull();
    expect(answer({ id: '0', load: 'l', call: 'pages.list', args: [] }, run, post)).toBeNull();
  });

  it('refuses a call it can’t send, and picks a new ID for each load', async () => {
    const calls = frameCalls(() => {
      throw new DOMException('could not be cloned', 'DataCloneError');
    });
    await expect(calls.ask('pages.create', [() => {}])).rejects.toMatchObject({ code: 'invalid' });
    expect(newLoad()).toMatch(/^[0-9a-f]{32}$/);
    expect(newLoad()).not.toBe(newLoad());
  });
});
