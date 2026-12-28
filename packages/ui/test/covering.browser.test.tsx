import { act, useRef, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it } from 'vite-plus/test';
import { OVER_EDITOR, useCovering } from '../src/page/covering.ts';

// What the expanded editor covers can't be reached (#1764).

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
});

function Page({ on, children }: { on: boolean; children?: ReactNode }) {
  const editor = useRef<HTMLDivElement>(null);
  useCovering(editor, on);
  return (
    <>
      <div data-region="app">
        <nav>Sidebar</nav>
        <main>
          <div {...OVER_EDITOR}>Find</div>
          <header>Title</header>
          <section>
            <p>Pills</p>
            <div ref={editor}>
              Editor <button>Shrink</button>
            </div>
            {children}
          </section>
          <dialog>Publish</dialog>
          <div {...OVER_EDITOR}>Waiting for you</div>
        </main>
      </div>
      <aside>Notices</aside>
    </>
  );
}

function mount() {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  unmounts.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  const draw = (on: boolean, children?: ReactNode) =>
    act(() => root.render(<Page on={on}>{children}</Page>));
  const inert = () => [...container.querySelectorAll('[inert]')].map((el) => el.textContent);
  return { draw, inert };
}

it('covers what’s beside the editor, up to the app, and gives it back', () => {
  const { draw, inert } = mount();
  draw(false);
  expect(inert()).toEqual([]);
  draw(true);
  // Not Find, a dialog, or notices, in the app or beside it.
  expect(inert()).toEqual(['Sidebar', 'Title', 'Pills']);
  draw(false);
  expect(inert()).toEqual([]);
});

it('covers what comes beside it meanwhile', async () => {
  const { draw, inert } = mount();
  draw(true);
  draw(true, <p>Linked from</p>);
  await expect.poll(inert).toEqual(['Sidebar', 'Title', 'Pills', 'Linked from']);
  draw(false, <p>Linked from</p>);
  expect(inert()).toEqual([]);
});
