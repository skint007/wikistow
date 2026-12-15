import { describe, expect, it } from 'vite-plus/test';
import { ShowProperties } from '../src/show-properties.ts';

describe('Show properties', () => {
  it('starts off, reads what the phone kept, and keeps what is chosen', async () => {
    let kept: string | null = '1';
    const store = { read: async () => kept, write: async (text: string) => void (kept = text) };
    const shown = new ShowProperties(store);
    expect(shown.get()).toBe(false);
    await shown.read;
    expect(shown.get()).toBe(true);
    let heard = 0;
    shown.subscribe(() => (heard += 1));
    await shown.choose(false);
    expect([shown.get(), kept, heard]).toEqual([false, '0', 1]);
  });

  it('puts the choice back when it can’t be kept, and isn’t undone by a slow read', async () => {
    let answer: (text: string | null) => void = () => {};
    const store = {
      read: () => new Promise<string | null>((resolve) => (answer = resolve)),
      write: async () => {
        throw new Error('full');
      },
    };
    const shown = new ShowProperties(store);
    await expect(shown.choose(true)).rejects.toThrow('full');
    expect(shown.get()).toBe(false);
    answer('1');
    await shown.read;
    expect(shown.get()).toBe(false);
  });

  it('goes back to what the phone kept when choices made one after another can’t be kept', async () => {
    const writes: (() => void)[] = [];
    const store = {
      read: async () => null,
      write: () => new Promise<void>((_, reject) => writes.push(() => reject(new Error('full')))),
    };
    const shown = new ShowProperties(store);
    await shown.read;
    const on = shown.choose(true).catch(() => {});
    const off = shown.choose(false).catch(() => {});
    // One at a time: each fails as it comes.
    for (let at = 0; at < 2; at += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      writes.shift()?.();
    }
    await Promise.all([on, off]);
    expect(shown.get()).toBe(false);
  });

  it('keeps the newest choice shown when an older one alone can’t be kept', async () => {
    let kept: string | null = null;
    let first = true;
    const store = {
      read: async () => null,
      write: async (text: string) => {
        if (first) {
          first = false;
          throw new Error('full');
        }
        kept = text;
      },
    };
    const shown = new ShowProperties(store);
    await shown.read;
    await Promise.all([true, false, true].map((on) => shown.choose(on).catch(() => {})));
    expect([shown.get(), kept]).toEqual([true, '1']);
  });
});
