import type { ClientContext, followOperations, SpaceId } from '@wikistow/client';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { Dialog, DialogContent } from '../src/components/ui/dialog.tsx';
import { DeclinedWarnings } from '../src/sharing/follow-notice.tsx';

// The warnings after a key is declined name the spaces the app couldn't
// check, apart from those where an owner accepted the key (#1349).

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('../src/agents/pick-form.tsx', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/agents/pick-form.tsx')>()),
  useSpaceNames: () => [
    { spaceId: 'garden', name: 'Garden' },
    { spaceId: 'shed', name: 'Shed' },
  ],
}));
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  Link: () => null,
}));

type Space = followOperations.DeclinedOwnerSpace;
const space = (spaceId: string, unchecked: boolean): Space => ({
  spaceId: spaceId as SpaceId,
  addedBy: [],
  known: !unchecked,
  unchecked,
  owner: unchecked ? null : false,
  stillOwner: unchecked ? null : true,
});

let cleanup = () => {};
afterEach(() => cleanup());

function show(spaces: Space[]) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const onCheckAgain = vi.fn();
  act(() =>
    root.render(
      <Dialog open onOpenChange={() => {}}>
        <DialogContent>
          <DeclinedWarnings
            name="Sam"
            spaces={spaces}
            ctx={{} as ClientContext}
            busy={false}
            onCheckAgain={onCheckAgain}
            onDone={() => {}}
          />
        </DialogContent>
      </Dialog>,
    ),
  );
  cleanup = () => {
    act(() => root.unmount());
    container.remove();
  };
  const dialog = () => document.querySelector('dialog')!;
  return {
    onCheckAgain,
    text: () => dialog().textContent,
    accepted: () => [...dialog().querySelectorAll('li')].map((item) => item.textContent),
    again: () =>
      [...dialog().querySelectorAll('button')].find((b) => b.textContent === 'Try again'),
  };
}

it('names a space it couldn’t check, and never says an owner accepted the key there', () => {
  const { text, accepted, again, onCheckAgain } = show([
    space('garden', false),
    space('shed', true),
  ]);
  expect(accepted()).toHaveLength(1);
  expect(accepted()[0]).toContain('Garden');
  expect(text()).toMatch(
    /couldn’t check whether an owner accepted that key in these spaces: .*Shed/,
  );
  act(() => again()?.click());
  expect(onCheckAgain).toHaveBeenCalledTimes(1);
});

it('says so with no other space to warn of', () => {
  const { text, accepted } = show([space('shed', true)]);
  expect(accepted()).toEqual([]);
  expect(text()).toContain('couldn’t check');
  expect(text()).not.toContain('in the spaces below');
});

it('offers no Try again once all were checked', () => {
  const { text, again } = show([space('garden', false)]);
  expect(again()).toBeUndefined();
  expect(text()).not.toContain('couldn’t check');
});
