import { describe, expect, it } from 'vite-plus/test';
import { GivenFiles } from '../src/given-files.ts';
import type { FileToAdd } from '../src/picked-files.ts';

const file = (): FileToAdd => ({
  read: async () => {
    throw new Error('Read before it was asked for');
  },
});

describe('files given to the editor’s page to add (#1891)', () => {
  it('are each asked for once, by a key no other had', () => {
    const given = new GivenFiles();
    const [one, two, three] = [file(), file(), file()];
    const keys = given.give([one, two]);
    const [later] = given.give([three]);
    expect(new Set([...keys, later]).size).toBe(3);
    expect(given.take(keys[1]!)).toBe(two);
    expect(given.take(keys[1]!)).toBeNull();
    expect(given.take(keys[0]!)).toBe(one);
    expect(given.take(later!)).toBe(three);
    expect(given.gone()).toBe(false);
  });

  it('are said to be lost where the page went before it asked for them', () => {
    const given = new GivenFiles();
    const [key] = given.give([file()]);
    expect(given.gone()).toBe(true);
    expect(given.take(key!)).toBeNull();
    expect(given.gone()).toBe(false);
  });
});
