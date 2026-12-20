import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { READ_AGAIN_MS, RecordReads } from '../src/record-reads.ts';

// Reading the contacts record again as the server says it changed (#1442).

class Invalid extends Error {}
class SignedOut extends Error {}

function reads(read: () => Promise<unknown>) {
  const on = { failed: vi.fn(), signedOut: vi.fn() };
  const stop = new AbortController();
  const reader = new RecordReads(
    read,
    {
      failed: (error) => error instanceof Invalid,
      signedOut: (error) => error instanceof SignedOut,
    },
    on,
    stop.signal,
  );
  return { reader, on, stop };
}

describe('reading the record again', () => {
  afterEach(() => void vi.useRealTimers());

  it('reads once more for what is heard during a read, never two at once', async () => {
    let running = 0;
    let most = 0;
    let count = 0;
    const gates: (() => void)[] = [];
    const { reader } = reads(async () => {
      count += 1;
      running += 1;
      most = Math.max(most, running);
      await new Promise<void>((resolve) => gates.push(resolve));
      running -= 1;
    });
    reader.heard();
    reader.heard();
    reader.heard();
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    gates.shift()!();
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    gates.shift()!();
    await vi.waitFor(() => expect(running).toBe(0));
    expect(count).toBe(2);
    expect(most).toBe(1);
  });

  it('tries a read the server refused again after a pause, longer each time', async () => {
    vi.useFakeTimers();
    let tries = 0;
    const { reader, on } = reads(async () => {
      tries += 1;
      if (tries < 3) throw new Error('429');
    });
    reader.heard();
    await vi.advanceTimersByTimeAsync(0);
    expect(tries).toBe(1);
    await vi.advanceTimersByTimeAsync(READ_AGAIN_MS);
    expect(tries).toBe(2);
    await vi.advanceTimersByTimeAsync(READ_AGAIN_MS);
    expect(tries).toBe(2);
    await vi.advanceTimersByTimeAsync(READ_AGAIN_MS);
    expect(tries).toBe(3);
    await vi.advanceTimersByTimeAsync(READ_AGAIN_MS * 10);
    expect(tries).toBe(3);
    expect(on.failed).not.toHaveBeenCalled();
  });

  it('stops on a record that fails its checks, or a session that is over', async () => {
    const invalid = reads(() => Promise.reject(new Invalid()));
    invalid.reader.heard();
    await vi.waitFor(() => expect(invalid.on.failed).toHaveBeenCalledTimes(1));
    invalid.reader.heard();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(invalid.on.failed).toHaveBeenCalledTimes(1);
    const over = reads(() => Promise.reject(new SignedOut()));
    over.reader.heard();
    await vi.waitFor(() => expect(over.on.signedOut).toHaveBeenCalledTimes(1));
    expect(over.on.failed).not.toHaveBeenCalled();
  });

  it('stops trying once its signal aborts', async () => {
    vi.useFakeTimers();
    let tries = 0;
    const { reader, stop } = reads(async () => {
      tries += 1;
      throw new Error('offline');
    });
    reader.heard();
    await vi.advanceTimersByTimeAsync(0);
    stop.abort();
    await vi.advanceTimersByTimeAsync(READ_AGAIN_MS * 20);
    expect(tries).toBe(1);
  });
});
