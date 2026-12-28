import type { ClientContext, TodaysNoteAsked } from '@wikistow/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { page } from 'vite-plus/test/browser/context';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { Dialog, DialogContent } from '../src/components/ui/dialog.tsx';
import { Ask } from '../src/daily/todays-note.tsx';

// What today's note asks where it can't go on by itself (#1734), and what
// each answer asks for. The first use and the choice of two notes are in
// `apps/web/e2e/daily-notes.spec.ts`, the rule in the client's tests.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
});

const day = '2026-12-27';
const asked: TodaysNoteAsked = { now: new Date(2026, 11, 27, 9, 30) };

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
  expect(run).toHaveBeenLastCalledWith({ now: asked.now });
  await press('Make a new note');
  expect(run).toHaveBeenLastCalledWith({ ...asked, anyway: { unsure: true } });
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
