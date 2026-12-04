// The message box's height (#876): it grows with its text up to a height
// the person picks on its top edge, kept on the device, and never takes the
// conversation's last room.
import type { ClientContext, UnlockedVault } from '@wikistow/client';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vite-plus/test';
import { ChatComposer } from '../src/ai/chat-composer.tsx';
import { vaultStore } from '../src/vault/store.ts';
import '../src/styles/app.css';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const KEY = 'wikistow.composer-height.here.someone';
vaultStore.unlock(
  { installationId: 'here' } as ClientContext,
  { accountId: 'someone' } as UnlockedVault,
);

let cleanup = () => {};
beforeEach(() => localStorage.removeItem(KEY));
afterEach(() => cleanup());

let type: (text: string) => Promise<void> = async () => {};

function Panel({ height }: { height: number }) {
  const [text, setText] = useState('');
  type = (next) => act(async () => setText(next));
  return (
    <div style={{ height, width: 360, display: 'flex', flexDirection: 'column' }}>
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

async function show(height = 700) {
  const container = document.createElement('div');
  document.body.prepend(container);
  const root = createRoot(container);
  await act(async () => root.render(<Panel height={height} />));
  cleanup = () => {
    act(() => root.unmount());
    container.remove();
  };
}

const box = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
const edge = () => document.querySelector<HTMLElement>('[role="separator"]')!;
const tall = () => box().getBoundingClientRect().height;
const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n');

async function drag(by: number) {
  const handle = edge();
  const { x, y } = handle.getBoundingClientRect();
  const at = (type: string, clientY: number) =>
    act(async () => {
      handle.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 1,
          pointerType: 'mouse',
          button: 0,
          buttons: type === 'pointerup' ? 0 : 1,
          clientX: x + 4,
          clientY,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  await at('pointerdown', y + 4);
  await at('pointermove', y + 4 - by / 2);
  await at('pointermove', y + 4 - by);
  await at('pointerup', y + 4 - by);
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
  // Typing and sending keeps it until the box empties.
  await type('hello');
  expect(tall()).toBe(Math.round(least + 200));
  await type('');
  expect(tall()).toBe(least);
  await type(lines(40));
  expect(tall()).toBe(Math.round(least + 200));

  cleanup();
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
