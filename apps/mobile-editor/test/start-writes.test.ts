import { describe, expect, it, vi } from 'vite-plus/test';
import { isWrite, startIds, startWrites } from '../src/plugins/start-writes';

/** A call that settles with its name, and the order the calls went in. */
function calls() {
  const went: string[] = [];
  return { went, go: (name: string) => () => (went.push(name), Promise.resolve(name)) };
}

/** A claim the test answers, by the start that asked. */
function claims() {
  const asked: string[] = [];
  const answers: ((made: boolean) => void)[] = [];
  const claim = (start: string) => {
    asked.push(start);
    return new Promise<boolean>((resolve) => answers.push(resolve));
  };
  let next = 0;
  const ids = () => `start-${(next += 1)}`;
  return { asked, answers, claim, ids };
}

const HOME = true;
const VIEW = false;

describe('the writes a plugin makes as it starts (#1469)', () => {
  it('names page writes and settings changes, and no read', () => {
    for (const call of ['pages.create', 'pages.saveDraft', 'pages.trash', 'settings.update'])
      expect(isWrite(call)).toBe(true);
    for (const call of ['pages.read', 'pages.list', 'pages.query', 'settings.get'])
      expect(isWrite(call)).toBe(false);
  });

  it('are refused in a view’s frame, which never asks, and reads as ever', async () => {
    const { went, go } = calls();
    const claim = vi.fn(async () => true);
    const writes = startWrites(claim, startIds());
    await expect(writes.call('pages.create', VIEW, true, go('create'))).rejects.toMatchObject({
      name: 'PluginError',
      code: 'unsupported',
    });
    await expect(writes.call('settings.set', VIEW, true, go('set'))).rejects.toMatchObject({
      code: 'unsupported',
    });
    expect(await writes.call('pages.list', VIEW, true, go('list'))).toBe('list');
    // After its start, a view's write (its setter's, a tap's) is made.
    expect(await writes.call('settings.set', VIEW, false, go('tap'))).toBe('tap');
    expect(went).toEqual(['list', 'tap']);
    expect(claim).not.toHaveBeenCalled();
  });

  it('are made by the home start the app says makes them, asked once, in the order asked', async () => {
    const { went, go } = calls();
    const { asked, answers, claim, ids } = claims();
    const writes = startWrites(claim, ids);
    // A read before any write isn't held up.
    expect(await writes.call('pages.list', HOME, true, go('list'))).toBe('list');
    const made = writes.call('pages.create', HOME, true, go('create'));
    const after = writes.call('pages.read', HOME, true, go('read'));
    const again = writes.call('settings.update', HOME, true, go('update'));
    await Promise.resolve();
    expect(went).toEqual(['list']);
    answers[0]!(true);
    expect(await Promise.all([made, after, again])).toEqual(['create', 'read', 'update']);
    expect(went).toEqual(['list', 'create', 'read', 'update']);
    expect(asked).toEqual(['start-1']);
  });

  it('are refused in any other start, which still reads', async () => {
    const { went, go } = calls();
    const writes = startWrites(async () => false, startIds());
    await expect(writes.call('pages.create', HOME, true, go('create'))).rejects.toMatchObject({
      code: 'unsupported',
    });
    expect(await writes.call('pages.read', HOME, true, go('read'))).toBe('read');
    await expect(writes.call('pages.saveDraft', HOME, true, go('save'))).rejects.toMatchObject({
      code: 'unsupported',
    });
    // Its command's writes, after its start, are made.
    expect(await writes.call('pages.saveDraft', HOME, false, go('command'))).toBe('command');
    expect(went).toEqual(['read', 'command']);
  });

  it('send nothing of any frame’s before a claim asked is answered: a view’s tap, a command', async () => {
    const { went, go } = calls();
    const { answers, claim, ids } = claims();
    const writes = startWrites(claim, ids);
    const atStart = writes.call('settings.update', HOME, true, go('default'));
    // Its start ended; the person taps a view's toggle, and runs its command.
    const tap = writes.call('settings.update', VIEW, false, go('tap'));
    const command = writes.call('pages.saveDraft', HOME, false, go('command'));
    await Promise.resolve();
    expect(went).toEqual([]);
    answers[0]!(true);
    expect(await Promise.all([atStart, tap, command])).toEqual(['default', 'tap', 'command']);
    expect(went).toEqual(['default', 'tap', 'command']);
  });

  it('ask again for a home started afresh, after the claim before', async () => {
    const { went, go } = calls();
    const { asked, answers, claim, ids } = claims();
    const writes = startWrites(claim, ids);
    const first = writes.call('pages.create', HOME, true, go('first'));
    // Reloaded before the app answered: another start.
    writes.restart();
    const second = writes.call('pages.create', HOME, true, go('second'));
    await Promise.resolve();
    expect(asked).toEqual(['start-1']);
    answers[0]!(true);
    expect(await first).toBe('first');
    await vi.waitFor(() => expect(asked).toEqual(['start-1', 'start-2']));
    answers[1]!(false);
    await expect(second).rejects.toMatchObject({ code: 'unsupported' });
    expect(went).toEqual(['first']);
  });

  it('take the app’s refusal of the ask, as one turned off meanwhile, as not made', async () => {
    const { went, go } = calls();
    const refused = Object.assign(new Error('The plugin was turned off'), { code: 'unloaded' });
    const writes = startWrites(() => Promise.reject(refused), startIds());
    await expect(writes.call('pages.create', HOME, true, go('create'))).rejects.toBe(refused);
    expect(await writes.call('pages.read', HOME, true, go('read'))).toBe('read');
    // Anything other than true makes nothing.
    const odd = startWrites(() => Promise.resolve('yes' as unknown as boolean), startIds());
    await expect(odd.call('pages.create', HOME, true, go('create'))).rejects.toMatchObject({
      code: 'unsupported',
    });
    expect(went).toEqual(['read']);
  });

  it('are told apart by start, each document’s own', () => {
    const one = startIds();
    const other = startIds();
    const ids = [one(), one(), other()];
    expect(new Set(ids).size).toBe(3);
    expect(ids[0]!.split('-')[0]).toBe(ids[1]!.split('-')[0]);
    expect(ids[0]!.split('-')[0]).not.toBe(ids[2]!.split('-')[0]);
  });
});
