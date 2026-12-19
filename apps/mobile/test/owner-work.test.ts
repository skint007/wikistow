import type { groupOperations, rotatedShareOperations } from '@wikistow/client';
import { followsNow, leftToFinish } from '@wikistow/client/sharing-model';
import { describe, expect, it } from 'vite-plus/test';
import {
  finishingLabel,
  finishingRotations,
  nextFollow,
  shortName,
  waitingShareLine,
  workList,
} from '../src/owner-work.ts';
import type { Tree } from '../src/pages.ts';
import { wordsFor } from '../src/words.ts';

const words = wordsFor('en');
// Names are set apart from the sentence around them (`named`).
const plain = (text: string) => text.replace(/[⁦-⁩]/g, '');

describe('the owner work card', () => {
  it('lists what a space waits on after its name, as the web does', () => {
    expect(workList(words.ownerWork, ['confirm-owner', 'give-access'])).toBe(
      ': confirm who made you an owner, people wait for their keys.',
    );
  });

  it('counts the folders left to finish, and nothing while unknown', () => {
    const finishing = [
      { spaceId: 's1', rotations: [{}, {}], failed: [{ shareId: null }] },
      { spaceId: 's2', rotations: [], failed: [] },
    ] as unknown as rotatedShareOperations.Finishing[];
    expect(leftToFinish(undefined)).toBeNull();
    expect(leftToFinish(finishing)).toBe(3);
    expect(finishingRotations(finishing)).toHaveLength(2);
  });

  it('keeps the follows as one string, whatever their order', () => {
    const follow = (id: string, hash: string, seen = false) =>
      ({ from: { identity: { id } }, to: { keyHash: hash }, seen }) as never;
    expect(followsNow([follow('b', 'k2'), follow('a', 'k1')])).toBe(
      followsNow([follow('a', 'k1', true), follow('b', 'k2')]),
    );
    expect(followsNow([follow('a', 'k1')])).not.toBe(followsNow([follow('a', 'k2')]));
  });
});

describe('Give access', () => {
  const tree = {
    space: null,
    folders: [{ id: 'f1', metadata: { opened: { kind: 'current', metadata: { name: 'Notes' } } } }],
    shares: [{ shareId: 'sh1', rootId: 'f1' }],
  } as unknown as Tree;
  const share = (role: 'reader' | 'editor', holds: 'reader' | 'editor' | null) =>
    ({
      shareId: 'sh1',
      role,
      canPublish: false,
      holds: holds && { role: holds, keyVersion: 1 },
    }) as unknown as groupOperations.Waiting['shares'][number];

  it('names each folder someone waits in, with the access they get', () => {
    expect(plain(waitingShareLine(words, tree, share('editor', null), 'Editor'))).toBe(
      'Notes: Editor',
    );
  });

  it('says where they hold only a reader’s keys so far', () => {
    expect(plain(waitingShareLine(words, tree, share('editor', 'reader'), 'Editor'))).toBe(
      'Notes: Editor, has the reader’s keys',
    );
  });
});

describe('finishing a rotation', () => {
  it('names each folder by its space', () => {
    expect(finishingLabel(words.ownerWork, 'Home', 'Notes')).toBe('Home: Notes');
  });
});

describe('the notice of keys replaced', () => {
  const follow = (id: string, hash: string, seen = false) =>
    ({ from: { identity: { id } }, to: { keyHash: hash }, seen }) as never;
  const sam = follow('sam', 'k2');
  const ash = follow('ash', 'k3', true);

  it('shows the first follow nobody has seen', () => {
    expect(nextFollow([ash, sam], null, new Set())).toBe(sam);
    expect(nextFollow([ash], null, new Set())).toBeNull();
    expect(nextFollow(undefined, null, new Set())).toBeNull();
  });

  it('leaves one put away in this session until asked for again', () => {
    expect(nextFollow([sam], null, new Set(['sam k2']))).toBeNull();
    expect(nextFollow([sam], 'sam', new Set(['sam k2']))).toBe(sam);
    // Seen already, it still shows when asked for.
    expect(nextFollow([ash, sam], 'ash', new Set())).toBe(ash);
  });
});

describe('the banner’s name', () => {
  it('cuts a long name inside its marks, and leaves a short one', () => {
    const long = `⁨${'x'.repeat(60)}⁩`;
    expect(shortName(long)).toBe(`⁨${'x'.repeat(40)}…⁩`);
    expect(shortName('⁨Sam⁩')).toBe('⁨Sam⁩');
  });
});
