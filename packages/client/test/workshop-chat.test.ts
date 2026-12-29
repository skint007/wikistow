import { pluginDraftRoutes } from '@wikistow/contracts';
import { describe, expect, it, vi } from 'vite-plus/test';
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
  let refused = false;
  let write!: () => void;
  const written = new Promise<void>((resolve) => (write = resolve));
  const draft = { id: 'd', name: 'D', files: 0, updatedAt: '', from: null };
  const api = {
    call: async (route: unknown) => {
      if (route === pluginDraftRoutes.changeDraft) {
        asked.push('write');
        await written;
        asked.push('written');
        return { draft };
      }
      if (route === pluginDraftRoutes.getDraft) {
        asked.push('getDraft');
        return { draft, files: [] };
      }
      if (route === pluginDraftRoutes.getDraftWorkshop) {
        asked.push('getDraftWorkshop');
        return { workshop: null, revision: 0 };
      }
      if (route === pluginDraftRoutes.clearDraftWorkshop) {
        asked.push('clear');
        await cleared;
        if (refused) throw new Error('Offline');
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
  const lose = (now: boolean) => (lost = now);
  return { api, asked, land, write, lose, refuseClear: () => (refused = true) };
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

/** A model that writes two files in one step, then would say it is done. */
const writesTwo = () => {
  const call = (id: string, path: string) => ({
    type: 'tool-call',
    call: { id, name: 'write_file', input: { path, content: 'text' } },
  });
  const replies = [
    [call('a', 'src/a.ts'), call('b', 'src/b.ts'), { type: 'finish', reason: 'tool-calls' }],
    [
      { type: 'text', text: 'Done' },
      { type: 'finish', reason: 'stop' },
    ],
  ];
  return () =>
    Promise.resolve(
      new Response((replies.shift() ?? []).map((event) => `${JSON.stringify(event)}\n`).join('')),
    );
};

/** Long enough for everything that waits on nothing the test holds. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 0));

function chatOn(
  api: ApiClient,
  model: () => Promise<Response> = () => Promise.reject(new Error('No model in this test')),
) {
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
        fetch: model,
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
    await quiet();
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

  it('opens after a Clear under way however often the draft was reopened since (#1450)', async () => {
    const { api, asked, land } = server();
    const chat = chatOn(api);
    await chat.workshop.kept;
    const clearing = chat.clear();
    chat.close();
    // Opened and left again before the Clear lands, then opened once more.
    chatOn(api).close();
    const again = chatOn(api);
    await quiet();
    land();
    await clearing;
    await again.workshop.kept;
    const cleared = asked.indexOf('cleared');
    expect(asked.lastIndexOf('getDraftWorkshop')).toBeGreaterThan(cleared);
    // Only the first opening read before it.
    expect(asked.slice(0, cleared).filter((each) => each === 'getDraftWorkshop')).toHaveLength(1);
    again.close();
  });

  it('stops the reply as Clear starts, and waits for a file it was writing (#1450)', async () => {
    const { api, asked, land, write } = server();
    const chat = chatOn(api, writesTwo());
    await chat.workshop.kept;
    const sending = chat.send('Write them', 'ai.test');
    await vi.waitFor(() => expect(asked).toContain('write'));
    land();
    let done = false;
    const clearing = chat.clear().then(() => (done = true));
    expect(chat.session.state().status).toBe('idle');
    await quiet();
    // The file on its way may still land, so the draft isn't ready to read.
    expect(done).toBe(false);
    write();
    await Promise.all([clearing, sending]);
    // The second file was never sent, nor anything of the conversation kept.
    expect(asked.filter((each) => each === 'write')).toHaveLength(1);
    expect(asked).not.toContain('put');
    chat.close();
  });

  it('keeps what was said once a Clear failed, the reply it stopped included (#1450)', async () => {
    const { api, asked, land, write, refuseClear } = server();
    const chat = chatOn(api, writesTwo());
    await chat.workshop.kept;
    const sending = chat.send('Write them', 'ai.test');
    await vi.waitFor(() => expect(asked).toContain('write'));
    refuseClear();
    land();
    write();
    vi.useFakeTimers();
    try {
      await expect(chat.clear()).rejects.toThrow('Offline');
      await sending;
      expect(asked).not.toContain('put');
      await vi.runAllTimersAsync();
      expect(asked).toContain('put');
    } finally {
      vi.useRealTimers();
    }
    chat.close();
  });

  it.each([
    ['ended', false],
    ['cleared', true],
  ])(
    'reads the draft only once a file the workshop %s was writing has landed (#1450)',
    async (_how, clears) => {
      const { api, asked, land, write } = server();
      const chat = chatOn(api, writesTwo());
      await chat.workshop.kept;
      const sending = chat.send('Write them', 'ai.test');
      await vi.waitFor(() => expect(asked).toContain('write'));
      if (clears) void chat.clear();
      chat.close();
      const again = chatOn(api);
      land();
      await quiet();
      expect(asked.filter((each) => each === 'getDraft')).toHaveLength(1);
      write();
      await again.workshop.kept;
      await sending;
      expect(asked.lastIndexOf('getDraft')).toBeGreaterThan(asked.indexOf('written'));
      again.close();
    },
  );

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
