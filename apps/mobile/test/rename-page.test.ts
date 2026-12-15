import { ApiError } from '@wikistow/client/api';
import { describe, expect, it } from 'vite-plus/test';
import { renameHere, RenameUncertain, type RenameHere } from '../src/rename-page.ts';

class SendsFirst extends Error {}

/** A rename's sides, each noting it ran; `online` and `onDevice` as given. */
function sides(given: Partial<RenameHere> = {}) {
  const ran: string[] = [];
  const here: RenameHere = {
    live: () => true,
    waiting: async () => false,
    sendsFirst: () => new SendsFirst(),
    online: async () => {
      ran.push('online');
      return { outcome: 'published' };
    },
    onDevice: async () => {
      ran.push('device');
      return { outcome: 'waiting', why: null };
    },
    ...given,
  };
  return { here, ran };
}

describe('renaming a page on the phone', () => {
  it('renames on this phone offline', async () => {
    const { here, ran } = sides({ live: () => false });
    expect(await renameHere(here)).toEqual({ outcome: 'waiting', why: null });
    expect(ran).toEqual(['device']);
  });

  it('renames on the server online', async () => {
    const { here, ran } = sides();
    expect(await renameHere(here)).toEqual({ outcome: 'published' });
    expect(ran).toEqual(['online']);
  });

  it('lets a change of the page waiting here go first', async () => {
    const { here } = sides({ waiting: async () => true });
    await expect(renameHere(here)).rejects.toBeInstanceOf(SendsFirst);
  });

  it('renames on this phone when the server answers nothing before anything was sent', async () => {
    const { here, ran } = sides({
      online: async () => {
        throw new ApiError(0, 'network', 'No answer');
      },
    });
    expect(await renameHere(here)).toEqual({ outcome: 'waiting', why: null });
    expect(ran).toEqual(['device']);
  });

  it('says the title may be in the draft when it fails after sending', async () => {
    const { here, ran } = sides({
      online: async (wrote) => {
        wrote();
        throw new ApiError(0, 'network', 'No answer');
      },
    });
    await expect(renameHere(here)).rejects.toBeInstanceOf(RenameUncertain);
    expect(ran).toEqual([]);
  });

  it("says someone's save meanwhile as it is, after sending too", async () => {
    const { here } = sides({
      online: async (wrote) => {
        wrote();
        throw new ApiError(409, 'stale-head', 'Moved on');
      },
    });
    await expect(renameHere(here)).rejects.toMatchObject({ code: 'stale-head' });
  });
});
