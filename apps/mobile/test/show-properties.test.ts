import { describe, expect, it } from 'vite-plus/test';
import { fileName } from '../src/reader.ts';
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
    for (const fail of writes) fail();
    await Promise.all([on, off]);
    expect(shown.get()).toBe(false);
  });
});

describe('a file’s name on the phone', () => {
  it('holds no folder, starts with no dot, and keeps its end', () => {
    expect(fileName('../notes/plan.pdf')).toBe('__notes_plan.pdf');
    expect(fileName('a\u0000b:c.txt')).toBe('a_b_c.txt');
    expect(fileName('   ')).toBe('file');
    expect(fileName('  .. ')).toBe('file');
    expect(fileName('\uD800.pdf')).toBe('\uFFFD.pdf');
    expect(fileName(`${'x'.repeat(200)}.pdf`)).toHaveLength(120);
    expect(fileName(`${'x'.repeat(200)}.pdf`).endsWith('.pdf')).toBe(true);
    // Counted in bytes, as the phone's files are named.
    const wide = fileName(`${'計'.repeat(100)}.pdf`);
    expect(new TextEncoder().encode(wide).length).toBeLessThanOrEqual(120);
    expect(wide.endsWith('計.pdf')).toBe(true);
  });
});
