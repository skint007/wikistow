import { pluginDraftRoutes } from '@wikistow/contracts';
import { MANIFEST_FILE } from '@wikistow/plugin-sdk/manifest';
import { describe, expect, it } from 'vite-plus/test';
import type { ApiClient } from '../src/api/client.ts';
import {
  SAMPLE_SPACE,
  WorkshopModel,
  type BuildResult,
  type WorkshopPreview,
} from '../src/workshop/index.ts';

// The workshop as every app runs it (#1272): the draft read, built and
// previewed by version, with the app's builder and preview as ports.

const MANIFEST = {
  api: 1,
  id: 'greet',
  name: 'Greet',
  version: '1.0.0',
  ui: 'ui.js',
  access: 'read',
  blocks: ['greet'],
};

const draft = (files: number): pluginDraftRoutes.DraftSummary =>
  ({
    id: 'draft-1',
    name: 'Greet',
    files,
    updatedAt: '2026-12-19T10:00:00.000Z',
    from: null,
  }) as unknown as pluginDraftRoutes.DraftSummary;

/** A server with one draft, its files, and what it keeps of its workshop. */
function server({
  files = [[MANIFEST_FILE, JSON.stringify(MANIFEST)]] as [string, string][],
  kept = null as unknown,
} = {}) {
  const calls: string[] = [];
  const api = {
    call: async (route: unknown) => {
      if (route === pluginDraftRoutes.getDraft) {
        calls.push('getDraft');
        return { draft: draft(files.length), files: files.map(([path, text]) => ({ path, text })) };
      }
      if (route === pluginDraftRoutes.getDraftWorkshop) {
        calls.push('getDraftWorkshop');
        return { workshop: kept, revision: 3 };
      }
      if (route === pluginDraftRoutes.putDraftBuild) throw new Error('No upload on this device');
      throw new Error('Unexpected call');
    },
  } as unknown as ApiClient;
  return { api, calls };
}

/** A builder whose next answers are given by the test, by hash, or failing with `message`. */
function builder() {
  const next: (string | { fails: string })[] = [];
  const asked: ReadonlyMap<string, string>[] = [];
  let hold: Promise<void> | null = null;
  const build = async (texts: ReadonlyMap<string, string>): Promise<BuildResult> => {
    asked.push(texts);
    if (hold) await hold;
    const answer = next.shift() ?? 'hash-a';
    if (typeof answer !== 'string')
      return {
        diagnostics: [
          { severity: 'error', file: null, line: null, column: null, message: answer.fails },
        ],
        built: null,
      };
    const manifest = JSON.parse(texts.get(MANIFEST_FILE) ?? '{}');
    return {
      diagnostics: [],
      built: {
        manifest,
        files: [MANIFEST_FILE],
        hash: answer,
        bytes: new Map([[MANIFEST_FILE, new TextEncoder().encode('{}')]]),
      },
    };
  };
  return {
    build,
    next,
    asked,
    holdUntil: (wait: Promise<void>) => {
      hold = wait;
    },
  };
}

/** A preview that counts what it is asked. */
function preview() {
  const said: string[] = [];
  const port: WorkshopPreview = {
    refresh: async () => void said.push('refresh'),
    started: async (id) => void said.push(`started ${id}`),
    stop: () => void said.push('stop'),
    get: () => ({ plugins: [], commands: [], blocks: new Map(), inline: new Map(), regions: {} }),
    blockResults: async () => null,
    deliver: () => {},
    runCommand: async () => {},
    indexChanged: () => void said.push('index'),
  };
  return { port, said };
}

const words = {
  said: (key: string) => `said ${key}`,
  english: (key: string, values?: Record<string, string | number>) =>
    `${key}${values?.['version'] === undefined ? '' : ` ${values['version']}`}`,
};

function open(options: Parameters<typeof server>[0] = {}) {
  const { api, calls } = server(options);
  const builds = builder();
  const shown = preview();
  const workshop = new WorkshopModel({
    draftId: 'draft-1',
    api,
    words,
    errorMessage: (error) => (error instanceof Error ? error.message : 'failed'),
    build: builds.build,
    askTrash: async () => false,
  });
  return { workshop, builds, shown, calls, start: () => workshop.open(shown.port) };
}

/** Until the workshop has opened: its draft read, built, and what built previewed. */
const opened = (workshop: WorkshopModel) =>
  new Promise<void>((resolve) => {
    const check = () => {
      const { opening, phase } = workshop.state();
      if (!opening || phase === 'failed') {
        stop();
        resolve();
      }
    };
    const stop = workshop.subscribe(check);
    check();
  });

describe('WorkshopModel', () => {
  it('reads the draft, builds it as version 1 and previews it', async () => {
    const { workshop, shown, calls, start } = open();
    start();
    await opened(workshop);
    const { versions, running, phase } = workshop.state();
    expect(phase).toBe('ready');
    expect(calls).toEqual(['getDraft', 'getDraftWorkshop']);
    expect(versions.map(({ version, hash }) => [version, hash])).toEqual([[1, 'hash-a']]);
    expect(running?.version).toBe(1);
    expect(shown.said).toContain('refresh');
    expect(shown.said).toContain('started greet');
  });

  it('runs the version without its app code until the person allows it', async () => {
    const { workshop, start } = open();
    start();
    await opened(workshop);
    const before = workshop.previewed();
    expect(before?.plugin.manifest.ui).toBeUndefined();
    expect(before?.access).toEqual({
      greet: [{ spaceId: SAMPLE_SPACE, folderId: null, access: 'read' }],
    });
    await workshop.allowAppCode(true);
    expect(workshop.previewed()?.plugin.manifest.ui).toBe('ui.js');
  });

  it('keeps the settings a plugin sets in the workshop, from one version to the next', async () => {
    const { workshop, builds, start } = open();
    start();
    await opened(workshop);
    workshop.setSettings('greet', { tone: 'warm' });
    builds.next.push('hash-b');
    await workshop.buildAndPreview();
    expect(workshop.state().running?.version).toBe(2);
    expect(workshop.previewed()?.settings).toEqual({ greet: { tone: 'warm' } });
  });

  it('takes a build like the newest kept version as that version, now with its build', async () => {
    const kept = {
      kept: 1,
      messages: [],
      turns: [],
      toldCopy: false,
      versions: [
        {
          version: 1,
          diagnostics: [],
          hash: 'hash-old',
          plugin: { name: 'Greet', version: '0.9.0' },
        },
        {
          version: 2,
          diagnostics: [],
          hash: 'hash-a',
          plugin: { name: 'Greet', version: '1.0.0' },
        },
      ],
      samples: [{ pageId: 'sample-1', title: 'Kept', markdown: 'Hi', data: null }],
      made: 1,
    };
    const { workshop, start } = open({ kept });
    start();
    await opened(workshop);
    const { versions, running } = workshop.state();
    expect(versions.map(({ version, history }) => [version, history?.version ?? null])).toEqual([
      [1, '0.9.0'],
      [2, null],
    ]);
    expect(running?.version).toBe(2);
    expect(workshop.samples.get().map(({ title }) => title)).toEqual(['Kept']);
    // One from before can't be previewed again: its build isn't kept.
    await expect(workshop.load(1)).rejects.toThrow('fromBefore 1');
  });

  it('leaves the preview on the last version that built when a build fails', async () => {
    const { workshop, builds, start } = open();
    start();
    await opened(workshop);
    builds.next.push({ fails: 'src/ui.tsx: Expected ";"' });
    await workshop.buildAndPreview();
    const { versions, running } = workshop.state();
    expect(versions.map(({ version, plugin }) => [version, plugin !== null])).toEqual([
      [1, true],
      [2, false],
    ]);
    expect(running?.version).toBe(1);
    await expect(workshop.load(2)).rejects.toThrow('notPreviewable 2');
  });

  it('makes no version of a build stopped while it ran', async () => {
    const { workshop, builds, start } = open();
    start();
    await opened(workshop);
    let release!: () => void;
    builds.holdUntil(new Promise<void>((resolve) => (release = resolve)));
    const building = workshop.build();
    expect(workshop.state().building).toBe(true);
    workshop.stop();
    release();
    expect(await building).toBeNull();
    expect(workshop.state().versions).toHaveLength(1);
    expect(workshop.state().building).toBe(false);
  });

  it('runs nothing once unloaded, and nothing more once ended', async () => {
    const { workshop, shown, start } = open();
    start();
    await opened(workshop);
    await workshop.unload();
    expect(workshop.previewed()).toBeNull();
    workshop.end();
    expect(workshop.state().phase).toBe('ended');
    expect(shown.said.at(-1)).toBe('stop');
  });

  it('builds nothing for a draft with no files', async () => {
    const { workshop, builds, start } = open({ files: [] });
    start();
    await opened(workshop);
    expect(builds.asked).toHaveLength(0);
    expect(workshop.state().versions).toEqual([]);
  });

  it('says why it couldn’t open a draft the server doesn’t give', async () => {
    const api = {
      call: async () => {
        throw new Error('Not found');
      },
    } as unknown as ApiClient;
    const workshop = new WorkshopModel({
      draftId: 'gone',
      api,
      words,
      errorMessage: () => 'It’s gone',
      build: builder().build,
      askTrash: async () => false,
    });
    workshop.open(preview().port);
    await opened(workshop);
    expect(workshop.state()).toMatchObject({ phase: 'failed', failure: 'It’s gone' });
    expect(await workshop.kept).toEqual({ status: 'failed' });
  });
});
