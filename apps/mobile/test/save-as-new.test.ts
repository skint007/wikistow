// What the phone says where a change waiting can't be saved as a new page (#1884).
import { QueueReadFailed, type ClientContext, type queueOperations } from '@wikistow/client';
import { beforeEach, expect, it, vi } from 'vite-plus/test';
import type { PagesTools } from '../src/screens/PagesTab.tsx';
import { wordsFor } from '../src/words.ts';

// Screens of React Native's, which Node doesn't load: saving needs only its alert.
const alerts = vi.hoisted(() => [] as string[]);
vi.mock('react-native', () => ({
  Alert: { alert: (text: string) => void alerts.push(text) },
}));
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({}) }));
vi.mock('../src/theme', () => ({ space: {}, themed: () => () => ({}) }));
vi.mock('../src/screens/LookScreens', () => ({ FolderTile: () => null }));
vi.mock('../src/screens/move-parts', () => ({ Choices: () => null }));
vi.mock('../src/screens/MoveScreen', () => ({ placeText: () => '' }));
vi.mock('../src/screens/node-actions', () => ({ moveFailureText: () => '' }));
vi.mock('../src/screens/parts', () => ({ Button: () => null, Problem: () => null }));
vi.mock('../src/screens/PagesTab', () => ({ live: () => true }));

const { saveAsNew } = await import('../src/screens/WaitingChanges.tsx');

const words = wordsFor('en');
beforeEach(() => void (alerts.length = 0));

/** A phone with a change for a page gone, and what saving it as a new page comes to. */
function phone(saveAsNewPage: () => Promise<string>) {
  const queue = { filesHere: async () => ({ here: new Map(), missing: [] }), saveAsNewPage };
  const tools = {
    ctx: { keptContent: { closed: false, queue } } as unknown as ClientContext,
    words,
    library: { loadSpaceOrder: async () => ({ homeId: 'home', spaceIds: ['home'] }) },
    signedOut: () => {},
  } as unknown as PagesTools;
  const entry = {
    kind: 'page',
    id: 'page-1',
    payload: { title: 'Lisbon' },
  } as unknown as queueOperations.QueuedPage;
  return () => saveAsNew(tools, entry, async () => true);
}

it('says nothing was saved, and to try again, where a file of it can’t be read for now', async () => {
  let reads = 0;
  const save = phone(async () => {
    if (reads++ === 0) throw new QueueReadFailed();
    return 'page-2';
  });
  expect(await save()).toBe(false);
  expect(alerts).toEqual([words.edit.saveAsNewUnread]);
  expect(await save()).toBe(true);
  expect(alerts).toHaveLength(1);
});

it('says the draft couldn’t be saved for any other failure', async () => {
  expect(await phone(() => Promise.reject(new Error('No room')))()).toBe(false);
  expect(alerts).toEqual([words.edit.notSaved]);
});
