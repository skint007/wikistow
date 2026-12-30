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
  return {
    send,
    stop,
    saved: () => heard({ kind: 'saved' }),
    changed: () => heard({ kind: 'changed' }),
    putBack: () => heard({ kind: 'changed', putBack: true }),
    askAgain: () => askAgain(),
  };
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

  // The queue ends a send so when a read of the phone's storage failed for a
  // moment, or a request got no answer, while the app stayed online.
  it('sends again after a send that ended as offline while the app is online (#1739)', async () => {
    const { send } = sender('offline');
    await passed(BUSY_MS - 1);
    expect(send).toHaveBeenCalledTimes(1);
    await passed(1);
    expect(send).toHaveBeenCalledTimes(2);
    await passed(10 * BUSY_MS);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('sends nothing once the app went offline, which ends it, and sooner when the server is asked again', async () => {
    const { send, stop, askAgain } = sender('offline', 'offline');
    await passed(0);
    askAgain();
    await passed(0);
    expect(send).toHaveBeenCalledTimes(2);
    stop();
    await passed(10 * BUSY_MS);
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

  // As a proxy's error does, which leaves the app online.
  it('waits as long after a send that put a publish back, unanswered (#1856)', async () => {
    const { send, putBack, changed } = sender();
    await passed(0);
    send.mockImplementation(async () => {
      putBack();
      return 'offline';
    });
    changed();
    await passed(SEND_AFTER_MS);
    expect(send).toHaveBeenCalledTimes(2);
    await passed(BUSY_MS - 1);
    expect(send).toHaveBeenCalledTimes(2);
    await passed(1);
    expect(send).toHaveBeenCalledTimes(3);
    // A change the person makes meanwhile goes as soon as any other.
    changed();
    await passed(SEND_AFTER_MS);
    expect(send).toHaveBeenCalledTimes(4);
  });
});
