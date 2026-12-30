import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { PendingWork } from '../../../packages/ui/src/page/editor/pending-work';
import { beforeRead } from '../src/before-read';

/** Whether `done` settles with no timer run, as in a page Android froze. */
async function endsFrozen(done: Promise<void>): Promise<boolean> {
  let ended = false;
  void done.then(() => (ended = true));
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  return ended;
}

describe('what goes in before the app reads the editor', () => {
  // Never run unless a test says so: a frozen page's.
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it.each([false, 'pastes', true] as const)(
    'needs no timer with no work under way (%s), as in a page hidden for minutes (#1749)',
    async (settled) => {
      const leaveField = vi.fn(() => false);
      const work = new PendingWork();
      const done = beforeRead(settled, {
        leaveField,
        frames: new PendingWork(),
        pastes: work,
        all: () => work,
      });
      expect(leaveField).toHaveBeenCalledTimes(1);
      expect(await endsFrozen(done)).toBe(true);
    },
  );

  it('waits for a paste being checked, and leaves the field again after', async () => {
    const leaveField = vi.fn(() => false);
    const pastes = new PendingWork();
    let checked = () => {};
    pastes.add(new Promise<void>((resolve) => (checked = resolve)));
    const done = beforeRead('pastes', {
      leaveField,
      frames: new PendingWork(),
      pastes,
      all: () => null,
    });
    expect(await endsFrozen(done)).toBe(false);
    checked();
    await vi.runAllTimersAsync();
    await done;
    expect(leaveField).toHaveBeenCalledTimes(2);
  });

  it('waits for pastes alone, not for files being added, unless asked for all', async () => {
    const files = new PendingWork();
    files.add(new Promise(() => {}));
    const given = {
      leaveField: () => false,
      frames: new PendingWork(),
      pastes: new PendingWork(),
      all: () => files,
    };
    expect(await endsFrozen(beforeRead('pastes', given))).toBe(true);
    expect(await endsFrozen(beforeRead(true, given))).toBe(false);
  });

  it.each([false, 'pastes', true] as const)(
    'waits for what a plugin’s frame says as it is left (%s), a read asked after too',
    async (settled) => {
      const idle = new PendingWork();
      // The frame has the focus for the first read alone.
      const leaveField = vi.fn(() => false).mockReturnValueOnce(true);
      const given = { leaveField, frames: new PendingWork(), pastes: idle, all: () => idle };
      const first = beforeRead(settled, given);
      expect(await endsFrozen(first)).toBe(false);
      const second = beforeRead(settled, given);
      expect(await endsFrozen(second)).toBe(false);
      await vi.runAllTimersAsync();
      await Promise.all([first, second]);
      expect(await endsFrozen(beforeRead(settled, given))).toBe(true);
    },
  );
});
