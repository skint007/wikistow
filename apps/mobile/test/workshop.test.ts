import { createAiSession } from '@wikistow/client';
import { pluginDraftRoutes } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import type { ApiClient } from '@wikistow/client/api';
import en from '../src/locales/en.json';
import { PluginRefusal, type CallPlace } from '../src/plugins.ts';
import {
  BuildQueue,
  openPhoneWorkshop,
  workshopWords,
  type BuildAsked,
  type RunAsked,
} from '../src/workshop.ts';

// The workshop on the phone (#1272): builds go to the build page once it
// says it's ready, and the preview's plugin is answered from the sample
// pages only.

const MANIFEST = {
  api: 1,
  id: 'greet',
  name: 'Greet',
  version: '1.0.0',
  ui: 'ui.js',
  script: 'script.js',
  styles: ['greet.css'],
  access: 'write',
  blocks: ['greet'],
  // As the build page sends a manifest, with the SDK's defaults filled in.
  themes: [],
};

/** ASCII text in base64url without padding, as the build page sends files. */
const toBase64 = (text: string) =>
  btoa(text).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');

/** What the build page says for `asked`: a build of its manifest, with these files' text. */
const builtFor = (asked: BuildAsked, hash = 'hash-a') =>
  JSON.stringify({
    type: 'built',
    id: asked.id,
    diagnostics: [],
    built: {
      manifest: JSON.parse(new Map(asked.texts).get('wikistow-plugin.json') ?? '{}'),
      files: ['greet.css', 'script.js', 'ui.js', 'wikistow-plugin.json'],
      hash,
      bytes: [
        ['ui.js', toBase64('export default {}')],
        ['script.js', toBase64('// script')],
        ['greet.css', toBase64('.greet{}')],
        ['wikistow-plugin.json', toBase64('{}')],
      ],
    },
  });

/** A build page's posts, each awaited as it comes. */
function page() {
  const sent: BuildAsked[] = [];
  let waiting: ((asked: BuildAsked) => void) | null = null;
  return {
    sent,
    post: (asked: BuildAsked) => {
      sent.push(asked);
      waiting?.(asked);
      waiting = null;
    },
    next: () => new Promise<BuildAsked>((resolve) => (waiting = resolve)),
  };
}

/** A call from the preview's page, naming the listing it runs (#1445). */
async function listed(phone: {
  plugins: { set: () => Promise<{ plugins: { plugin: { key: string } }[] }> };
}) {
  const key = (await phone.plugins.set()).plugins[0]?.plugin.key;
  if (!key) throw new Error('Nothing listed');
  return { pluginId: 'greet', version: key };
}

describe('BuildQueue', () => {
  it('sends nothing until the page says it is ready, then answers each build by number', async () => {
    const queue = new BuildQueue();
    const loaded = page();
    queue.loaded(loaded.post);
    const sending = loaded.next();
    const first = queue.build(new Map([['wikistow-plugin.json', '{}']]), new Map());
    // Its files are ready to go once `build` has read them: still nothing sent.
    await import('@wikistow/client');
    expect(loaded.sent).toHaveLength(0);
    await queue.heard(JSON.stringify({ type: 'ready' }));
    await queue.heard(builtFor(await sending));
    const result = await first;
    expect(result.built?.hash).toBe('hash-a');
    expect(new TextDecoder().decode(result.built?.bytes.get('ui.js'))).toBe('export default {}');
  });

  it('fails the builds a page had once it stops, and sends the next to the page loaded after', async () => {
    const queue = new BuildQueue();
    const before = page();
    queue.loaded(before.post);
    await queue.heard(JSON.stringify({ type: 'ready' }));
    const sending = before.next();
    const lost = queue.build(new Map(), new Map());
    await sending;
    queue.gone();
    expect((await lost).diagnostics[0]?.message).toBe('The plugin builder stopped.');
    const after = page();
    const next = queue.build(new Map([['wikistow-plugin.json', '{}']]), new Map());
    await import('@wikistow/client');
    queue.loaded(after.post);
    const again = after.next();
    await queue.heard(JSON.stringify({ type: 'ready' }));
    await queue.heard(builtFor(await again, 'hash-b'));
    expect((await next).built?.hash).toBe('hash-b');
    expect(before.sent).toHaveLength(1);
  });

  it('fails every build while the page says esbuild couldn’t start', async () => {
    const queue = new BuildQueue();
    queue.loaded(() => {});
    const waiting = queue.build(new Map(), new Map());
    await import('@wikistow/client');
    await queue.heard(JSON.stringify({ type: 'broken', message: 'No WebAssembly' }));
    expect((await waiting).built).toBeNull();
    expect((await queue.build(new Map(), new Map())).diagnostics[0]?.message).toBe(
      'No WebAssembly',
    );
  });
});

describe('workshopWords', () => {
  it('says what the assistant may read in English, whatever the language shown', () => {
    const shown = { ...en.workshop, modelNotBuilt: 'Version {{version}} hat nicht gebaut.' };
    const words = workshopWords(shown);
    expect(words.english('notBuilt', { version: 3 })).toBe('Version 3 didn’t build.');
    expect(words.said('tooLarge')).toBe(en.workshop.modelTooLarge);
  });
});

/** A workshop on a draft whose builds the test answers, as the build page would. */
async function workshopOn() {
  const api = {
    call: async (route: unknown) => {
      if (route === pluginDraftRoutes.getDraft)
        return {
          draft: { id: 'd', name: 'Greet', files: 1, updatedAt: '', from: null },
          files: [{ path: 'wikistow-plugin.json', text: JSON.stringify(MANIFEST) }],
        };
      if (route === pluginDraftRoutes.getDraftWorkshop) return { workshop: null, revision: 0 };
      throw new Error('Unexpected call');
    },
  } as unknown as ApiClient;
  const phone = await openPhoneWorkshop({
    api,
    draftId: 'd',
    sharedBy: null,
    words: en.workshop,
    errorMessage: () => 'failed',
    runtime: async () => 'frame runtime',
    askTrash: async () => true,
    // A model that never answers: these tests send it nothing.
    openSession: (options) =>
      createAiSession({
        ...options,
        baseUrl: 'http://ai.invalid',
        fetch: () => Promise.reject(new Error('No model in this test')),
      }),
    reference: async () => 'The SDK reference',
  });
  // The workshop's runtime, as its document says it started each build it is given.
  phone.runtime.loaded({ run: () => {}, shown: () => {} });
  const starting = phone.workshop.subscribe(() => {
    void phone.plugins.set().then(({ plugins }) => {
      const key = plugins[0]?.plugin.key;
      if (key) phone.runtime.heard({ type: 'started', keys: [key] });
    });
  });
  // The opening build, as the page is sent it.
  const asked = new Promise<BuildAsked>((resolve) => phone.builds.loaded(resolve));
  await phone.builds.heard(JSON.stringify({ type: 'ready' }));
  await phone.builds.heard(builtFor(await asked));
  await new Promise<void>((resolve) => {
    const check = () => {
      if (!phone.workshop.state().opening) {
        stop();
        resolve();
      }
    };
    const stop = phone.workshop.subscribe(check);
    check();
  });
  starting();
  return phone;
}

const place = (pageId: string, opened: string[] = []): CallPlace => ({
  page: { spaceId: 'workshop-samples', pageId },
  read: async () => ({ read: true }),
  open: (page) => void opened.push(page.pageId),
});

describe('WorkshopPlugins', () => {
  it('gives the page the version in the preview, with its files’ text, its app code once allowed', async () => {
    const phone = await workshopOn();
    const set = await phone.plugins.set();
    expect(set.runtime).toBe('frame runtime');
    expect(set.plugins.map(({ ui, script, styles }) => ({ ui, script, styles }))).toEqual([
      { ui: null, script: '// script', styles: ['.greet{}'] },
    ]);
    expect(set.plugins[0]?.access).toEqual([
      { spaceId: 'workshop-samples', folderId: null, access: 'write' },
    ]);
    const before = set.plugins[0]?.plugin.key;
    // Listed again, the same build keeps its key.
    expect((await phone.plugins.set()).plugins[0]?.plugin.key).toBe(before);
    await phone.workshop.allowAppCode(true);
    // Listed once both refreshes have passed: another key, so the page starts it afresh with its app code.
    const allowed = (await phone.plugins.set()).plugins[0];
    expect(allowed?.ui).toBe('export default {}');
    expect(allowed?.plugin.key).not.toBe(before);
    await phone.workshop.allowAppCode(false);
    // The same build as before, listed afresh: a key no call from before names.
    const again = (await phone.plugins.set()).plugins[0]?.plugin.key;
    expect(again).not.toBe(before);
    expect(again).not.toBe(allowed?.plugin.key);
    phone.end();
  });

  it('answers the plugin from the sample pages only', async () => {
    const phone = await workshopOn();
    const greet = await listed(phone);
    const sample = phone.workshop.samples.put({ title: 'Sample', markdown: 'Hi' });
    const read = (await phone.plugins.answer(
      greet,
      'pages.read',
      [{ spaceId: 'workshop-samples', pageId: sample.pageId }],
      place(sample.pageId),
    )) as { markdown: string };
    expect(read.markdown).toBe('Hi');
    await expect(
      phone.plugins.answer(
        greet,
        'pages.read',
        [{ spaceId: 'space-1', pageId: 'page-1' }],
        place(sample.pageId),
      ),
    ).rejects.toMatchObject({ code: 'not-found' });
    const made = (await phone.plugins.answer(
      greet,
      'pages.create',
      [{ spaceId: 'workshop-samples', folderId: null }, { title: 'Made' }],
      place(sample.pageId),
    )) as { pageId: string };
    expect(phone.workshop.samples.get().map(({ pageId }) => pageId)).toContain(made.pageId);
    phone.end();
  });

  it('makes the writes it makes as it starts in the workshop’s runtime only, once a listing (#1469)', async () => {
    const phone = await workshopOn();
    const sample = phone.workshop.samples.put({ title: 'Sample', markdown: '' });
    const first = await listed(phone);
    const claim = (from: { pluginId: string; version: string }, start: unknown) =>
      phone.plugins.answerRuntime(from, 'start.writes', [start]);
    // A sample page's start never makes them, before the runtime's or after.
    expect(
      await phone.plugins.answer(first, 'start.writes', ['sample-1'], place(sample.pageId)),
    ).toBe(false);
    expect(await claim(first, 'runtime-1')).toBe(true);
    expect(await claim(first, 'runtime-2')).toBe(false);
    expect(await claim(first, 'runtime-1')).toBe(true);
    expect(
      await phone.plugins.answer(first, 'start.writes', ['runtime-1'], place(sample.pageId)),
    ).toBe(false);
    await expect(claim(first, '')).rejects.toMatchObject({ code: 'invalid' });
    // Another listing, as its app code is allowed: started afresh, as the web's preview does.
    await phone.workshop.allowAppCode(true);
    const second = await listed(phone);
    await expect(claim(first, 'runtime-1')).rejects.toMatchObject({ code: 'unloaded' });
    expect(await claim(second, 'runtime-2')).toBe(true);
    phone.end();
    await expect(claim(second, 'runtime-2')).rejects.toMatchObject({ code: 'unloaded' });
  });

  it('refuses a change that isn’t text, and the samples stay as they were (#1472)', async () => {
    const phone = await workshopOn();
    const greet = await listed(phone);
    const sample = phone.workshop.samples.put({ title: 'Sample', markdown: 'Hi' });
    const page = { spaceId: 'workshop-samples', pageId: sample.pageId };
    const base = String(sample.revision);
    const calls: [string, unknown[]][] = [
      ['pages.saveDraft', [page, { base, title: null }]],
      ['pages.create', [{ spaceId: 'workshop-samples', folderId: null }, { title: 3 }]],
      ['pages.saveDrafts', [[{ page, base, markdown: { not: 'text' } }]]],
    ];
    for (const [call, args] of calls) {
      await expect(
        phone.plugins.answer(greet, call, args, place(sample.pageId)),
      ).rejects.toMatchObject({ code: 'invalid' });
    }
    expect(phone.workshop.samples.get()).toEqual([sample]);
    phone.end();
  });

  it('opens only a sample page, and refuses a plugin that isn’t running', async () => {
    const phone = await workshopOn();
    const greet = await listed(phone);
    const sample = phone.workshop.samples.put({ title: 'Sample', markdown: '' });
    const opened: string[] = [];
    await phone.plugins.answer(
      { pluginId: '', version: '' },
      'app.navigate',
      [{ kind: 'page', spaceId: 'workshop-samples', pageId: sample.pageId }],
      place(sample.pageId, opened),
    );
    expect(opened).toEqual([sample.pageId]);
    await expect(
      phone.plugins.answer(
        { pluginId: '', version: '' },
        'app.navigate',
        [{ kind: 'page', spaceId: 'space-1', pageId: 'page-1' }],
        place(sample.pageId, opened),
      ),
    ).rejects.toMatchObject({ code: 'unsupported' });
    await expect(
      phone.plugins.answer(
        { pluginId: 'other', version: greet.version },
        'pages.list',
        [],
        place(sample.pageId),
      ),
    ).rejects.toBeInstanceOf(PluginRefusal);
    // Turned off from the plugin: nothing runs in the preview.
    await phone.plugins.answer(greet, 'enable', [false], place(sample.pageId));
    expect(phone.workshop.state().running).toBeNull();
    await expect(
      phone.plugins.answer(greet, 'pages.list', [], place(sample.pageId)),
    ).rejects.toMatchObject({ code: 'unloaded' });
    phone.end();
  });
});

describe('WorkshopPlugins, by the listing a call names (#1445)', () => {
  /** A place whose handle reads wait until `go` runs, as the page's do, through the workshop. */
  function slowPlace(phone: Awaited<ReturnType<typeof workshopOn>>, pageId: string) {
    let go: () => void = () => {};
    const waited = new Promise<void>((resolve) => (go = resolve));
    const page = { spaceId: 'workshop-samples', pageId };
    const at: CallPlace = {
      page,
      read: async (from) => {
        await waited;
        return phone.plugins.readVersion(from, page, 'published');
      },
      open: () => {},
    };
    return { at, go };
  }

  it('refuses a call under way once app code is allowed or stopped', async () => {
    const phone = await workshopOn();
    const sample = phone.workshop.samples.put({ title: 'Sample', markdown: 'Hi' });
    const before = await listed(phone);
    // Started just before the switch: refused, never answered with the next build's caller.
    const read = phone.plugins.answer(
      before,
      'pages.read',
      [{ spaceId: 'workshop-samples', pageId: sample.pageId }],
      place(sample.pageId),
    );
    const allowing = phone.workshop.allowAppCode(true);
    await expect(read).rejects.toMatchObject({ code: 'unloaded' });
    await allowing;
    // Every later call naming it is refused; the build listed now is answered.
    await expect(
      phone.plugins.answer(before, 'pages.list', [], place(sample.pageId)),
    ).rejects.toMatchObject({ code: 'unloaded' });
    const allowed = await listed(phone);
    expect(allowed.version).not.toBe(before.version);
    const made = (await phone.plugins.answer(
      allowed,
      'pages.create',
      [{ spaceId: 'workshop-samples', folderId: null }, { title: 'Made' }],
      place(sample.pageId),
    )) as { pageId: string };
    expect(made.pageId).toBeTruthy();
    // Stopped again: its listing goes too, and the one listed after is another.
    const create = phone.plugins.answer(
      allowed,
      'pages.create',
      [{ spaceId: 'workshop-samples', folderId: null }, { title: 'Late' }],
      place(sample.pageId),
    );
    await phone.workshop.allowAppCode(false);
    await expect(create).rejects.toMatchObject({ code: 'unloaded' });
    expect(phone.workshop.samples.get().map(({ title }) => title)).not.toContain('Late');
    phone.end();
  });

  it('refuses a handle’s read whose answer comes after the switch', async () => {
    const phone = await workshopOn();
    const sample = phone.workshop.samples.put({ title: 'Sample', markdown: 'Hi' });
    const before = await listed(phone);
    const slow = slowPlace(phone, sample.pageId);
    const read = phone.plugins.answer(
      before,
      'handle.read',
      [{ spaceId: 'workshop-samples', pageId: sample.pageId }],
      slow.at,
    );
    // The next build is listed while the read waits, as a page asks again at once.
    await phone.workshop.allowAppCode(true);
    await listed(phone);
    slow.go();
    await expect(read).rejects.toMatchObject({ code: 'unloaded' });
    // Read for the build listed now, it is answered.
    const now = await listed(phone);
    const fresh = slowPlace(phone, sample.pageId);
    fresh.go();
    await expect(
      phone.plugins.answer(
        now,
        'handle.read',
        [{ spaceId: 'workshop-samples', pageId: sample.pageId }],
        fresh.at,
      ),
    ).resolves.toMatchObject({ markdown: 'Hi' });
    phone.end();
  });

  it('keeps settings and the preview as they are for a call from the build before', async () => {
    const phone = await workshopOn();
    const sample = phone.workshop.samples.put({ title: 'Sample', markdown: '' });
    const before = await listed(phone);
    const setting = phone.plugins.answer(
      before,
      'settings.set',
      [{ tone: 'loud' }],
      place(sample.pageId),
    );
    const turningOff = phone.plugins.answer(before, 'enable', [false], place(sample.pageId));
    await phone.workshop.allowAppCode(true);
    await expect(setting).rejects.toMatchObject({ code: 'unloaded' });
    await expect(turningOff).rejects.toMatchObject({ code: 'unloaded' });
    expect(phone.workshop.previewed()?.settings).toEqual({});
    // Still running, with its app code.
    expect(phone.workshop.state().running).not.toBeNull();
    expect((await phone.plugins.set()).plugins[0]?.ui).toBe('export default {}');
    phone.end();
  });

  it('refuses a call under way once another version is previewed, or none', async () => {
    const phone = await workshopOn();
    const sample = phone.workshop.samples.put({ title: 'Sample', markdown: '' });
    const first = await listed(phone);
    // A read under way while the draft is built again, into another version by another hash.
    const slow = slowPlace(phone, sample.pageId);
    const read = phone.plugins.answer(
      first,
      'handle.read',
      [{ spaceId: 'workshop-samples', pageId: sample.pageId }],
      slow.at,
    );
    const asked = new Promise<BuildAsked>((resolve) => phone.builds.loaded(resolve));
    await phone.builds.heard(JSON.stringify({ type: 'ready' }));
    // The runtime says it started the next build as soon as it is listed.
    const starting = phone.workshop.subscribe(() => {
      void phone.plugins.set().then(({ plugins }) => {
        const key = plugins[0]?.plugin.key;
        if (key) phone.runtime.heard({ type: 'started', keys: [key] });
      });
    });
    const building = phone.workshop.buildAndPreview(true);
    await phone.builds.heard(builtFor(await asked, 'hash-b'));
    await building;
    starting();
    slow.go();
    await expect(read).rejects.toMatchObject({ code: 'unloaded' });
    // The next build runs: what the first still asks is refused.
    expect(phone.workshop.state().running?.plugin?.key).not.toBe('hash-a');
    await expect(
      phone.plugins.answer(first, 'pages.list', [], place(sample.pageId)),
    ).rejects.toMatchObject({ code: 'unloaded' });
    const second = await listed(phone);
    const list = phone.plugins.answer(second, 'pages.list', [], place(sample.pageId));
    await phone.workshop.unload();
    await expect(list).rejects.toMatchObject({ code: 'unloaded' });
    expect((await phone.plugins.set()).plugins).toEqual([]);
    phone.end();
  });
});

describe('openPhoneWorkshop', () => {
  it('opens the workshop with its conversation, and ending closes both', async () => {
    const phone = await workshopOn();
    expect(phone.chat.workshop).toBe(phone.workshop);
    expect(phone.chat.session.state().status).not.toBe('closed');
    phone.end();
    expect(phone.chat.session.state().status).toBe('closed');
    expect(phone.workshop.state().phase).toBe('ended');
  });

  it('reports the blocks the version’s manifest claims, and the problem its runtime said', async () => {
    const phone = await workshopOn();
    phone.workshop.samples.put({
      title: 'Sample',
      markdown: '```plugin:greet/greet\nhi\n```',
    });
    const key = (await phone.plugins.set()).plugins[0]?.plugin.key ?? '';
    // One said of a build given before isn't this one's.
    const problems = (list: { key: string; problem: string }[]) =>
      phone.runtime.heard({ type: 'problems', problems: list });
    problems([{ key: 'draft-older', problem: 'An older build threw' }]);
    expect(((await phone.workshop.report()) as { problem: string | null }).problem).toBeNull();
    problems([{ key, problem: 'It threw as it started' }]);
    const report = (await phone.workshop.report()) as {
      problem: string | null;
      registered: { blocks: string[] };
      samples: { blocks: { block: string; drawn?: string }[] }[];
    };
    expect(report.problem).toBe('It threw as it started');
    expect(report.registered.blocks).toEqual(['plugin:greet/greet']);
    expect(report.samples.at(-1)?.blocks).toEqual([
      { block: 'plugin:greet/greet', drawn: 'by its view' },
    ]);
    phone.end();
  });
});

describe('the workshop’s runtime (#1439)', () => {
  /** The runtime's document, loaded: what it is asked to run, each answered as `said`. */
  async function loadedRuntime(phone: Awaited<ReturnType<typeof workshopOn>>) {
    const asked: RunAsked[] = [];
    phone.runtime.loaded({ run: (each) => asked.push(each), shown: () => {} });
    const { version } = await listed(phone);
    phone.runtime.heard({ type: 'set', keys: [version] });
    phone.runtime.heard({ type: 'started', keys: [version] });
    phone.runtime.heard({
      type: 'commands',
      commands: [{ pluginId: 'greet', id: 'stamp', title: 'Stamp', name: 'Greet' }],
    });
    return { asked, version };
  }

  it('runs a command on a sample in its draft, and is done once the document says so', async () => {
    const phone = await workshopOn();
    const sample = phone.workshop.samples.put({ title: 'Sample', markdown: 'Hi' });
    const { asked, version } = await loadedRuntime(phone);
    const running = phone.workshop.runCommand('stamp', sample.pageId);
    await Promise.resolve();
    expect(asked).toEqual([
      {
        id: 1,
        pluginId: 'greet',
        commandId: 'stamp',
        page: { spaceId: 'workshop-samples', pageId: sample.pageId },
        shown: { version: 'draft', revision: String(sample.outside) },
        // Run only by the build the preview runs.
        key: version,
      },
    ]);
    phone.runtime.heard({ type: 'commandDone', id: 1 });
    await running;
    const failing = phone.workshop.runCommand('stamp', sample.pageId);
    phone.runtime.heard({ type: 'commandDone', id: 2, error: 'It threw' });
    await expect(failing).rejects.toThrow('It threw');
    // Its document gone: what it ran fails, and nothing runs until another loads.
    const lost = phone.workshop.runCommand('stamp', sample.pageId);
    phone.runtime.gone();
    await expect(lost).rejects.toThrow();
    await expect(phone.workshop.runCommand('stamp', sample.pageId)).rejects.toMatchObject({
      code: 'unloaded',
    });
    phone.end();
  });

  it('lists the commands, for the report too, only once it runs the listing the preview runs', async () => {
    const phone = await workshopOn();
    await loadedRuntime(phone);
    expect(phone.runtime.commands().map(({ id }) => id)).toEqual(['stamp']);
    const report = (await phone.workshop.report()) as { registered: { commands: unknown[] } };
    expect(report.registered.commands).toEqual([{ id: 'stamp', title: 'Stamp' }]);
    // Another build runs: none, and none run, until the document has it in place.
    await phone.workshop.allowAppCode(true);
    const next = await listed(phone);
    expect(phone.runtime.commands()).toEqual([]);
    const sample = phone.workshop.samples.put({ title: 'Sample', markdown: '' });
    await expect(phone.workshop.runCommand('stamp', sample.pageId)).rejects.toMatchObject({
      code: 'unloaded',
    });
    let started = false;
    const waiting = phone.workshop.preview.started('greet').then(() => (started = true));
    phone.runtime.heard({ type: 'set', keys: [next.version] });
    expect(phone.runtime.commands().map(({ id }) => id)).toEqual(['stamp']);
    // Started only once its start has finished, however long after it is in place.
    await Promise.resolve();
    expect(started).toBe(false);
    phone.runtime.heard({ type: 'started', keys: [next.version] });
    await waiting;
    phone.end();
  });

  it('reads and edits any sample through a command’s handle, on top of what it read', async () => {
    const phone = await workshopOn();
    const sample = phone.workshop.samples.put({ title: 'Sample', markdown: 'Hi' });
    const { version } = await loadedRuntime(phone);
    const from = { pluginId: 'greet', version };
    const page = { spaceId: 'workshop-samples', pageId: sample.pageId };
    const read = (await phone.plugins.answerRuntime(from, 'handle.read', [
      page,
      { version: 'draft', revision: '0' },
    ])) as { markdown: string; revision: string };
    expect(read.markdown).toBe('Hi');
    const saved = (await phone.plugins.answerRuntime(from, 'handle.edit', [
      page,
      read.revision,
      { markdown: 'Hi. Stamped.' },
    ])) as { revision: string };
    expect(phone.workshop.samples.get().find((one) => one.pageId === sample.pageId)?.markdown).toBe(
      'Hi. Stamped.',
    );
    // On top of a revision it didn't read: a conflict, as in a draft.
    await expect(
      phone.plugins.answerRuntime(from, 'handle.edit', [page, read.revision, { markdown: 'No' }]),
    ).rejects.toMatchObject({ code: 'conflict' });
    await phone.plugins.answerRuntime(from, 'handle.edit', [page, saved.revision, { title: 'T' }]);
    // Only a change as the SDK types it, as the store checks it (#1472): the sample stays as it is.
    for (const bad of [{ title: null }, { markdown: 3 }, { data: [undefined] }, 'text']) {
      await expect(
        phone.plugins.answerRuntime(from, 'handle.edit', [page, saved.revision, bad]),
      ).rejects.toMatchObject({ code: 'invalid' });
    }
    // Only a sample.
    await expect(
      phone.plugins.answerRuntime(from, 'handle.read', [{ spaceId: 'space-1', pageId: 'p' }, null]),
    ).rejects.toMatchObject({ code: 'invalid' });
    // A build before: refused, and the sample stays as it is.
    await phone.workshop.allowAppCode(true);
    await expect(
      phone.plugins.answerRuntime(from, 'handle.edit', [page, null, { markdown: 'Late' }]),
    ).rejects.toMatchObject({ code: 'unloaded' });
    expect(phone.workshop.samples.get().find((one) => one.pageId === sample.pageId)?.title).toBe(
      'T',
    );
    phone.end();
  });

  it('says a sample a command trashed isn’t there, as the web’s handle does', async () => {
    const phone = await workshopOn();
    const sample = phone.workshop.samples.put({ title: 'Sample', markdown: 'Hi' });
    const { version } = await loadedRuntime(phone);
    const from = { pluginId: 'greet', version };
    const page = { spaceId: 'workshop-samples', pageId: sample.pageId };
    await phone.plugins.answerRuntime(from, 'pages.trash', [[page]]);
    await expect(
      phone.plugins.answerRuntime(from, 'handle.read', [page, { version: 'draft' }]),
    ).rejects.toMatchObject({ code: 'not-found' });
    phone.end();
  });

  it('tells its document the sample shown, there now and in each document loaded after', async () => {
    const phone = await workshopOn();
    const shown: unknown[] = [];
    phone.runtime.loaded({ run: () => {}, shown: (page) => shown.push(page) });
    const page = { spaceId: 'workshop-samples', pageId: 'sample-a' };
    phone.runtime.show(page);
    phone.runtime.show(page);
    phone.runtime.show(null);
    phone.runtime.show(page);
    const after: unknown[] = [];
    phone.runtime.loaded({ run: () => {}, shown: (each) => after.push(each) });
    expect(shown).toEqual([null, page, null, page]);
    expect(after).toEqual([page]);
    phone.end();
  });

  it('opens a sample in the preview as a command navigates to one', async () => {
    const phone = await workshopOn();
    const sample = phone.workshop.samples.put({ title: 'Sample', markdown: '' });
    const opened: string[] = [];
    phone.plugins.onOpened((pageId) => opened.push(pageId));
    await phone.plugins.answerRuntime({ pluginId: '', version: '' }, 'app.navigate', [
      { kind: 'page', spaceId: 'workshop-samples', pageId: sample.pageId },
    ]);
    expect(opened).toEqual([sample.pageId]);
    phone.end();
  });
});
