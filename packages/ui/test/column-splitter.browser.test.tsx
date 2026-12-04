import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { userEvent } from 'vite-plus/test/browser/context';
import { afterEach, beforeAll, expect, it } from 'vite-plus/test';
import {
  ColumnSplitter,
  columnsStyle,
  PAGE_LEAST,
  useColumnWidth,
} from '../src/shell/column-splitter.tsx';
import '../src/styles/app.css';
import { openVault } from './page-view.ts';

// The side columns' splitters (#877): the arrow keys, Home and End resize
// a column within its limits and the page's least, double-click puts back
// the default, a narrower window squeezes the columns without forgetting
// the chosen widths, and the widths are kept on the device.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

beforeAll(() => {
  openVault();
});

const unmounts: (() => void)[] = [];
// What the device store has read already, forgotten as when another tab clears the storage.
const forgetRead = () => window.dispatchEvent(new StorageEvent('storage', { key: null }));
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
  localStorage.clear();
  forgetRead();
});

let setGridWidth: (width: number) => void = () => {};

/** The space's layout, without its contents, in a grid `width` wide. */
function Columns({ width }: { width: number }) {
  const [sidebar] = useColumnWidth('sidebar');
  const [aside] = useColumnWidth('aside');
  const [wide, setWide] = useState(width);
  setGridWidth = (next) => setWide(next);
  return (
    <div
      className="relative grid h-[500px] grid-cols-(--side-columns) gap-3.5"
      style={{ ...columnsStyle({ sidebar, aside }, { sidebar: true, aside: true }), width: wide }}
    >
      <div data-testid="sidebar" />
      <ColumnSplitter column="sidebar" label="Sidebar width" />
      <div data-testid="page" />
      <div data-testid="aside" />
      <ColumnSplitter column="aside" label="Comments width" />
    </div>
  );
}

async function draw(width = 1500) {
  const container = document.createElement('div');
  document.body.prepend(container);
  const root = createRoot(container);
  await act(async () => root.render(<Columns width={width} />));
  unmounts.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  const splitter = (name: string) =>
    container.querySelector<HTMLElement>(`[role=separator][aria-label="${name}"]`)!;
  const box = (id: string) =>
    container.querySelector<HTMLElement>(`[data-testid=${id}]`)!.getBoundingClientRect().width;
  return { sidebar: splitter('Sidebar width'), aside: splitter('Comments width'), box };
}

const now = (splitter: HTMLElement) => Number(splitter.getAttribute('aria-valuenow'));
const kept = (column: string) => {
  const key = Object.keys(localStorage).find((name) => name.endsWith(`.${column}`));
  return key === undefined ? undefined : JSON.parse(localStorage.getItem(key)!);
};

it('starts at the default widths, with each column’s limits', async () => {
  const { sidebar, aside, box } = await draw();
  expect(box('sidebar')).toBe(280);
  expect(box('aside')).toBe(380);
  expect(sidebar.getAttribute('aria-orientation')).toBe('vertical');
  expect(now(sidebar)).toBe(280);
  expect(sidebar.getAttribute('aria-valuemin')).toBe('200');
  expect(now(aside)).toBe(380);
  expect(aside.getAttribute('aria-valuemin')).toBe('300');
  // Each sits over the gap between its column and the page.
  const gap = sidebar.getBoundingClientRect();
  expect(gap.left).toBe(box('sidebar'));
  expect(gap.width).toBe(14);
});

it('resizes with the arrow keys, Home and End, and keeps the width', async () => {
  const { sidebar, aside, box } = await draw();
  sidebar.focus();
  await userEvent.keyboard('{ArrowRight}{ArrowRight}');
  await expect.poll(() => box('sidebar')).toBe(312);
  await expect.poll(() => now(sidebar)).toBe(312);
  expect(kept('sidebar')).toBe(312);
  // The column on the page's right grows leftwards.
  aside.focus();
  await userEvent.keyboard('{ArrowLeft}');
  await expect.poll(() => box('aside')).toBe(396);
  expect(kept('aside')).toBe(396);
  await userEvent.keyboard('{Home}');
  await expect.poll(() => box('aside')).toBe(300);
  // End: the column's most, as the page keeps its least.
  await userEvent.keyboard('{End}');
  await expect.poll(() => box('aside')).toBe(640);
  await expect.poll(() => aside.getAttribute('aria-valuemax')).toBe('640');
  sidebar.focus();
  await userEvent.keyboard('{End}');
  // 1500 less two gaps, the page's least and the right column's 640.
  await expect.poll(() => box('sidebar')).toBe(1500 - 28 - PAGE_LEAST - 640);
  expect(box('page')).toBe(PAGE_LEAST);
  await expect
    .poll(() => sidebar.getAttribute('aria-valuemax'))
    .toBe(String(1500 - 28 - PAGE_LEAST - 640));
});

it('puts back the default on double-click', async () => {
  const { sidebar, box } = await draw();
  sidebar.focus();
  await userEvent.keyboard('{ArrowLeft}');
  await expect.poll(() => box('sidebar')).toBe(264);
  await userEvent.dblClick(sidebar);
  await expect.poll(() => box('sidebar')).toBe(280);
  expect(kept('sidebar')).toBe(null);
});

it('squeezes the columns in a narrower window without forgetting their widths', async () => {
  const { sidebar, aside, box } = await draw();
  aside.focus();
  await userEvent.keyboard('{End}');
  await expect.poll(() => box('aside')).toBe(640);
  await act(async () => setGridWidth(1200));
  await expect.poll(() => box('page')).toBe(PAGE_LEAST);
  expect(box('sidebar')).toBeGreaterThanOrEqual(200);
  expect(box('aside')).toBeLessThan(640);
  expect(box('aside')).toBeGreaterThanOrEqual(300);
  await expect.poll(() => now(aside)).toBe(Math.round(box('aside')));
  expect(aside.getAttribute('aria-valuemax')).toBe(aside.getAttribute('aria-valuenow'));
  expect(kept('aside')).toBe(640);
  // At their least, the columns still leave the page its least.
  await act(async () => setGridWidth(200 + 300 + 28 + PAGE_LEAST));
  await expect.poll(() => box('sidebar')).toBe(200);
  expect(box('aside')).toBe(300);
  expect(box('page')).toBe(PAGE_LEAST);
  await act(async () => setGridWidth(1500));
  await expect.poll(() => box('aside')).toBe(640);
  await expect.poll(() => now(sidebar)).toBe(280);
});

it('keeps the chosen width when a squeezed column can’t grow', async () => {
  const { sidebar, aside, box } = await draw();
  aside.focus();
  await userEvent.keyboard('{End}');
  await expect.poll(() => kept('aside')).toBe(640);
  sidebar.focus();
  await userEvent.keyboard('{End}');
  await expect.poll(() => kept('sidebar')).toBe(1500 - 28 - PAGE_LEAST - 640);
  aside.focus();
  await act(async () => setGridWidth(1200));
  await expect.poll(() => box('page')).toBe(PAGE_LEAST);
  const squeezed = box('aside');
  expect(squeezed).toBeLessThan(640);
  await expect.poll(() => now(aside)).toBe(Math.round(squeezed));
  // No room to grow: the keys change nothing, and forget nothing.
  await userEvent.keyboard('{ArrowLeft}{End}');
  expect(kept('aside')).toBe(640);
  expect(kept('sidebar')).toBeGreaterThan(Math.round(box('sidebar')));
  await act(async () => setGridWidth(1500));
  await expect.poll(() => box('aside')).toBe(640);
});

it('draws the sidebar at a theme’s width, of any kind, until it’s dragged', async () => {
  document.documentElement.style.setProperty('--sidebar-width', '22rem');
  try {
    const first = await draw();
    expect(first.box('sidebar')).toBe(352);
    for (const unmount of unmounts.splice(0)) unmount();
    // A track size clamp() can't take still lays the columns out side by side.
    document.documentElement.style.setProperty('--sidebar-width', 'max-content');
    const { box } = await draw();
    expect(box('sidebar')).toBe(200);
    expect(box('aside')).toBe(380);
    expect(box('page')).toBe(1500 - 28 - 200 - 380);
  } finally {
    document.documentElement.style.removeProperty('--sidebar-width');
  }
});

it('keeps the widths for the next time it’s drawn', async () => {
  const first = await draw();
  first.sidebar.focus();
  await userEvent.keyboard('{ArrowRight}');
  await expect.poll(() => first.box('sidebar')).toBe(296);
  for (const unmount of unmounts.splice(0)) unmount();
  // As after a reload: read from the storage again.
  forgetRead();
  const again = await draw();
  expect(again.box('sidebar')).toBe(296);
});
