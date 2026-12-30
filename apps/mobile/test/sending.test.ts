import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { BUSY_MS, SEND_AFTER_MS, sendWhileOnline, type Sending } from '../src/sending.ts';

type Sent = Awaited<ReturnType<Sending['send']>>;

/** A queue whose sends end as `ends` says, one after another, then as `'sent'`. */
function sender(...ends: (Sent | Error)[]) {
  let heard: Parameters<Sending['subscribe']>[0] = () => {};
  let askAgain = () => {};
  const send = vi.fn(async (): Promise<Sent> => {
    const end = ends.shift() ?? 'sent';
    if (end instanceof Error) throw end;
    return end;
  });
  const stop = sendWhileOnline({
    send,
    subscribe: (listener) => {
      heard = listener;
      return () => (heard = () => {});
    },
    onAskAgain: (again) => {
      askAgain = again;
      return () => (askAgain = () => {});
    },
  });
  return { send, stop, saved: () => heard({ kind: 'saved' }), askAgain: () => askAgain() };
}

const passed = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const REFUSED_WRITE = new Error('The storage refused the write');

describe('sending the changes made offline', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('sends again after a send that failed on the phone’s storage (#1739)', async () => {
    const { send } = sender(REFUSED_WRITE, REFUSED_WRITE);
    await passed(0);
    expect(send).toHaveBeenCalledTimes(1);
    await passed(BUSY_MS - 1);
    expect(send).toHaveBeenCalledTimes(1);
    await passed(1);
    expect(send).toHaveBeenCalledTimes(2);
    // Failed again, so once more; sent then, and nothing after.
    await passed(BUSY_MS);
    expect(send).toHaveBeenCalledTimes(3);
    await passed(10 * BUSY_MS);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('sends sooner than that for a change saved while the failed send ran', async () => {
    let fail = (_error: Error) => {};
    const { send, saved } = sender();
    await passed(0);
    send.mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)));
    saved();
    await passed(SEND_AFTER_MS);
    expect(send).toHaveBeenCalledTimes(2);
    saved();
    fail(REFUSED_WRITE);
    await passed(SEND_AFTER_MS);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('sends nothing more once ended, after a send that failed too', async () => {
    const { send, stop } = sender(REFUSED_WRITE);
    stop();
    await passed(10 * BUSY_MS);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('leaves a send that got no answer to the connection', async () => {
    const { send, askAgain } = sender('offline');
    await passed(10 * BUSY_MS);
    expect(send).toHaveBeenCalledTimes(1);
    askAgain();
    await passed(0);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('looks again after another sender, and once the server’s limit has passed', async () => {
    const { send } = sender('busy', { later: 5_000 });
    await passed(BUSY_MS);
    expect(send).toHaveBeenCalledTimes(2);
    await passed(4_999);
    expect(send).toHaveBeenCalledTimes(2);
    await passed(1);
    expect(send).toHaveBeenCalledTimes(3);
  });
});
