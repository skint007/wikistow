// Opening a draft's workshop in place of the one open (#1450): the new one
// waits for what the last left on its way only if that closed first.
import type { ClientContext, UnlockedVault } from '@wikistow/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { chatStore } from '../src/ai/chat.ts';
import { vaultStore } from '../src/vault/store.ts';
import { openWorkshop } from '../src/workshop/drafts.tsx';

const order = vi.hoisted((): string[] => []);
vi.mock('../src/workshop/workshop-chat.ts', () => ({
  WorkshopChat: class {
    readonly draftId: string;
    constructor(draftId: string) {
      this.draftId = draftId;
      order.push(`open ${draftId}`);
    }
    close() {
      order.push(`close ${this.draftId}`);
    }
  },
}));

vaultStore.unlock({} as ClientContext, {} as UnlockedVault);
afterEach(() => chatStore.end());

it('closes the workshop open now before it opens another', () => {
  openWorkshop('first');
  openWorkshop('second');
  expect(order).toEqual(['open first', 'close first', 'open second']);
  expect(chatStore.get().open).toBe(true);
});
