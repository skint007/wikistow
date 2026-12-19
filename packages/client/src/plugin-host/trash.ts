// `host.pages.trash` (#404) as every app answers it (#1270): only a space's
// owners delete there, the person is asked once for all the pages, and
// each goes as the app's own Delete takes it, one at a time at the pace of
// every batch. What differs between apps is given (`TrashPorts`): their
// lists, their prompt, their page writer, and what they show after.
import type { PageId, SpaceId } from '@wikistow/contracts';
import { PluginError, type PageRef } from '@wikistow/plugin-sdk';
import { linkablePages } from '../links.ts';
import { patient } from '../operations/patience.ts';
import type { ClientContext } from '../operations/session.ts';
import type * as spaceOperations from '../operations/spaces.ts';
import { batchTurn, waitingHere, type Caller } from './pages.ts';

type Tree = Awaited<ReturnType<typeof spaceOperations.loadTree>>;

/** A page asked to go, as the prompt names it: its title and the folders it is in. */
export type TrashNamed = {
  spaceId: SpaceId;
  pageId: PageId;
  title: string | null;
  folders: readonly string[];
};

/** What the person is asked: the plugin's name, and each page. */
export type TrashAsked = {
  plugin: string;
  pages: readonly { title: string | null; folders: readonly string[] }[];
};

/** What an app gives the trash. */
export type TrashPorts = {
  /** The person's spaces, with their role in each, as the app lists them. */
  spaces: () => Promise<readonly { id: string; role: string }[]>;
  /**
   * Whether the person has confirmed who added them as an owner of the
   * space (`adderToConfirm`), as the app's own Delete asks: `checking`
   * while the server doesn't answer, which lets it go on, as offline.
   */
  adder: (spaceId: SpaceId) => Promise<'owner' | 'unconfirmed' | 'checking'>;
  /** A space's tree as the app shows it, which names each page. */
  tree: (spaceId: SpaceId) => Promise<Tree>;
  /** Ask the person, once for all the pages: true if they agree. Given up as `signal` aborts. */
  ask: (asked: TrashAsked, signal: AbortSignal) => Promise<boolean>;
  /** Save what is typed in `page`, if the app's editor has it open: it goes as its draft. */
  flush: (page: PageRef) => Promise<void>;
  /**
   * Delete `page` as the app's own Delete does (`PageWriter.deleteNode`):
   * `trashed` once in the trash, anything else once it waits on this
   * device to go.
   */
  remove: (ctx: ClientContext, page: TrashNamed) => Promise<string>;
  /** `page` went, or waits to: an app showing it leaves it, so nothing is typed into it. */
  went: (page: TrashNamed) => void;
};

/** How it went, for what an app shows after, whether or not it all went. */
export type TrashDone = {
  spaceIds: readonly SpaceId[];
  named: readonly TrashNamed[];
  /** Those in the trash now, which Undo restores. */
  trashed: readonly PageId[];
  /** How many wait on this device, to go once back online. */
  waiting: number;
};

/**
 * Move `pages` to the trash for `caller` once the person agrees, asked once
 * for them all: true once they are in it (or wait to go), false if they
 * said no. Refused before anything is asked where the person doesn't own
 * the space, has yet to confirm who added them as an owner, for an ID that
 * isn't a page there, or for a page with changes waiting on this device.
 * `mayStill` checks the plugin's access again before each goes. `after`
 * hears how it went once anything was tried, even when a page failed: the
 * plugin is then told how many went first.
 */
export async function trashFor(
  caller: Pick<Caller, 'name' | 'signal' | 'live'>,
  ctx: ClientContext,
  pages: readonly { spaceId: SpaceId; pageId: PageId }[],
  mayStill: (page: { spaceId: SpaceId; pageId: PageId }) => Promise<void>,
  ports: TrashPorts,
  after: (done: TrashDone) => void,
  failure: (error: unknown) => PluginError,
): Promise<boolean> {
  const spaceIds = [...new Set(pages.map(({ spaceId }) => spaceId))];
  const spaces = await ports.spaces();
  if (!spaceIds.every((id) => spaces.find((space) => space.id === id)?.role === 'owner'))
    throw new PluginError('forbidden', 'Only a space’s owners move its pages to the trash');
  for (const spaceId of spaceIds) {
    if ((await ports.adder(spaceId)) === 'unconfirmed')
      throw new PluginError(
        'forbidden',
        'The person has yet to confirm who added them as an owner of that space',
      );
  }
  const titles = new Map<string, { title: string | null; folders: readonly string[] }>();
  for (const spaceId of spaceIds) {
    for (const { id, title, folders } of linkablePages(await ports.tree(spaceId)))
      titles.set(id, { title, folders });
  }
  // A page only: a folder's ID would take everything in it, which the prompt wouldn't list.
  if (!pages.every(({ pageId }) => titles.has(pageId)))
    throw new PluginError('not-found', 'There is no such page');
  // One with changes waiting on this device would go for good if made
  // here, or after them: once they are sent, it goes as any other.
  for (const { pageId } of pages) {
    if (await waitingHere(ctx, pageId))
      throw new PluginError(
        'unsupported',
        'A page has changes saved on this device only. Try again once they are sent.',
      );
  }
  const named: TrashNamed[] = pages.map((page) => ({
    ...page,
    title: titles.get(page.pageId)?.title ?? null,
    folders: titles.get(page.pageId)?.folders ?? [],
  }));
  const agreed = await ports.ask(
    { plugin: caller.name, pages: named.map(({ title, folders }) => ({ title, folders })) },
    caller.signal,
  );
  if (!agreed || !caller.live()) return false;
  const unloaded = () => new PluginError('unloaded', 'The plugin was turned off');
  const waiting = patient(ctx, unloaded, caller.signal);
  const trashed: PageId[] = [];
  // Offline, a delete waits on this device, to go once back online.
  let held = 0;
  try {
    for (const page of named) {
      // Turned off meanwhile: the rest stay, as the batches stop.
      if (!caller.live()) throw unloaded();
      const done = await batchTurn(async () => {
        // Turned off while it waited its turn: the rest stay.
        if (!caller.live()) throw unloaded();
        await mayStill({ spaceId: page.spaceId, pageId: page.pageId });
        // What is typed in it here goes with it, as its draft.
        await ports.flush({ spaceId: page.spaceId, pageId: page.pageId });
        // Turned off while that saved: it doesn't go.
        if (!caller.live()) throw unloaded();
        return ports.remove(waiting, page);
      });
      if (done === 'trashed') trashed.push(page.pageId);
      else held += 1;
      ports.went(page);
    }
  } catch (error) {
    // Those before it went: the plugin is told how many, and the app offers Undo.
    const { code, message } = failure(error);
    throw new PluginError(
      code,
      trashed.length === 0
        ? message
        : `${message} ${trashed.length} of ${named.length} pages went to the trash first.`,
    );
  } finally {
    after({ spaceIds, named, trashed, waiting: held });
  }
  return true;
}
