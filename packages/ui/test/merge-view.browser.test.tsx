// A merge that keeps more files than a version may list (#1291): it can't be
// saved, nothing of either side is dropped, and it says how to make room.
import {
  newPayload,
  pageMerge,
  type AttachmentRef,
  type ClientContext,
  type PagePayload,
} from '@wikistow/client';
import { pageRoutes } from '@wikistow/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it } from 'vite-plus/test';
import { MergeView } from '../src/page/merge/merge-view.tsx';
import { pollActing } from './acting.ts';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const files = (count: number, of = 'both') =>
  Array.from(
    { length: count },
    (_, n) =>
      ({ id: `${of}-${n}`, name: `${of}-${n}.pdf`, mediaType: 'application/pdf' }) as AttachmentRef,
  );
const draft = (attachments: AttachmentRef[], markdown = 'One.') => ({
  ...newPayload({ title: 'Plan', markdown }),
  attachments,
});

let cleanup = () => {};
afterEach(() => cleanup());

async function open(
  { base, yours, theirs }: Record<'base' | 'yours' | 'theirs', PagePayload>,
  onSave: (payload: PagePayload) => void,
) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  cleanup = () => {
    act(() => root.unmount());
    host.remove();
  };
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MergeView
          merge={pageMerge.mergePayloads(base, yours, theirs)}
          theirs={{ kind: 'unknown' }}
          pictures={{ ctx: {} as ClientContext, page: {} as never, attachments: [] }}
          onSave={onSave}
          onCancel={() => {}}
        />
      </QueryClientProvider>,
    ),
  );
  const button = (name: string) =>
    [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === name);
  await pollActing(() => button('Cancel') !== undefined).toBe(true);
  const press = async (name: string) => {
    const found = button(name);
    if (!found) throw new Error(`no button ${name}`);
    await act(async () => found.click());
  };
  return { button, press, alert: () => host.querySelector('[role="alert"]')?.textContent };
}

const FULL = pageRoutes.MAX_ATTACHMENTS;
/** A page one file short of full, and theirs with one more, its text changed. */
const base = draft(files(FULL - 1));
const theirs = draft([...base.attachments, ...files(1, 'theirs')], 'One, theirs.');

it('says at once that both versions have too many files, before anything is chosen', async () => {
  const yours = draft([...base.attachments, ...files(1, 'yours')], 'One, mine.');
  const merge = await open({ base, yours, theirs }, () => {});
  expect(merge.alert()).toMatch(
    /^Both versions together have 201 files, and a page can have at most 200, .*remove files that both versions have/,
  );
  // Nothing to choose at, or type in, that cancelling would lose.
  expect(merge.button('Edit…')).toBeUndefined();
  expect(merge.button('Review merged draft')).toBeUndefined();
  expect(merge.button('Save merged draft')).toBeUndefined();
});

it('merges once the person took a file out of their version, keeping what either added', async () => {
  const saved: PagePayload[] = [];
  const yours = draft([...base.attachments.slice(1), ...files(1, 'yours')], 'One, mine.');
  const merge = await open({ base, yours, theirs }, (payload) => saved.push(payload));
  expect(merge.alert()).toBeUndefined();
  await merge.press('Use yours');
  await merge.press('Review merged draft');
  await merge.press('Save merged draft');
  const kept = saved[0]?.attachments.map((ref) => ref.id);
  expect(kept).toHaveLength(FULL);
  expect(kept).toContain('yours-0');
  expect(kept).toContain('theirs-0');
});

it('sends the person back where only what they chose keeps too many, their choices kept', async () => {
  const saved: PagePayload[] = [];
  const full = draft(files(FULL));
  // Theirs swapped a file out, which the person's text still shows.
  const swapped = draft([...full.attachments.slice(1), ...files(1, 'theirs')], 'One, theirs.');
  const yours = draft(full.attachments, 'One, mine: [a](attachment:both-0).');
  const merge = await open({ base: full, yours, theirs: swapped }, (payload) =>
    saved.push(payload),
  );
  expect(merge.alert()).toBeUndefined();
  await merge.press('Use yours');
  await merge.press('Review merged draft');
  expect(merge.alert()).toMatch(/^As merged, the page would have 201 files, .*Go back/);
  await merge.press('Save merged draft');
  expect(saved).toEqual([]);
  await merge.press('Back');
  expect(merge.button('Use yours')?.getAttribute('aria-pressed')).toBe('true');
  await merge.press('Use other version');
  await merge.press('Review merged draft');
  expect(merge.alert()).toBeUndefined();
  await merge.press('Save merged draft');
  expect(saved[0]?.attachments).toHaveLength(FULL);
});

it('says so at once where text no choice changes keeps a file a side removed', async () => {
  const link = 'See [a](attachment:both-0).';
  const full = draft(files(FULL), `${link}\n\nOne.`);
  // Theirs removed the file and left its link, and the last paragraph is to choose at.
  const swapped = draft(
    [...full.attachments.slice(1), ...files(1, 'theirs')],
    `${link}\n\nOne, theirs.`,
  );
  const yours = draft(full.attachments, `${link}\n\nOne, mine.`);
  const merge = await open({ base: full, yours, theirs: swapped }, () => {});
  expect(merge.alert()).toMatch(/^Both versions together have 201 files/);
  expect(merge.button('Review merged draft')).toBeUndefined();
});
