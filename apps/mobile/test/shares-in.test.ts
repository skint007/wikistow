import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import type { Shared } from '../modules/wikistow-share';

const waiting: Shared[] = [];
const dropped: string[] = [];
vi.mock('../modules/wikistow-share', () => ({
  takeShared: async () => waiting.shift() ?? null,
  dropShared: (path: string) => void dropped.push(path),
  clearShared: () => void waiting.splice(0),
}));

const { forgetShares, heldShare, letGo, nextShare, savingTo, stillHeld } =
  await import('../src/shares-in.ts');

const PAT = 'first';
const SAM = '0123456789abcdef';
const share = (text: string): Shared => ({
  text,
  subject: null,
  files: [{ path: `/${text}`, name: text, mediaType: 'text/plain', size: 1 }],
  refused: 0,
});
const next = (slot: string) =>
  nextShare(
    slot,
    () => ({}) as never,
    () => {},
  );

beforeEach(() => {
  forgetShares(PAT, { all: true });
  dropped.length = 0;
});

describe('what other apps share, with several accounts (#1866)', () => {
  it('goes to whichever account is open, until one begins to save it', async () => {
    waiting.push(share('seeds'));
    const taken = await next(PAT);
    expect(taken?.shared.text).toBe('seeds');
    // Locked, and Sam's opened instead: nothing of it is in Pat's.
    expect(heldShare(SAM)).toBe(taken);
  });

  it('stays with the account it is being saved to, for no other to see or go on with', async () => {
    waiting.push(share('seeds'), share('bulbs'));
    const seeds = await next(PAT);
    if (!seeds) throw new Error('No share');
    await savingTo(seeds, PAT, async () => {
      seeds.progress.sent = true;
    });
    // Sam's open: the next one waiting, never the one begun in Pat's.
    expect(heldShare(SAM)).toBeNull();
    expect((await next(SAM))?.shared.text).toBe('bulbs');
    let ran = false;
    expect(await savingTo(seeds, SAM, async () => (ran = true))).toBe('gone');
    expect(ran).toBe(false);
    // Back in Pat's, its own comes first.
    expect(heldShare(PAT)).toBe(seeds);
  });

  it('is any account’s again when a save ended before anything was sent', async () => {
    waiting.push(share('seeds'));
    const seeds = await next(PAT);
    if (!seeds) throw new Error('No share');
    await savingTo(seeds, PAT, async () => {
      expect(heldShare(SAM)).toBeNull();
    });
    expect(heldShare(SAM)).toBe(seeds);
  });

  it('goes with the account it was being saved to, and the rest once no account is left', async () => {
    waiting.push(share('seeds'), share('bulbs'), share('soil'));
    const seeds = await next(PAT);
    if (!seeds) throw new Error('No share');
    await savingTo(seeds, PAT, async () => {
      seeds.progress.sent = true;
    });
    const bulbs = await next(SAM);
    forgetShares(PAT, { all: false });
    expect(stillHeld(seeds)).toBe(false);
    expect(dropped).toEqual(['/seeds']);
    expect(heldShare(SAM)).toBe(bulbs);
    forgetShares(SAM, { all: true });
    expect(heldShare(SAM)).toBeNull();
    expect(await next(SAM)).toBeNull();
  });

  it('shows the next once one is done', async () => {
    waiting.push(share('seeds'), share('bulbs'));
    const seeds = await next(PAT);
    if (!seeds) throw new Error('No share');
    letGo(seeds);
    expect((await next(PAT))?.shared.text).toBe('bulbs');
  });
});
