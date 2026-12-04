import type { ClientContext, UnlockedVault } from '@wikistow/client';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { ChatComposer } from '../src/ai/chat-composer.tsx';
import { Input } from '../src/components/ui/input.tsx';
import { vaultStore } from '../src/vault/store.ts';

// Enter sends, but not the Enter that ends an IME's composition (#837):
// Safari sends that one with `isComposing` false, and key code 229.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// The box keeps its height per account.
vaultStore.unlock({} as ClientContext, {} as UnlockedVault);

let cleanup = () => {};
afterEach(() => cleanup());

async function show(node: React.ReactNode) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(node));
  cleanup = () => {
    act(() => root.unmount());
    container.remove();
  };
}

const COMPOSED = [{ isComposing: true }, { keyCode: 229 }];
const key = (target: Element, init: KeyboardEventInit) =>
  act(async () => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }),
    );
  });

function Composer({ onSend }: { onSend: () => void }) {
  const [text, setText] = useState('こんにちは');
  return (
    <ChatComposer
      text={text}
      onText={setText}
      placeholder="Message"
      error={null}
      working={false}
      running={false}
      canSend
      onSend={onSend}
      onStop={() => {}}
    />
  );
}

it('sends a chat message on Enter, not on one that ends composing, nor Shift+Enter', async () => {
  const onSend = vi.fn();
  await show(<Composer onSend={onSend} />);
  const box = document.querySelector('textarea[aria-label="Message"]')!;
  for (const composed of COMPOSED) await key(box, composed);
  await key(box, { shiftKey: true });
  expect(onSend).not.toHaveBeenCalled();
  await key(box, {});
  expect(onSend).toHaveBeenCalledTimes(1);
});

it('gives a field’s Enter to onEnter, after its own keys, unless composing or taken', async () => {
  const onEnter = vi.fn();
  const taken = { now: false };
  await show(
    <Input
      aria-label="Name"
      onKeyDown={(event) => {
        if (taken.now) event.preventDefault();
      }}
      onEnter={onEnter}
    />,
  );
  const field = document.querySelector('input[aria-label="Name"]')!;
  for (const composed of COMPOSED) await key(field, composed);
  expect(onEnter).not.toHaveBeenCalled();
  taken.now = true;
  await key(field, {});
  expect(onEnter).not.toHaveBeenCalled();
  taken.now = false;
  await key(field, {});
  expect(onEnter).toHaveBeenCalledTimes(1);
});
