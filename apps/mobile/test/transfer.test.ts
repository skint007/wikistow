import type { ImportFile, importOperations, ImportSource } from '@wikistow/client';
import { describe, expect, it } from 'vite-plus/test';
import {
  doneStatus,
  exportSummary,
  exportToFile,
  foundStatus,
  ImportFlow,
  MAX_IMPORT_BYTES,
  readInChunks,
  ReadStopped,
  ReadTooLarge,
  type ImportOperations,
  type Picked,
} from '../src/transfer.ts';
import { wordsFor } from '../src/words.ts';

const words = wordsFor('en');

const source = (notes: number, extra: Partial<ImportSource> = {}): ImportSource =>
  ({
    format: 'obsidian',
    notes: Array.from({ length: notes }, (_, i) => ({ key: `n${i}` })),
    folders: [],
    files: new Map(),
    encrypted: 0,
    ...extra,
  }) as unknown as ImportSource;

const summary = (pages: number): importOperations.ImportSummary => ({
  folders: 1,
  pages: Array.from({ length: pages }, (_, i) => ({
    path: `p${i}.md`,
    pageId: `p${i}` as never,
    title: 'T',
  })),
  existing: 0,
  attachments: 0,
  unresolved: [],
  skipped: [],
  encrypted: 0,
});

class Stopped extends Error {
  readonly unfinished: number;
  constructor(unfinished: number) {
    super('Import stopped');
    this.unfinished = unfinished;
  }
}

/** Something that settles when told to, as a picker or a request does. */
function later<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A flow whose operations a test sets, each by default as a phone would answer. */
function flowWith(given: Partial<ImportOperations> = {}) {
  const signedOut: string[] = [];
  const operations: ImportOperations = {
    pick: async () => ({ size: 10, bytes: async () => new Uint8Array(10), release: () => {} }),
    archiveFiles: () => [{ path: 'a.md', size: 1, read: async () => new Uint8Array() }],
    importFromOf: async () => 'obsidian',
    readImport: async () => source(2),
    importNotes: async () => summary(2),
    stoppedWith: (error) => (error instanceof Stopped ? error.unfinished : null),
    failure: (error) =>
      error instanceof Error && error.message === 'signed out' ? null : 'It failed.',
    signOut: () => signedOut.push('out'),
    ...given,
  };
  return { flow: new ImportFlow(operations, words), signedOut };
}

describe('the import’s steps', () => {
  it('reads the chosen file, says what it found, then imports it', async () => {
    const { flow } = flowWith();
    await flow.choose();
    expect(flow.get().stage.kind).toBe('found');
    await flow.start();
    const { stage } = flow.get();
    expect(stage.kind === 'done' && stage.summary.pages.length).toBe(2);
  });

  it('reads a file picked before a lock as one just picked, with no picker', async () => {
    let pickers = 0;
    const released: string[] = [];
    const { flow } = flowWith({
      pick: async () => {
        pickers++;
        return null;
      },
    });
    const kept: Picked = {
      size: 10,
      bytes: async () => new Uint8Array(10),
      release: () => released.push('kept'),
    };
    await flow.choose(kept);
    expect(pickers).toBe(0);
    expect(flow.get().stage.kind).toBe('found');
    expect(released).toEqual(['kept']);
    // Given while it can't take one: let go of, unread.
    let read = 0;
    await flow.choose({
      size: 10,
      bytes: async () => {
        read++;
        return new Uint8Array(10);
      },
      release: () => released.push('late'),
    });
    expect(read).toBe(0);
    expect(released).toEqual(['kept', 'late']);
  });

  it('stays as it was when nothing is chosen, and opens one picker at a time', async () => {
    const picking = later<Picked | null>();
    let picks = 0;
    const { flow } = flowWith({
      pick: () => {
        picks++;
        return picking.promise;
      },
    });
    const first = flow.choose();
    // Busy while the picker is up: a second press opens no other.
    expect(flow.busy).toBe(true);
    await flow.choose();
    expect(picks).toBe(1);
    picking.resolve(null);
    await first;
    expect(flow.get()).toEqual({ stage: { kind: 'choose' }, error: null });
  });

  it('refuses a file too large for a phone before reading it', async () => {
    let read = false;
    const { flow } = flowWith({
      pick: async () => ({
        size: MAX_IMPORT_BYTES + 1,
        release: () => {},
        bytes: async () => {
          read = true;
          return new Uint8Array();
        },
      }),
    });
    await flow.choose();
    expect(flow.get()).toEqual({ stage: { kind: 'choose' }, error: words.transfer.tooLarge });
    expect(read).toBe(false);
  });

  it('refuses a file the picker didn’t know the size of once read past the limit, and lets go of every copy', async () => {
    const released: string[] = [];
    let unpacked = false;
    const picks = [
      // The size unknown (0): it is read, then measured.
      { size: 0, bytes: async () => new Uint8Array(MAX_IMPORT_BYTES + 1) },
      { size: MAX_IMPORT_BYTES + 1, bytes: async () => new Uint8Array() },
      { size: 10, bytes: async () => new Uint8Array(10) },
    ];
    const { flow } = flowWith({
      pick: async () => {
        const next = picks.shift()!;
        return { ...next, release: () => released.push(`${next.size}`) };
      },
      archiveFiles: () => {
        unpacked = true;
        return [{ path: 'a.md', size: 1, read: async () => new Uint8Array() }];
      },
    });
    await flow.choose();
    expect(flow.get()).toEqual({ stage: { kind: 'choose' }, error: words.transfer.tooLarge });
    expect(unpacked).toBe(false);
    await flow.choose();
    expect(flow.get().error).toBe(words.transfer.tooLarge);
    await flow.choose();
    expect(flow.get().stage.kind).toBe('found');
    expect(released).toEqual(['0', `${MAX_IMPORT_BYTES + 1}`, '10']);
  });

  it('asks which app files came from when they don’t say, and reads them as that', async () => {
    const froms: string[] = [];
    const { flow } = flowWith({
      importFromOf: async () => null,
      readImport: async (_files: readonly ImportFile[], from) => {
        froms.push(from);
        return source(1, { format: 'jex' });
      },
    });
    await flow.choose();
    expect(flow.get().stage.kind).toBe('ask');
    await flow.from('joplin');
    expect(froms).toEqual(['joplin']);
    expect(flow.get().stage.kind).toBe('found');
  });

  it('says so when the files hold no notes, and lets another be chosen', async () => {
    const { flow } = flowWith({ readImport: async () => source(0) });
    await flow.choose();
    expect(flow.get()).toEqual({ stage: { kind: 'choose' }, error: words.transfer.noObsidian });
  });

  it('asks before stopping; stopped, it says what is left, and Import finishes it', async () => {
    const running = later<importOperations.ImportSummary>();
    let tell: ((progress: importOperations.ImportProgress) => void) | null = null;
    let runs = 0;
    const { flow } = flowWith({
      importNotes: (_source, onProgress, signal) => {
        runs++;
        if (runs > 1) return Promise.resolve(summary(3));
        tell = onProgress;
        signal.addEventListener('abort', () => running.reject(new Stopped(3)));
        return running.promise;
      },
    });
    await flow.choose();
    const started = flow.start();
    flow.ask();
    // Progress moves on under the question, which stays.
    tell!({ phase: 'pages', done: 1, total: 5 });
    expect(flow.get().stage).toEqual({
      kind: 'importing',
      progress: { phase: 'pages', done: 1, total: 5 },
      stop: 'asking',
    });
    flow.keepGoing();
    expect(flow.get().stage).toEqual({
      kind: 'importing',
      progress: { phase: 'pages', done: 1, total: 5 },
    });
    flow.ask();
    flow.stopNow();
    await started;
    const stage = flow.get().stage;
    expect(stage.kind).toBe('found');
    expect(stage.kind === 'found' && stage.stopped).toContain(`Pages still empty drafts: ${n(3)}.`);
    await flow.start();
    expect(flow.get().stage.kind).toBe('done');
  });

  it('says what failed and that importing again finishes it; signs out once the session ended', async () => {
    const { flow } = flowWith({ importNotes: async () => Promise.reject(new Error('boom')) });
    await flow.choose();
    await flow.start();
    expect(flow.get().stage.kind).toBe('found');
    expect(flow.get().error).toBe(
      'It failed. Import again to finish: what is already there stays.',
    );

    const out = flowWith({ importNotes: async () => Promise.reject(new Error('signed out')) });
    await out.flow.choose();
    await out.flow.start();
    expect(out.signedOut).toEqual(['out']);
  });

  it('unpacks nothing once the screen has gone while the file was read', async () => {
    const reading = later<Uint8Array>();
    let unpacked = false;
    const { flow } = flowWith({
      pick: async () => ({ size: 10, bytes: () => reading.promise, release: () => {} }),
      archiveFiles: () => {
        unpacked = true;
        return [];
      },
    });
    const choosing = flow.choose();
    await settle();
    flow.close();
    reading.resolve(new Uint8Array(10));
    await choosing;
    expect(unpacked).toBe(false);
  });

  it('stops, and says nothing more, once the screen has gone', async () => {
    let aborted = false;
    const running = later<importOperations.ImportSummary>();
    const { flow } = flowWith({
      importNotes: (_source, _onProgress, signal) => {
        signal.addEventListener('abort', () => {
          aborted = true;
          running.reject(new Stopped(1));
        });
        return running.promise;
      },
    });
    await flow.choose();
    const started = flow.start();
    const before = flow.get();
    flow.close();
    await started;
    await settle();
    expect(aborted).toBe(true);
    expect(flow.get()).toBe(before);
  });
});

/** A count as the phone writes it, in its own digits. */
const n = (count: number) => count.toLocaleString();

describe('what the import says', () => {
  it('counts what it found, and what it made, in the phone’s words', () => {
    expect(foundStatus(words, source(120, { encrypted: 2 }))).toBe(
      `Found an Obsidian vault. Notes: ${n(120)}. Folders: ${n(0)}. Other files: ${n(0)}. Items still encrypted, which can’t be imported: ${n(2)}.`,
    );
    expect(doneStatus(words, { ...summary(3), existing: 1 })).toBe(
      `Imported. Pages: ${n(3)}. Folders: ${n(1)}. Attachments: ${n(0)}. Pages already imported, and left as they were: ${n(1)}.`,
    );
  });
});

describe('the export’s zip', () => {
  const sink = () => {
    const done: string[] = [];
    return {
      done,
      open: () => ({
        write: (chunk: Uint8Array) => done.push(`write ${chunk.length}`),
        close: () => done.push('close'),
        remove: () => done.push('remove'),
      }),
    };
  };
  const exported = { pages: [], attachments: [], skipped: [], unread: [], wikilinks: 0 };

  it('is whole once written, and gone, half written, when the export fails or stops', async () => {
    const ok = sink();
    const { summary: made } = await exportToFile(
      ok.open,
      new AbortController().signal,
      async (out) => {
        out(new Uint8Array(3));
        return exported;
      },
    );
    expect(made).toBe(exported);
    expect(ok.done).toEqual(['write 3', 'close']);

    const failed = sink();
    const stop = new Error('Export stopped');
    await expect(
      exportToFile(failed.open, new AbortController().signal, async (out) => {
        out(new Uint8Array(2));
        throw stop;
      }),
    ).rejects.toBe(stop);
    expect(failed.done).toEqual(['write 2', 'close', 'remove']);
  });

  it('is gone when closing it fails at the end', async () => {
    const done: string[] = [];
    await expect(
      exportToFile(
        () => ({
          write: () => done.push('write'),
          close: () => {
            done.push('close');
            throw new Error('Disk full');
          },
          remove: () => done.push('remove'),
        }),
        new AbortController().signal,
        async (out) => {
          out(new Uint8Array(1));
          return exported;
        },
      ),
    ).rejects.toThrow('Disk full');
    expect(done.at(-1)).toBe('remove');
  });

  it('is gone the moment the export is stopped, though a download it waits on hasn’t answered', async () => {
    const stopped = sink();
    const controller = new AbortController();
    const download = later<void>();
    const exporting = exportToFile(stopped.open, controller.signal, async (out) => {
      out(new Uint8Array(4));
      await download.promise;
      // What comes after the stop isn't written.
      out(new Uint8Array(5));
      return exported;
    });
    await settle();
    controller.abort();
    expect(stopped.done).toEqual(['write 4', 'close', 'remove']);
    download.resolve();
    await expect(exporting).rejects.toBeDefined();
    expect(stopped.done).toEqual(['write 4', 'close', 'remove']);
  });

  it('says what it left out, and nothing when it left nothing', () => {
    expect(exportSummary(words, exported)).toBeNull();
    const page = { spaceId: 's' as never, pageId: 'p' as never };
    expect(
      exportSummary(words, {
        skipped: [page, { ...page, attachmentId: 'a', path: 'x', reason: 'missing' }],
        unread: [],
        wikilinks: 2,
      }),
    ).toBe(
      `The zip is ready. Pages left out, as they couldn’t be opened: ${n(1)}. Attachments left out, as they couldn’t be downloaded: ${n(1)}. Links that stay wikilinks, such as page embeds and links to pages that aren’t exported: ${n(2)}.`,
    );
  });
});

describe('reading a picked file a piece at a time', () => {
  /** A file of `size` bytes read as a handle reads it: at most what is left, then nothing. */
  const handle = (size: number) => {
    const asked: number[] = [];
    let at = 0;
    const read = async (length: number) => {
      asked.push(length);
      const end = Math.min(at + length, size);
      // Filled by doubling copies, not a callback per byte: the
      // over-the-limit case reads more than 100 MB.
      const piece = new Uint8Array(end - at);
      for (let i = 0; i < Math.min(251, piece.length); i++) piece[i] = (at + i) % 251;
      for (let n = 251; n < piece.length; n *= 2) piece.copyWithin(n, 0, n);
      at = end;
      return piece;
    };
    return { read, asked };
  };

  it('reads it whole, never more than a piece at a time', async () => {
    const size = 9 * 1024 ** 2 + 5;
    const { read, asked } = handle(size);
    const bytes = await readInChunks(read, size, MAX_IMPORT_BYTES);
    expect(bytes?.length).toBe(size);
    expect(bytes?.[size - 1]).toBe((size - 1) % 251);
    expect(Math.max(...asked)).toBe(4 * 1024 ** 2);
  });

  it('reads to its end whatever size the picker gave, and refuses it past the limit', async () => {
    // A stale size, smaller or larger than the file, or none.
    for (const said of [3, 0, 50_000_000]) {
      const bytes = await readInChunks(handle(9 * 1024 ** 2).read, said, MAX_IMPORT_BYTES);
      expect(bytes?.length).toBe(9 * 1024 ** 2);
    }
    await expect(
      readInChunks(handle(MAX_IMPORT_BYTES + 1).read, 10, MAX_IMPORT_BYTES),
    ).rejects.toThrow(ReadTooLarge);
    // Given up partway: no more is read.
    const stopping = handle(9 * 1024 ** 2);
    let reads = 0;
    await expect(
      readInChunks(stopping.read, 0, MAX_IMPORT_BYTES, () => ++reads < 2),
    ).rejects.toThrow(ReadStopped);
    expect(stopping.asked.length).toBe(1);
    // Nothing read so, as from a provider that streams it: read whole by the caller.
    expect(await readInChunks(handle(0).read, 10, MAX_IMPORT_BYTES)).toBeNull();
  });
});
