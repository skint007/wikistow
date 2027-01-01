// The page chat's message box on an iPad with a keyboard (#1982), where
// ProseMirror holds Enter back and gives one of its own making later,
// which doesn't say whether Shift was down.
import type { ClientContext, UnlockedVault } from '@wikistow/client';
import type { ChatMessage } from '@wikistow/client/assistant';
import { act, createRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser/context';
import { vaultStore } from '../src/vault/store.ts';
import { settle } from './settle.ts';
import '../src/styles/app.css';

// Before ProseMirror loads, as it asks once which browser it is in.
vi.hoisted(() => {
  Object.defineProperty(navigator, 'vendor', { value: 'Apple Computer, Inc.' });
  Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 });
});
const { MentionBox } = await import('../src/ai/mention-box.tsx');

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vaultStore.unlock({} as ClientContext, {} as UnlockedVault);

let cleanup = () => {};
afterEach(() => cleanup());

it('starts a line on Shift+Enter, and sends on Enter', async () => {
  const onSend = vi.fn();
  let message: ChatMessage = [];
  function Box() {
    const [now, setNow] = useState<ChatMessage>([]);
    message = now;
    return (
      <MentionBox
        message={now}
        onMessage={setNow}
        onSend={() => onSend(now)}
        load={async () => []}
        label="Message"
        placeholder="Ask"
        disabled={false}
        box={createRef()}
        content={createRef()}
        style={undefined}
        className="w-80"
      />
    );
  }
  const container = document.createElement('div');
  document.body.prepend(container);
  const root = createRoot(container);
  await act(async () => root.render(<Box />));
  cleanup = () => {
    act(() => root.unmount());
    container.remove();
  };
  container.querySelector<HTMLElement>('[aria-label="Message"]')!.focus();
  await act(() => userEvent.keyboard('one{Shift>}{Enter}{/Shift}two'));
  // Past the time after which ProseMirror gives its own Enter.
  await settle(300, { act: true });
  expect(onSend).not.toHaveBeenCalled();
  expect(message).toEqual(['one\ntwo']);
  await act(() => userEvent.keyboard('{Enter}'));
  await settle(300, { act: true });
  expect(onSend).toHaveBeenCalledWith(['one\ntwo']);
});
