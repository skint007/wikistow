import { describe, expect, it } from 'vite-plus/test';
import { sendLaterDeadline } from '../src/index.ts';

describe('a send-later deadline (#1111, #1163)', () => {
  it('waits what is left of it, and at least the wait asked for', () => {
    let now = 1_000_000;
    const deadline = sendLaterDeadline(() => now);
    expect(deadline.wait(2_000)).toBe(2_000);
    deadline.set(60_000);
    now += 10_000;
    expect(deadline.wait(2_000)).toBe(50_000);
    now += 59_000;
    expect(deadline.wait(2_000)).toBe(2_000);
  });

  it('never waits longer than it was set for, the clock set back an hour meanwhile', () => {
    let now = 1_000_000_000;
    const deadline = sendLaterDeadline(() => now);
    deadline.set(60_000);
    now += 10_000;
    now -= 60 * 60 * 1000;
    expect(deadline.wait(2_000)).toBe(2_000);
    // Dropped for good: a wait timed after, the clock back where it was, waits no more either.
    now += 60 * 60 * 1000;
    expect(deadline.wait(2_000)).toBe(2_000);
  });

  it('waits no more once cleared, as the send it waited for runs', () => {
    let now = 1_000_000;
    const deadline = sendLaterDeadline(() => now);
    deadline.set(60_000);
    deadline.clear();
    expect(deadline.wait(2_000)).toBe(2_000);
    now += 1;
    deadline.set(30_000);
    expect(deadline.wait(2_000)).toBe(30_000);
  });
});
