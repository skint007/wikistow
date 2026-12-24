// The rule both apps show signed text by (#1348, #1554): a load overtaken
// by a narrowing of whom the app trusts runs again.
import { describe, expect, it } from 'vite-plus/test';
import { checkedNow, checkedUnder } from '../src/index.ts';

/** A trust store's count, and its narrowing. */
const trust = () => ({
  narrowed: 0,
  narrow() {
    this.narrowed += 1;
  },
});

describe('a load of signed text', () => {
  it('ends checked under the keys trusted as it returns', async () => {
    const store = trust();
    const began: number[] = [];
    const loaded = await checkedNow(
      () => store,
      async (trustAt) => {
        began.push(trustAt);
        // Narrowed while the first load ran, after its check.
        if (began.length === 1) store.narrow();
        return trustAt;
      },
    );
    expect(began).toEqual([0, 1]);
    expect(loaded).toBe(1);
    expect(checkedUnder(loaded, store.narrowed)).toBe(true);
    expect(checkedUnder(0, store.narrowed)).toBe(false);
  });

  it('fails as its load does, whatever trust did meanwhile', async () => {
    const store = trust();
    const busy = new Error('429');
    await expect(
      checkedNow(
        () => store,
        async () => {
          store.narrow();
          throw busy;
        },
      ),
    ).rejects.toBe(busy);
  });
});
