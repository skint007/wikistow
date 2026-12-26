// Delete never drops for good what the person was told goes to the trash
// (#1618): the page menu's Delete page and the tree's sheet over the
// client's own queue and page writer, whose folder can't be listed for a
// moment, which Android's plain listing answers as empty.
import {
  createPageWriter,
  FolderId,
  generateIdentity,
  IdentityId,
  InstallationId,
  keptOperations,
  memoryKeptStore,
  newFolderMetadata,
  newId,
  PageId,
  queueOperations,
  type ClientContext,
  type ServerWrites,
} from '@wikistow/client';
import { SpaceId } from '@wikistow/contracts';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { deleteKind } from '../src/manage.ts';
import type { Tree } from '../src/pages.ts';
import { wordsFor } from '../src/words.ts';
import type { Ask } from '../src/screens/WaitingChanges.tsx';
import type { PageShown } from '../src/screens/PageActions.tsx';

const alerts: string[] = [];
/** Told as an alert shows, which ends a delete that failed. */
let alerted = () => {};
const manage = vi.hoisted(() => ({ now: null as unknown }));
vi.mock('react-native', () => ({
  Alert: {
    alert: (_title: string, text: string) => {
      alerts.push(text);
      alerted();
    },
  },
}));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({}) }));
vi.mock('../src/screens/ManageSheet', () => ({ useManage: () => manage.now }));
vi.mock('../src/screens/Notice', () => ({ showNotice: () => {} }));
vi.mock('../src/screens/TrashScreen', () => ({ inTrash: async () => true }));
vi.mock('../src/screens/PagesTab', () => ({
  live: () => false,
  reloaded: async () => {},
  treeChanged: async () => {},
}));

const { usePageManage } = await import('../src/screens/page-manage.ts');
const { deleteNode } = await import('../src/screens/node-actions.ts');

const words = wordsFor('en');
// What each question says, with the button that agrees to it.
const trash = `${words.manage.deleteOffline} [${words.manage.deleteButton}]`;
const forGood = `${words.manage.deleteMade} [${words.trash.deleteForGood}]`;
const spaceId = newId(SpaceId);

/** A phone, offline, with a page made on it and not sent. */
async function phone() {
  const store = memoryKeptStore();
  const files = { ...store.queue };
  const can = { list: true, read: true };
  store.queue.list = async () => (can.list ? files.list() : []);
  /** What the next reads wait for, before they fail. */
  let stall: Promise<void> | null = null;
  store.queue.read = async (name) => {
    if (stall) {
      await stall;
      throw new Error('Too many open files');
    }
    if (!can.read) throw new Error('Too many open files');
    return files.read(name);
  };
  const kept = await keptOperations.KeptContent.open(store, {
    identity: generateIdentity({ id: newId(IdentityId), kind: 'human' }),
    installationId: newId(InstallationId),
  });
  const writer = (ctx: ClientContext) =>
    createPageWriter({
      queue: ctx.keptContent?.queue ?? null,
      server: {} as ServerWrites,
      isOnline: () => false,
    });
  const ctx = { keptContent: kept, trust: { narrowed: 0 } } as unknown as ClientContext;
  const pageId = await writer(ctx).newPage({ spaceId, parentId: null, title: 'Seeds' });
  const tree = {
    space: null,
    folders: [],
    pages: [{ id: pageId, parentId: null, title: 'Seeds' }],
  } as unknown as Tree;
  const tools = {
    words,
    ctx,
    library: {
      pageWriter: writer,
      manage: {
        droppedOnDelete: queueOperations.droppedOnDelete,
        dropOffered: queueOperations.dropOffered,
        DropsForGood: queueOperations.DropsForGood,
      },
    },
    keepSpace: () => {},
    signedOut: () => {},
  } as unknown as PageShown['tools'];
  return {
    tools,
    tree,
    pageId,
    /** Whether the page is still on the phone. */
    held: async () => (await kept.queue.entry(pageId)) !== null,
    /** The queue's folder can't be listed: none in it, as Android answers. */
    unlisted: () => void (can.list = false),
    listed: () => void (can.list = true),
    /** Nothing in the queue can be read, by name either. */
    unread: () => void (can.read = false),
    read: () => void (can.read = true),
    /** Reads begun until `begins` wait, then fail once `fails` is called. */
    stalled: () => {
      let fails = () => {};
      stall = new Promise((resolve) => {
        fails = resolve;
      });
      return { begins: () => void (stall = null), fails };
    },
  };
}

type Phone = Awaited<ReturnType<typeof phone>>;

/** Delete page chosen in the page's menu; `answers` each question, in turn. */
async function deletePage(
  { tools, tree, pageId }: Phone,
  answers: readonly ((message: string) => boolean | Promise<boolean>)[],
  /** Runs once Delete was pressed, given the press, to press it again. */
  pressed: (press: () => void) => void = () => {},
): Promise<string[]> {
  const asked: string[] = [];
  const ask: Ask = async (_title, message, go) => {
    const answer = answers[asked.length];
    asked.push(`${message} [${go}]`);
    if (!answer) throw new Error(`Asked again: ${message}`);
    return answer(message);
  };
  manage.now = {
    tree,
    entries: [],
    offline: true,
    offersFor: () => [{ action: 'delete', held: null }],
  };
  let left = () => {};
  const done = new Promise<void>((resolve) => {
    left = resolve;
  });
  alerted = () => left();
  const state = { routes: [{ key: 'space' }, { key: 'page' }], index: 1 };
  const items = usePageManage({
    tools,
    page: { spaceId, pageId },
    opened: { viewer: { role: 'owner' }, info: { role: 'owner', canPublish: true, heads: {} } },
    title: 'Seeds',
    titleAt: 0,
    live: () => false,
    ask: async (...args: Parameters<Ask>) => {
      const go = await ask(...args);
      if (!go) left();
      return go;
    },
    onScreen: () => pageId,
    navigation: {
      isFocused: () => true,
      getState: () => state,
      reset: () => left(),
    },
  } as unknown as PageShown);
  const press = () => items.find((item) => item?.id === 'delete')!.run();
  press();
  pressed(press);
  await done;
  return asked;
}

beforeEach(() => {
  alerts.length = 0;
});

describe('Delete page, of a page made here and never sent', () => {
  it('says it goes for good, and drops it once agreed', async () => {
    const made = await phone();
    expect(await deletePage(made, [() => true])).toEqual([forGood]);
    expect(await made.held()).toBe(false);
  });

  it('says so though the queue can’t be listed for now', async () => {
    const made = await phone();
    made.unlisted();
    const asked = await deletePage(made, [
      () => {
        made.listed();
        return false;
      },
    ]);
    expect(asked).toEqual([forGood]);
    expect(await made.held()).toBe(true);
  });

  it('drops nothing where it said the trash, unread, and says so the next time', async () => {
    const made = await phone();
    made.unread();
    const asked = await deletePage(made, [
      () => {
        made.read();
        return true;
      },
    ]);
    expect(asked).toEqual([trash]);
    expect(alerts).toEqual([words.manage.madeHere]);
    expect(await made.held()).toBe(true);
    // Pressed again, as it says.
    expect(await deletePage(made, [() => true])).toEqual([forGood]);
    expect(await made.held()).toBe(false);
  });

  it('asks once, however often it is pressed, so no other question takes its place', async () => {
    const made = await phone();
    const { begins, fails } = made.stalled();
    const asked = await deletePage(
      made,
      [
        async () => {
          // Long enough for another press's read, which works, to ask over it.
          await made.held();
          await new Promise((resolve) => setTimeout(resolve, 0));
          return false;
        },
      ],
      (press) => {
        begins();
        press();
        fails();
      },
    );
    expect(asked).toEqual([trash]);
    expect(await made.held()).toBe(true);
    // Done with, it can be pressed again.
    expect(await deletePage(made, [() => false])).toEqual([forGood]);
  });
});

describe('a folder made here, with pages moved into it', () => {
  it('says by what was sent what goes for good, and what goes to the trash (#1635)', async () => {
    const { tools, pageId } = await phone();
    const queue = tools.ctx.keptContent!.queue;
    const { id } = await queue.newFolder({
      spaceId,
      parentId: null,
      metadata: newFolderMetadata('Trips'),
    });
    const folder = FolderId.parse(id);
    // One made here and never sent, and one the server has.
    const sent = newId(PageId);
    for (const moved of [pageId, sent]) {
      await queue.move({ spaceId, id: moved, node: 'page', name: 'Seeds', parentId: folder });
    }
    const tree = {
      space: null,
      folders: [{ id: folder, parentId: null }],
      pages: [pageId, sent].map((moved) => ({ id: moved, parentId: folder })),
    } as unknown as Tree;
    const acting = { spaceId, id: folder, kind: 'folder' as const, name: 'Trips', parentId: null };
    const kind = deleteKind(tree, acting, await queue.entries(), queueOperations.droppedOnDelete);
    expect(kind).toBe('madeMoved');
    await deleteNode({ tools, queries: {} as never, tree, entries: [] }, acting, {
      dropChanges: false,
      mayDrop: true,
    });
    // Both were moved in: only the one the server has goes to the trash.
    const left = await queue.entries();
    expect(left.map((entry) => [entry.kind, entry.id])).toEqual([['delete', sent]]);
    expect(words.manage.deleteMadeMoved).toContain('everything in it that was never sent');
    expect(words.manage.deleteMadeMoved).toContain('What the server already has goes to the trash');
  });
});

describe('the delete the tree’s sheet runs', () => {
  it('drops nothing for good unless the person was told', async () => {
    const made = await phone();
    const here = { tools: made.tools, queries: {} as never, tree: made.tree, entries: [] };
    const acting = {
      spaceId,
      id: made.pageId,
      kind: 'page' as const,
      name: 'Seeds',
      parentId: null,
    };
    await expect(
      deleteNode(here, acting, { dropChanges: false, mayDrop: false }),
    ).rejects.toBeInstanceOf(queueOperations.DropsForGood);
    expect(await made.held()).toBe(true);
    await deleteNode(here, acting, { dropChanges: false, mayDrop: true });
    expect(await made.held()).toBe(false);
  });
});
