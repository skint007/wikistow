import { describe, expect, it } from 'vite-plus/test';
import { ownPicker, watchOwnPickers } from '../src/own-pickers.ts';

describe('the app’s own pickers', () => {
  it('tells each watcher of a pick from opening until it settles, however it ends', async () => {
    const heard: string[] = [];
    const stop = watchOwnPickers(() => {
      heard.push('open');
      return () => heard.push('settled');
    });
    let finish: (value: string) => void = () => {};
    const picking = ownPicker(
      () =>
        new Promise<string>((resolve) => {
          heard.push('picker');
          finish = resolve;
        }),
    );
    expect(heard).toEqual(['open', 'picker']);
    finish('a file');
    await expect(picking).resolves.toBe('a file');
    expect(heard).toEqual(['open', 'picker', 'settled']);
    await expect(ownPicker(() => Promise.reject(new Error('refused')))).rejects.toThrow('refused');
    expect(heard).toEqual(['open', 'picker', 'settled', 'open', 'settled']);
    stop();
    await ownPicker(async () => null);
    expect(heard).toHaveLength(5);
  });
});
