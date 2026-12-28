import {
  dayTitle,
  type ClientContext,
  type TodaysNote as Answer,
  type TodaysNoteAsked,
} from '@wikistow/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { page } from 'vite-plus/test/browser/context';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { Dialog, DialogContent } from '../src/components/ui/dialog.tsx';
import { Ask, TodaysNote, useTodaysNote } from '../src/daily/todays-note.tsx';
import { nothingUnderway } from '../src/page/undo-notice.tsx';
import { vaultStore } from '../src/vault/store.ts';
import { testSession } from './session.ts';

// How the note being made ends, for the test that waits for it.
const making = vi.hoisted(() => ({ note: null as Promise<unknown> | null }));
vi.mock('@wikistow/client', async (original) => {
  const client = await original<typeof import('@wikistow/client')>();
  return {
    ...client,
    todaysNote: (...given: Parameters<typeof client.todaysNote>) =>
      making.note ?? client.todaysNote(...given),
  };
});

// What today's note asks where it can't go on by itself (#1734), and what
// each answer asks for. The first use and the choice of two notes are in
// `apps/web/e2e/daily-notes.spec.ts`, the rule in the client's tests.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
  vi.useRealTimers();
});

const asked: TodaysNoteAsked = { now: new Date(2026, 11, 27, 9, 30) };
const day = '2026-12-27';
beforeEach(() => vi.useFakeTimers({ now: new Date(2026, 11, 27, 9, 31), toFake: ['Date'] }));

async function ask(question: ComponentProps<typeof Ask>['asking']['question'], was = asked) {
  const answers = { run: vi.fn(), ask: vi.fn(), open: vi.fn() };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <Dialog open onOpenChange={() => {}}>
          <DialogContent>
            <Ask
              asking={{ ctx: {} as ClientContext, asked: was, question }}
              busy={false}
              {...answers}
            />
          </DialogContent>
        </Dialog>
      </QueryClientProvider>,
    ),
  );
  unmounts.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  const press = (name: string) => act(() => page.getByRole('button', { name }).click());
  return { ...answers, press };
}

it('says why it can’t tell, and makes a note only when told to', async () => {
  const { run, press } = await ask({ kind: 'unsure', day, why: 'unreadable', count: 2 });
  await expect.element(page.getByText(/^2 pages in the folder can’t be opened/)).toBeVisible();
  await press('Try again');
  expect(run).toHaveBeenLastCalledWith({ ...asked, anyway: {} });
  await press('Make a new note');
  expect(run).toHaveBeenLastCalledWith({ ...asked, anyway: { unsure: true } });
});

it('asks for the new day’s note once it stood open past midnight', async () => {
  const { run, press } = await ask({ kind: 'unread' });
  vi.setSystemTime(new Date(2026, 11, 28, 7, 0));
  await press('Try again');
  // The clock goes on ticking: the day is what counts.
  const sent = run.mock.lastCall?.[0] as TodaysNoteAsked;
  expect(Object.keys(sent)).toEqual(['now']);
  expect(dayTitle(sent.now)).toBe('2026-12-28');
});

it('keeps what was answered before as it goes on without the template', async () => {
  const was = { ...asked, anyway: { unsure: true } };
  const { run, ask: again, press } = await ask({ kind: 'no-template', day, why: 'unread' }, was);
  await press('Make it without the template');
  expect(run).toHaveBeenCalledWith({ ...asked, anyway: { unsure: true, empty: true } });
  await press('Choose another');
  expect(again).toHaveBeenCalledWith({ kind: 'set-up', why: 'first' });
});

it('fills in the template’s fields, each starting with its default', async () => {
  const fields = [
    { key: 'mood', label: 'Mood', initial: 'good' },
    { key: 'weather', label: 'Weather', initial: '' },
  ];
  const { run, press } = await ask({ kind: 'fill', day, fields });
  await act(() => page.getByLabelText('Weather').fill('Snow'));
  await press('Create note');
  expect(run).toHaveBeenCalledWith({ ...asked, asked: { mood: 'good', weather: 'Snow' } });
});

it('is waited for by a reload while it is made, with its template’s files', async () => {
  const { ctx, vault } = await testSession();
  vaultStore.unlock(ctx, vault);
  const note = Promise.withResolvers<Answer>();
  making.note = note.promise;
  function Press() {
    const { openToday } = useTodaysNote();
    return <button onClick={openToday}>Open today</button>;
  }
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <TodaysNote onOpen={() => {}}>
          <Press />
        </TodaysNote>
      ),
    }),
    history: createMemoryHistory(),
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    ),
  );
  unmounts.push(() => {
    making.note = null;
    act(() => root.unmount());
    container.remove();
    vaultStore.lock();
  });
  await act(() => page.getByRole('button', { name: 'Open today' }).click());
  const ended = vi.fn<() => void>();
  const quiet = nothingUnderway().then(ended);
  await act(async () => {});
  expect(ended).not.toHaveBeenCalled();
  await act(async () => note.resolve({ kind: 'unread' }));
  await quiet;
  expect(ended).toHaveBeenCalled();
});
