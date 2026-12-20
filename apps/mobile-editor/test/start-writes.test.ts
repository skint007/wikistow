import { describe, expect, it, vi } from 'vite-plus/test';
import { isWrite, startIds, startWrites } from '../src/plugins/start-writes';

/** A call that settles with its name, and the order the calls went in. */
function calls() {
  const went: string[] = [];
  return { went, go: (name: string) => () => (went.push(name), Promise.resolve(name)) };
}

describe('the writes a plugin makes as it starts (#1469)', () => {
  it('names page writes and settings changes, and no read', () => {
    for (const call of ['pages.create', 'pages.saveDraft', 'pages.trash', 'settings.update'])
      expect(isWrite(call)).toBe(true);
    for (const call of ['pages.read', 'pages.list', 'pages.query', 'settings.get'])
      expect(isWrite(call)).toBe(false);
  });

  it('are refused in a view’s frame, which reads as ever', async () => {
    const { went, go } = calls();
    const writes = startWrites(null);
    await expect(writes('pages.create', go('pages.create'))).rejects.toMatchObject({
      name: 'PluginError',
      code: 'unsupported',
    });
    await expect(writes('settings.set', go('settings.set'))).rejects.toMatchObject({
      code: 'unsupported',
    });
    expect(await writes('pages.list', go('pages.list'))).toBe('pages.list');
    expect(went).toEqual(['pages.list']);
  });

  it('are made by the start the app says makes them, asked once, in the order asked', async () => {
    const { went, go } = calls();
    let answer!: (made: boolean) => void;
    const claim = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)));
    const writes = startWrites(claim);
    // A read before any write isn't held up.
    expect(await writes('pages.list', go('list'))).toBe('list');
    const made = writes('pages.create', go('create'));
    const after = writes('pages.read', go('read'));
    const again = writes('settings.update', go('update'));
    await Promise.resolve();
    // Nothing after the first write goes before the app answers.
    expect(went).toEqual(['list']);
    answer(true);
    expect(await Promise.all([made, after, again])).toEqual(['create', 'read', 'update']);
    expect(went).toEqual(['list', 'create', 'read', 'update']);
    expect(claim).toHaveBeenCalledOnce();
  });

  it('are refused in any other start, which still reads', async () => {
    const { went, go } = calls();
    const claim = vi.fn(async () => false);
    const writes = startWrites(claim);
    await expect(writes('pages.create', go('create'))).rejects.toMatchObject({
      code: 'unsupported',
    });
    expect(await writes('pages.read', go('read'))).toBe('read');
    await expect(writes('pages.saveDraft', go('save'))).rejects.toMatchObject({
      code: 'unsupported',
    });
    expect(went).toEqual(['read']);
    expect(claim).toHaveBeenCalledOnce();
  });

  it('take the app’s refusal of the ask, as one turned off meanwhile, as their own', async () => {
    const { went, go } = calls();
    const refused = Object.assign(new Error('The plugin was turned off'), { code: 'unloaded' });
    const writes = startWrites(() => Promise.reject(refused));
    await expect(writes('pages.create', go('create'))).rejects.toBe(refused);
    expect(await writes('pages.read', go('read'))).toBe('read');
    // Anything other than true makes nothing.
    const odd = startWrites(() => Promise.resolve('yes' as unknown as boolean));
    await expect(odd('pages.create', go('create'))).rejects.toMatchObject({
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
