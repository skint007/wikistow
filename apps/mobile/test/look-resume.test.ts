import type { FolderId, PageId, SpaceId } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import { PickKeeper } from '../src/held-picks.ts';
import { resumeLook, type LookPlace } from '../src/look-resume.ts';
import { resumedRoutes } from '../src/screens/resumed-picks.ts';
import { editsAt } from '../src/spaces.ts';

const me = { server: 'https://wiki.test', accountId: 'me' };
const folder: LookPlace = {
  kind: 'folder-look',
  spaceId: 's' as SpaceId,
  folderId: 'f' as FolderId,
  head: 'h1',
};
const STALE = 'Someone changed this folder meanwhile';
const OFFLINE = 'Needs the connection';

/** A screen at version `head`, what it was handed, and what it said. */
function screen(head: string) {
  const state = {
    head,
    shown: true,
    used: [] as string[],
    // The version each choice was made on, as the screens stamp it.
    chosenOn: [] as string[],
    said: [] as string[],
    released: 0,
    // The server's word on the version: its head, or null for no answer.
    served: head as string | null,
    prepared: 0,
    // Holds the server's answer until `answer` is called, when set.
    holdsAnswer: false,
  };
  let answer: () => void = () => {};
  let ready: (image: string) => void = () => {};
  let refuse: (error: unknown) => void = () => {};
  const run = () =>
    resumeLook({
      place: folder,
      picture: { release: () => void (state.released += 1) },
      prepare: () =>
        new Promise<string>((resolve, reject) => {
          state.prepared += 1;
          ready = resolve;
          refuse = reject;
        }),
      problem: (place) => (place.head === state.head ? null : STALE),
      confirm: async (place) => {
        if (state.holdsAnswer) await new Promise<void>((resolve) => (answer = resolve));
        return state.served === null ? OFFLINE : state.served === place.head ? null : STALE;
      },
      use: (image, place) => {
        state.used.push(image);
        state.chosenOn.push(place.head);
      },
      say: (text) => void state.said.push(text),
      refusal: (error) => `refused: ${(error as Error).message}`,
      shown: () => state.shown,
    });
  return {
    state,
    run,
    ready: (image: string) => ready(image),
    refuse: (e: unknown) => refuse(e),
    answer: () => answer(),
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('a folder’s or space’s image across a lock', () => {
  it('is kept with the version it was picked on, and its screen opens again for it', async () => {
    const keeper = new PickKeeper();
    keeper.opened(me);
    let answer: (value: string) => void = () => {};
    const picked = keeper.pick(
      folder,
      () => new Promise<string | null>((resolve) => (answer = resolve)),
      () => {},
    );
    keeper.closed();
    answer('photo');
    expect(await picked).toBeNull();
    keeper.opened(me);
    const waiting = keeper.waiting();
    expect(waiting?.place).toEqual(folder);
    expect(resumedRoutes(waiting!.place, waiting!.id)).toEqual([
      { name: 'FolderLook', params: { spaceId: 's', folderId: 'f', resumed: waiting!.id } },
    ]);
    expect(
      resumedRoutes({ kind: 'space-look', spaceId: 's' as SpaceId, head: 'h1' }, 'pick-9'),
    ).toEqual([{ name: 'SpaceLook', params: { spaceId: 's', resumed: 'pick-9' } }]);
  });

  it('files for a page open the editor of its draft again', () => {
    const page = { spaceId: 's' as SpaceId, pageId: 'p' as PageId };
    expect(resumedRoutes({ kind: 'files', ...page }, 'pick-3')).toEqual([
      { name: 'Page', params: { ...page, title: '', emoji: null, view: 'draft' } },
      { name: 'Edit', params: { ...page, resumed: 'pick-3' } },
    ]);
  });

  it('is offered once ready while the version it was picked on stands', async () => {
    const { state, run, ready } = screen('h1');
    const done = run();
    await settle();
    expect(state.used).toEqual([]);
    ready('icon');
    await done;
    expect(state.used).toEqual(['icon']);
    expect(state.chosenOn).toEqual(['h1']);
    expect(state.said).toEqual([]);
    expect(state.released).toBe(1);
  });

  it('is chosen on the version it was picked on, when the one shown moves on before the server answers', async () => {
    const { state, run, ready, answer } = screen('h1');
    state.holdsAnswer = true;
    const done = run();
    await settle();
    ready('icon');
    await settle();
    // The tree shown reloads to a later version while the server's answer, still h1, is on its way.
    state.head = 'h2';
    answer();
    await done;
    expect(state.used).toEqual(['icon']);
    expect(state.chosenOn).toEqual(['h1']);
    // So the screens' stale check drops it against the version shown, and Save never takes it.
    expect(state.chosenOn.map((head) => editsAt({ head }, state.head))).toEqual([
      { edits: null, dropped: true },
    ]);
  });

  it('is dropped, saying so, when the version changed while the vault was locked', async () => {
    const { state, run } = screen('h2');
    await run();
    expect(state.used).toEqual([]);
    expect(state.said).toEqual([STALE]);
    expect(state.released).toBe(1);
  });

  it('is dropped, saying so, when the version changed while it was made ready', async () => {
    const { state, run, ready } = screen('h1');
    const done = run();
    await settle();
    state.head = 'h2';
    ready('icon');
    await done;
    expect(state.used).toEqual([]);
    expect(state.said).toEqual([STALE]);
    expect(state.released).toBe(1);
  });

  it('is dropped, saying so, when the server has a later version than the tree shown', async () => {
    const { state, run, ready } = screen('h1');
    const done = run();
    await settle();
    // Changed while it was made ready, the tree shown not reloaded yet.
    state.served = 'h2';
    ready('icon');
    await done;
    expect(state.used).toEqual([]);
    expect(state.said).toEqual([STALE]);
    expect(state.released).toBe(1);
  });

  it('isn’t offered without the server’s word, as offline with a tree kept from before', async () => {
    const { state, run, ready } = screen('h1');
    state.served = null;
    const done = run();
    await settle();
    ready('icon');
    await done;
    expect(state.used).toEqual([]);
    expect(state.said).toEqual([OFFLINE]);
    expect(state.released).toBe(1);
  });

  it('comes to nothing once its screen went, as with a second lock', async () => {
    const { state, run, ready, refuse } = screen('h1');
    let done = run();
    await settle();
    state.shown = false;
    ready('icon');
    await done;
    done = run();
    await settle();
    refuse(new Error('too big'));
    await done;
    expect(state.used).toEqual([]);
    expect(state.said).toEqual([]);
    expect(state.released).toBe(2);
  });

  it('says why a photo that can’t be made ready isn’t used', async () => {
    const { state, run, refuse } = screen('h1');
    const done = run();
    await settle();
    refuse(new Error('too big'));
    await done;
    expect(state.used).toEqual([]);
    expect(state.said).toEqual(['refused: too big']);
    expect(state.released).toBe(1);
  });
});
