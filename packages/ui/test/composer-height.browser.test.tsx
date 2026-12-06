// The message box's height (#876): it grows with its text up to a height
// the person picks on its top edge, kept on the device, and never takes the
// conversation's last room.
import type { ClientContext, UnlockedVault } from '@wikistow/client';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vite-plus/test';
import { ChatComposer, KeepsComposerHeight } from '../src/ai/chat-composer.tsx';
import { chatStore } from '../src/ai/chat.ts';
import { vaultStore } from '../src/vault/store.ts';
import '../src/styles/app.css';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const KEY = 'wikistow.composer-height.here.someone';
// A session as far as the box and its closing read it.
const session = () =>
  ({
    installationId: 'here',
    revisions: { close() {} },
    keyring: { wipe() {} },
    spaces: { clear() {} },
  }) as unknown as ClientContext;
const vault = { accountId: 'someone' } as UnlockedVault;
vaultStore.unlock(session(), vault);

let cleanup = () => {};
beforeEach(() => {
  // A closed panel keeps no height.
  chatStore.setOpen(false);
  localStorage.removeItem(KEY);
  // The store's copy in this tab, as when another tab clears the storage.
  window.dispatchEvent(new StorageEvent('storage', { key: null }));
});
afterEach(() => cleanup());

let type: (text: string) => Promise<void> = async () => {};
let resize: (size: { height?: number; width?: number }) => Promise<void> = async () => {};

function Panel({ height: first }: { height: number }) {
  const [text, setText] = useState('');
  type = (next) => act(async () => setText(next));
  // Straight on the element, as a window resize does, without rendering the box again.
  resize = async (next) => {
    const panel = document.querySelector<HTMLElement>('[data-testid="panel"]')!;
    if (next.height) panel.style.height = `${next.height}px`;
    if (next.width) panel.style.width = `${next.width}px`;
    await frame();
  };
  return (
    <div
      data-testid="panel"
      style={{ height: first, width: 360, display: 'flex', flexDirection: 'column' }}
    >
      <div data-testid="conversation" style={{ flex: '1 1 0', minHeight: 0, overflowY: 'auto' }}>
        <p style={{ height: 2000 }}>Earlier messages</p>
      </div>
      <ChatComposer
        text={text}
        onText={setText}
        placeholder="Message"
        error={null}
        working={false}
        running={false}
        canSend
        onSend={() => setText('')}
        onStop={() => {}}
      />
    </div>
  );
}

// Resize observers report before the next frame.
const frame = () =>
  act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

// The panel's next conversation: another box, as New conversation and Clear conversation give.
let next: () => Promise<void> = async () => {};

async function show(height = 700) {
  const container = document.createElement('div');
  document.body.prepend(container);
  const root = createRoot(container);
  const render = (conversation: number) =>
    act(async () =>
      root.render(
        <KeepsComposerHeight>
          <Panel key={conversation} height={height} />
        </KeepsComposerHeight>,
      ),
    );
  let conversation = 0;
  next = () => render(++conversation);
  await render(conversation);
  cleanup = () => {
    act(() => root.unmount());
    container.remove();
  };
}

const box = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
const edge = () => document.querySelector<HTMLElement>('[role="separator"]')!;
const tall = () => box().getBoundingClientRect().height;
const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n');

// A pointer's press, moves and release on the edge (events go to the edge, which holds the capture).
function pointer(id = 1) {
  const handle = edge();
  const { x, y } = handle.getBoundingClientRect();
  const at = (type: string, by: number, aside = 0) =>
    act(async () => {
      handle.dispatchEvent(
        new PointerEvent(type, {
          pointerId: id,
          pointerType: id === 1 ? 'mouse' : 'touch',
          isPrimary: id === 1,
          button: type === 'pointermove' ? -1 : 0,
          buttons: type === 'pointerup' ? 0 : 1,
          clientX: x + 4 + aside,
          clientY: y + 4 - by,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  return {
    down: () => at('pointerdown', 0),
    move: (by: number, aside = 0) => at('pointermove', by, aside),
    up: (by: number, aside = 0) => at('pointerup', by, aside),
  };
}

async function drag(by: number) {
  const press = pointer();
  await press.down();
  await press.move(by / 2);
  await press.move(by);
  await press.up(by);
}

it('grows with its text up to 160px until the person picks a height', async () => {
  await show();
  const least = tall();
  expect(least).toBeGreaterThan(30);
  await type(lines(3));
  expect(tall()).toBeGreaterThan(least);
  expect(box().scrollHeight).toBeLessThanOrEqual(box().clientHeight);
  await type(lines(40));
  expect(tall()).toBe(160);
  await type('');
  expect(tall()).toBe(least);
});

it('takes a dragged height, keeps it while open and on the device, and grows to it after', async () => {
  await show();
  const least = tall();
  await drag(200);
  expect(tall()).toBe(Math.round(least + 200));
  expect(JSON.parse(localStorage.getItem(KEY)!)).toBe(Math.round(least + 200));
  // Typing and sending keep it while the panel is open.
  await type('hello');
  expect(tall()).toBe(Math.round(least + 200));
  await type('');
  expect(tall()).toBe(Math.round(least + 200));
  await type(lines(40));
  expect(tall()).toBe(Math.round(least + 200));

  // Closed and opened again.
  cleanup();
  chatStore.setOpen(false);
  await show();
  expect(tall()).toBe(least);
  await type(lines(40));
  expect(tall()).toBe(Math.round(least + 200));
});

it('leaves the conversation its room, however far it is dragged', async () => {
  await show(500);
  await drag(2000);
  const conversation = document.querySelector('[data-testid="conversation"]')!;
  expect(conversation.clientHeight).toBeGreaterThanOrEqual(128);
  expect(conversation.clientHeight).toBeLessThan(130);
  expect(JSON.parse(localStorage.getItem(KEY)!)).toBe(Math.round(tall()));
});

it('changes height with the arrow keys on its edge', async () => {
  await show();
  const least = tall();
  edge().focus();
  const key = (key: string) =>
    act(async () => {
      edge().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
  await key('ArrowUp');
  await key('ArrowUp');
  expect(tall()).toBe(Math.round(least + 48));
  await key('ArrowDown');
  expect(tall()).toBe(Math.round(least + 24));
  await key('Home');
  expect(tall()).toBe(least);
  expect(edge().getAttribute('aria-valuenow')).toBe(String(least));
});

it('makes a tap on its edge as tall as it goes, then two rows, rather than keep where it was', async () => {
  await show(500);
  const least = tall();
  localStorage.setItem(KEY, '300');
  cleanup();
  await show(500);
  const press = pointer();
  await press.down();
  await press.up(1);
  const conversation = document.querySelector('[data-testid="conversation"]')!;
  expect(conversation.clientHeight).toBeLessThan(130);
  await press.down();
  await press.up(0);
  expect(tall()).toBe(least);
});

it('follows only the pointer that started the drag', async () => {
  await show();
  const least = tall();
  const first = pointer(1);
  await first.down();
  await first.move(100);
  const second = pointer(2);
  await second.down();
  await second.move(10);
  await second.up(10);
  expect(tall()).toBe(Math.round(least + 100));
  await first.up(100);
  expect(tall()).toBe(Math.round(least + 100));
});

it('keeps the conversation its room when the panel shrinks mid-drag, and saves what it shows', async () => {
  await show(700);
  const press = pointer();
  await press.down();
  await press.move(400);
  await resize({ height: 300 });
  const conversation = document.querySelector('[data-testid="conversation"]')!;
  expect(conversation.clientHeight).toBeGreaterThanOrEqual(128);
  await press.up(400);
  expect(conversation.clientHeight).toBeGreaterThanOrEqual(128);
  expect(JSON.parse(localStorage.getItem(KEY)!)).toBe(Math.round(tall()));
});

it('fits its text again when the panel narrows', async () => {
  await show();
  const least = tall();
  // Just into a third row.
  let words = '';
  while (tall() === least) {
    words += 'word ';
    await type(words);
  }
  const wide = tall();
  await resize({ width: 260 });
  expect(tall()).toBeGreaterThan(wide);
  expect(box().scrollHeight).toBeLessThanOrEqual(box().clientHeight);
});

it('reads a press that moves a little as a tap, and a release far off as a drag', async () => {
  await show(500);
  const least = tall();
  edge().focus();
  await act(async () => {
    edge().dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
  });
  expect(tall()).toBeGreaterThan(least + 100);
  const press = pointer();
  await press.down();
  await press.move(-2);
  await press.up(-2);
  expect(tall()).toBe(least);
  // Released 32px up with no move between.
  const quick = pointer();
  await quick.down();
  await quick.up(32);
  expect(tall()).toBe(Math.round(least + 32));
});

it('keeps a taller height when a step the panel holds back moves nothing', async () => {
  await show(700);
  await drag(400);
  const chosen = JSON.parse(localStorage.getItem(KEY)!) as number;
  await resize({ height: 400 });
  const capped = tall();
  expect(capped).toBeLessThan(chosen);
  edge().focus();
  await act(async () => {
    edge().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
  });
  expect(tall()).toBe(capped);
  expect(JSON.parse(localStorage.getItem(KEY)!)).toBe(chosen);
  await resize({ height: 700 });
  expect(tall()).toBe(chosen);
});

it('keeps a conversation read to its end at its end as the box grows', async () => {
  await show();
  const conversation = document.querySelector<HTMLElement>('[data-testid="conversation"]')!;
  conversation.scrollTop = conversation.scrollHeight;
  await frame();
  await drag(200);
  await frame();
  expect(conversation.scrollTop + conversation.clientHeight).toBeGreaterThanOrEqual(
    conversation.scrollHeight - 2,
  );
});

it('keeps a conversation read to its end at its end as the box grows again before its scroll is reported', async () => {
  await show();
  const conversation = document.querySelector<HTMLElement>('[data-testid="conversation"]')!;
  conversation.scrollTop = conversation.scrollHeight;
  await frame();
  const press = pointer();
  await press.down();
  await frame();
  const before = conversation.clientHeight;
  let scrolls = 0;
  conversation.addEventListener('scroll', () => scrolls++);
  // The frame that keeps it at its end reports the scroll it makes only at the next frame. The
  // drag goes on between them, as a person's does when the page is busy.
  let unreported = false;
  const between = new Promise<void>((resolve) => {
    const watch = new ResizeObserver(() => {
      if (conversation.clientHeight >= before) return;
      watch.disconnect();
      const seen = scrolls;
      // A task after this frame, before the next: its observers have all run by then.
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        unreported = scrolls === seen;
        resolve(press.move(200));
      };
      channel.port2.postMessage(null);
    });
    watch.observe(conversation);
  });
  await press.move(100);
  await between;
  // Else the test would show nothing.
  expect(unreported).toBe(true);
  await press.up(200);
  await frame();
  expect(conversation.scrollTop + conversation.clientHeight).toBeGreaterThanOrEqual(
    conversation.scrollHeight - 2,
  );
});

it('leaves a conversation scrolled up from its end where it is, though what came in above it moved it down', async () => {
  await show();
  const conversation = document.querySelector<HTMLElement>('[data-testid="conversation"]')!;
  conversation.scrollTop = conversation.scrollHeight;
  await frame();
  // Scrolled up a little, and a notice comes in above the messages before the scroll is
  // reported: the browser scrolls it down by the notice's height to keep the messages in place.
  conversation.scrollTop -= 25;
  conversation.prepend(Object.assign(document.createElement('p'), { style: 'height: 100px' }));
  await frame();
  const fromEnd = () =>
    conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight;
  expect(fromEnd()).toBe(25);
  edge().focus();
  await act(async () => {
    edge().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
  });
  await frame();
  expect(fromEnd()).toBe(49);
});

it('changes nothing for a drag back to where it started, though the panel holds it back', async () => {
  await show(700);
  await drag(400);
  const chosen = JSON.parse(localStorage.getItem(KEY)!) as number;
  await resize({ height: 400 });
  const capped = tall();
  const press = pointer();
  await press.down();
  await press.move(-40);
  await press.up(0);
  expect(tall()).toBe(capped);
  expect(JSON.parse(localStorage.getItem(KEY)!)).toBe(chosen);
});

it('reads a swipe sideways along its edge as no tap', async () => {
  await show();
  const least = tall();
  const press = pointer();
  await press.down();
  await press.move(0, 70);
  await press.up(0, 70);
  expect(tall()).toBe(least);
  expect(localStorage.getItem(KEY)).toBeNull();
});

it('keeps a conversation that came to fit whole at its end as the box grows', async () => {
  await show(400);
  const conversation = document.querySelector<HTMLElement>('[data-testid="conversation"]')!;
  const earlier = conversation.querySelector<HTMLElement>('p')!;
  conversation.scrollTop = 0;
  earlier.style.height = '300px';
  await resize({ height: 900 });
  expect(conversation.scrollHeight).toBeLessThanOrEqual(conversation.clientHeight);
  edge().focus();
  await act(async () => {
    edge().dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
  });
  await frame();
  expect(conversation.scrollTop + conversation.clientHeight).toBeGreaterThanOrEqual(
    conversation.scrollHeight - 2,
  );
});

it('keeps the chosen height for the next conversation while the panel is open', async () => {
  await show();
  const least = tall();
  await drag(200);
  await next();
  expect(tall()).toBe(Math.round(least + 200));
});

it('saves nothing for a tap or End when the box has no room to grow', async () => {
  localStorage.setItem(KEY, '400');
  await show(200);
  const least = tall();
  const press = pointer();
  await press.down();
  await press.up(0);
  expect(tall()).toBe(least);
  edge().focus();
  await act(async () => {
    edge().dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
  });
  expect(tall()).toBe(least);
  expect(localStorage.getItem(KEY)).toBe('400');
});

it('reads a swipe sideways that drifts a little up as no change', async () => {
  await show();
  const least = tall();
  const press = pointer();
  await press.down();
  await press.move(2, 70);
  await press.up(2, 70);
  expect(tall()).toBe(least);
  expect(localStorage.getItem(KEY)).toBeNull();
});

it('keeps a conversation whose messages shrank to fit at its end as the box grows', async () => {
  await show(600);
  const conversation = document.querySelector<HTMLElement>('[data-testid="conversation"]')!;
  const message = (height: number) =>
    Object.assign(document.createElement('p'), { style: `height: ${height}px` });
  // What fits now, but not beside a taller box, and a long message after it.
  conversation.replaceChildren(message(300), message(1000));
  await frame();
  conversation.scrollTop = 0;
  await frame();
  // The long one goes, as a proposal's buttons do once it's rejected: the rest fits, unscrolled.
  conversation.lastElementChild!.remove();
  await frame();
  expect(conversation.scrollHeight).toBeLessThanOrEqual(conversation.clientHeight);
  edge().focus();
  await act(async () => {
    edge().dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
  });
  await frame();
  expect(conversation.scrollHeight).toBeGreaterThan(conversation.clientHeight);
  expect(conversation.scrollTop + conversation.clientHeight).toBeGreaterThanOrEqual(
    conversation.scrollHeight - 2,
  );
});

it('keeps the chosen height while the panel stays open over another route, until it closes', async () => {
  chatStore.setOpen(true);
  await show();
  const least = tall();
  await drag(200);
  // Open the preview: the panel is mounted anew on its route.
  cleanup();
  await show();
  expect(tall()).toBe(Math.round(least + 200));
  await act(async () => chatStore.setOpen(false));
  expect(tall()).toBe(least);
});

it('stays at the end when its messages shrink as the panel does, in one go', async () => {
  await show(700);
  const conversation = document.querySelector<HTMLElement>('[data-testid="conversation"]')!;
  conversation.append(Object.assign(document.createElement('p'), { style: 'height: 50px' }));
  conversation.scrollTop = conversation.scrollHeight;
  await frame();
  // A proposal's buttons go as the header above grows by more than they took.
  const panel = document.querySelector<HTMLElement>('[data-testid="panel"]')!;
  conversation.lastElementChild!.remove();
  panel.style.height = '600px';
  await frame();
  await frame();
  expect(conversation.scrollTop + conversation.clientHeight).toBeGreaterThanOrEqual(
    conversation.scrollHeight - 2,
  );
});

it('grows by its last pixel on a tap, and goes back to two rows on the next', async () => {
  await show(700);
  const least = tall();
  const conversation = document.querySelector<HTMLElement>('[data-testid="conversation"]')!;
  // Room for the box to grow by just one pixel.
  await resize({ height: 700 - (conversation.clientHeight - 129) });
  expect(edge().getAttribute('aria-valuemax')).toBe(String(least + 1));
  const press = pointer();
  await press.down();
  await press.up(0);
  expect(tall()).toBe(least + 1);
  expect(localStorage.getItem(KEY)).toBe(String(least + 1));
  await press.down();
  await press.up(0);
  expect(tall()).toBe(least);
});

it('lets the panel’s height go with the vault session it was chosen in', async () => {
  chatStore.setOpen(true);
  await show();
  const least = tall();
  await drag(200);
  cleanup();
  // Locked and unlocked again, the panel still open: a new session.
  await act(async () => vaultStore.unlock(session(), vault));
  await show();
  expect(tall()).toBe(least);
});
