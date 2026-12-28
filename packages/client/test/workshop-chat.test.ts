import { pluginDraftRoutes } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import { createAiSession } from '../src/ai.ts';
import type { ApiClient } from '../src/api/client.ts';
import { WorkshopChat, WorkshopModel, type WorkshopPreview } from '../src/workshop/index.ts';

// The workshop's conversation as every app runs it (#1272): Clear
// conversation is the chat's own, so no screen can send meanwhile, and a
// workshop opened on the draft after reads only once it has landed.

/** A server with one empty draft, whose Clear answers when the test lets it. */
function server() {
  let land!: () => void;
  const cleared = new Promise<void>((resolve) => (land = resolve));
  const asked: string[] = [];
  let lost = false;
  const api = {
    call: async (route: unknown) => {
      if (route === pluginDraftRoutes.getDraft) {
        asked.push('getDraft');
        return { draft: { id: 'd', name: 'D', files: 0, updatedAt: '', from: null }, files: [] };
      }
      if (route === pluginDraftRoutes.getDraftWorkshop) {
        asked.push('getDraftWorkshop');
        return { workshop: null, revision: 0 };
      }
      if (route === pluginDraftRoutes.clearDraftWorkshop) {
        asked.push('clear');
        await cleared;
        asked.push('cleared');
        return {};
      }
      if (route === pluginDraftRoutes.putDraftWorkshop) {
        asked.push('put');
        if (lost) throw new Error('No answer');
        return { revision: 1 };
      }
      throw new Error('Unexpected call');
    },
  } as unknown as ApiClient;
  return { api, asked, land, lose: (now: boolean) => (lost = now) };
}

const preview: WorkshopPreview = {
  refresh: async () => {},
  started: async () => {},
  stop: () => {},
  get: () => ({ plugins: [], commands: [], blocks: new Map(), inline: new Map(), regions: {} }),
  blockResults: async () => null,
  deliver: () => {},
  runCommand: async () => {},
  indexChanged: () => {},
};

function chatOn(api: ApiClient) {
  return new WorkshopChat({
    draftId: 'd',
    api,
    workshop: (after) => {
      const workshop = new WorkshopModel({
        draftId: 'd',
        ...(after && { after }),
        api,
        words: { said: (key) => key, english: (key) => key },
        errorMessage: () => 'failed',
        build: async () => ({ diagnostics: [], built: null }),
        askTrash: async () => false,
      });
      workshop.open(preview);
      return workshop;
    },
    openSession: (options) =>
      createAiSession({
        ...options,
        baseUrl: 'http://ai.invalid',
        fetch: () => Promise.reject(new Error('No model in this test')),
      }),
    reference: () => 'reference',
    readPage: () => Promise.reject(new Error('No pages')),
    words: { tooLong: () => 'tooLong', notKept: (why) => why, stillWriting: () => 'stillWriting' },
    errorMessage: () => 'failed',
  });
}

describe('WorkshopChat', () => {
  it('sends nothing while Clear conversation is under way, and says so to whoever watches', async () => {
    const { api, land } = server();
    const chat = chatOn(api);
    await chat.workshop.kept;
    const seen: boolean[] = [];
    chat.subscribe(() => seen.push(chat.clearing()));
    const clearing = chat.clear();
    expect(chat.clearing()).toBe(true);
    await expect(chat.send('Make it blue', 'ai.test')).rejects.toThrow('stillWriting');
    land();
    await clearing;
    expect(chat.clearing()).toBe(false);
    expect(seen).toContain(true);
    expect(seen.at(-1)).toBe(false);
    chat.close();
  });

  it('opens the next workshop on the draft only once a Clear under way has landed', async () => {
    const first = server();
    const chat = chatOn(first.api);
    await chat.workshop.kept;
    const clearing = chat.clear().catch(() => {});
    // Left while it clears, and opened again.
    chat.close();
    const again = chatOn(first.api);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const readsBefore = first.asked.filter((each) => each === 'getDraftWorkshop').length;
    first.land();
    await clearing;
    await again.workshop.kept;
    const order = first.asked.slice(first.asked.indexOf('cleared'));
    // What it keeps is read after the Clear landed, not before.
    expect(order).toContain('getDraftWorkshop');
    expect(first.asked.filter((each) => each === 'getDraftWorkshop').length).toBe(readsBefore + 1);
    again.close();
  });

  it('keeps what changed last at once for a reload, and says when it can’t (#1753)', async () => {
    const { api, asked, lose } = server();
    const chat = chatOn(api);
    await chat.workshop.kept;
    const sample = (title: string) => chat.workshop.samples.put({ title, markdown: title });
    sample('One');
    // Not yet: a moment after the last change.
    expect(asked).not.toContain('put');
    expect(await chat.keepNow()).toBe(true);
    expect(asked.filter((each) => each === 'put')).toHaveLength(1);
    // One changed while the first is on its way goes too.
    sample('More');
    const keeping = chat.keepNow();
    await Promise.resolve();
    sample('Late');
    expect(await keeping).toBe(true);
    expect(asked.filter((each) => each === 'put')).toHaveLength(3);
    lose(true);
    sample('Two');
    expect(await chat.keepNow()).toBe(false);
    lose(false);
    expect(await chat.keepNow()).toBe(true);
    chat.close();
  });
});
