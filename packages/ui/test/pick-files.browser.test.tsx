import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { AttachmentsPanel } from '../src/page/draft-parts.tsx';
import type { EditorSurfaceHandle } from '../src/page/editor/surface.ts';
import { loadSyntaxNodes } from '../src/page/editor/visual/config.ts';
import VisualSurface from '../src/page/editor/visual/visual-surface.tsx';
import { PickFilesContext } from '../src/page/pick-files.ts';
import { pollActing } from './acting.ts';

// The app's own file picker in place of the browser's (#1891), for the
// phone's editor: what each control does with it, and that the web's
// controls still open the browser's.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
});

type Take = (files: File[]) => void;

async function render(pick: ((take: Take) => void) | null, control: React.ReactNode) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<PickFilesContext value={pick}>{control}</PickFilesContext>));
  unmounts.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  return container;
}

/** Whether clicking `target` would open the browser's picker, which it never does here. */
function opensOwn(target: HTMLElement): boolean {
  let opens = false;
  const last = (event: Event) => {
    if (!(event.target instanceof HTMLInputElement)) return;
    opens = !event.defaultPrevented;
    event.preventDefault();
  };
  // After React's own, on the container within.
  document.addEventListener('click', last);
  act(() => target.click());
  document.removeEventListener('click', last);
  return opens;
}

const chosen = [new File(['text'], 'note.txt')];

describe('files for a page', () => {
  it('Attach files asks the app, where it has a picker, and gives what it chose', async () => {
    const attached = vi.fn<Take>();
    const asked: Take[] = [];
    const panel = (
      <AttachmentsPanel listed={[]} adding={false} onAttach={attached} onRemove={() => {}} />
    );
    const container = await render((take) => void asked.push(take), panel);
    expect(opensOwn(container.querySelector('label')!)).toBe(false);
    expect(asked).toHaveLength(1);
    asked[0]!(chosen);
    expect(attached).toHaveBeenCalledExactlyOnceWith(chosen);

    const web = await render(null, panel);
    expect(opensOwn(web.querySelector('label')!)).toBe(true);
  });

  it('Upload a file in the visual editor puts what the app chose in at the cursor', async () => {
    await loadSyntaxNodes();
    const asked: Take[] = [];
    const added: File[][] = [];
    const surface = (pick: ((take: Take) => void) | null) => {
      const ref = createRef<EditorSurfaceHandle>();
      return render(
        pick,
        <VisualSurface
          ref={ref}
          initial="Text"
          onChange={() => {}}
          links={{
            pages: [],
            targets: () => null,
            selfId: 'self',
            table: new Map(),
            headings: async () => [],
            ownHeadings: async () => [],
            create: () => {},
            pick: () => {},
            choose: () => {},
          }}
          attachments={{ list: [], url: async () => '' }}
          onFiles={(files, place) => {
            added.push(files);
            place('[note.txt](attachment:abc)');
          }}
          onUnfaithful={() => {}}
        />,
      );
    };
    const container = await surface((take) => void asked.push(take));
    const input = () => container.querySelector<HTMLInputElement>('input[type="file"]');
    await pollActing(() => input() !== null, { timeout: 10_000 }).toBe(true);
    expect(opensOwn(input()!)).toBe(false);
    expect(asked).toHaveLength(1);
    await act(async () => asked[0]!(chosen));
    expect(added).toEqual([chosen]);
    expect(container.querySelector('.ProseMirror a')?.textContent).toBe('note.txt');

    const web = await surface(null);
    const own = () => web.querySelector<HTMLInputElement>('input[type="file"]');
    await pollActing(() => own() !== null, { timeout: 10_000 }).toBe(true);
    expect(opensOwn(own()!)).toBe(true);
  });
});
