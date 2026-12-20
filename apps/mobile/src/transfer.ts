// Import and export on the phone (#1273), as the web's dialogs do them
// (`packages/ui/src/shell/import-dialog.tsx`, `export-dialog.tsx`): import
// a zip or JEX the system's file picker gives, of an Obsidian vault or a
// Joplin export, into a space or a folder; export a space, a folder or a
// page as a zip of Markdown files, for the share sheet. What each says, and
// the import's steps, are here, apart from the screens, so they run in
// Node's tests.
import type {
  exportOperations,
  ImportFile,
  ImportFrom,
  importOperations,
  ImportSource,
} from '@wikistow/client';
import { filled, type Words } from './words';

/**
 * The largest file the phone reads to import: it holds the whole file, and
 * a zip's files unpacked too, which a phone has less room for than a
 * browser's 1 GB (`import-dialog.tsx`). Android reads it into its own heap
 * first, twice over as it copies (expo-file-system's `bytes()`), and a
 * phone's heap can be as small as 256 MB.
 */
export const MAX_IMPORT_BYTES = 100 * 1024 ** 2;

const count = (n: number) => n.toLocaleString();

// ---------------------------------------------------------------- Export

/** How far an export has got, as the screen says it. */
export function exportStatus(
  words: Words,
  { phase, done, total }: exportOperations.ExportProgress,
) {
  const text =
    phase === 'pages'
      ? words.transfer.exportOpening
      : phase === 'preparing'
        ? words.transfer.exportPreparing
        : words.transfer.exportDownloading;
  return filled(text, { done: count(done), total: count(total) });
}

/**
 * What an export left out, which pages it wrote as they were, and with
 * Markdown links how many wikilinks it kept, as the screen says it once
 * the zip is ready; null for none of these (`summaryStatus`).
 */
export function exportSummary(
  words: Words,
  {
    skipped,
    unread,
    wikilinks,
  }: Pick<exportOperations.ExportSummary, 'skipped' | 'unread' | 'wikilinks'>,
): string | null {
  const files = skipped.filter((item) => 'attachmentId' in item).length;
  const pages = skipped.length - files;
  const w = words.transfer;
  const parts = [
    pages > 0 && filled(w.exportPagesLeft, { count: count(pages) }),
    files > 0 && filled(w.exportAttachmentsLeft, { count: count(files) }),
    unread.length > 0 && filled(w.exportUnread, { count: count(unread.length) }),
    wikilinks > 0 && filled(w.exportWikilinks, { count: count(wikilinks) }),
  ].filter((part) => part !== false);
  return parts.length === 0 ? null : [w.exportReady, ...parts].join(' ');
}

/** A file the export is written to, a chunk at a time, for the share sheet. */
export type ExportSink = {
  write: (chunk: Uint8Array) => void;
  /** Done writing: the file is whole. */
  close: () => void;
  /** The file, and its folder, gone: written in part, or no longer wanted. */
  remove: () => void;
};

/**
 * Export with `zip` (`zipExport`), into the file `open` makes: whole once
 * this returns, or, failed or stopped, gone. Nothing half written stays on
 * the phone, decrypted: once `signal` aborts, the file is closed and
 * deleted at once, not when the export next looks, as a download it waits
 * on may take a while.
 */
export async function exportToFile<S extends ExportSink>(
  open: () => S,
  signal: AbortSignal,
  zip: (out: (chunk: Uint8Array) => void) => Promise<exportOperations.ExportSummary>,
): Promise<{ sink: S; summary: exportOperations.ExportSummary }> {
  signal.throwIfAborted();
  const sink = open();
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    try {
      sink.close();
    } catch {
      // Closed already, or never opened.
    }
    sink.remove();
  };
  signal.addEventListener('abort', end, { once: true });
  try {
    const summary = await zip((chunk) => {
      // Gone already: nothing more is written to it.
      if (ended) throw signal.reason ?? new Error('Export stopped');
      sink.write(chunk);
    });
    signal.throwIfAborted();
    // A close that fails leaves the file to `end`, which deletes it.
    sink.close();
    ended = true;
    return { sink, summary };
  } catch (error) {
    end();
    throw error;
  } finally {
    signal.removeEventListener('abort', end);
  }
}

// ---------------------------------------------------------------- Import

/** What an export or vault holds, as the screen says it before importing (`foundStatus`). */
export function foundStatus(words: Words, source: ImportSource): string {
  const { format, notes, folders, files, encrypted } = source;
  const w = words.transfer;
  const found =
    format === 'obsidian'
      ? filled(w.foundObsidian, {
          notes: count(notes.length),
          folders: count(folders.length),
          files: count(files.size),
        })
      : filled(w.foundJoplin, {
          notes: count(notes.length),
          notebooks: count(folders.length),
          attachments: count(files.size),
        });
  return encrypted === 0
    ? found
    : `${found} ${filled(w.foundEncrypted, { count: count(encrypted) })}`;
}

/** How far an import has got, as the screen says it. */
export function importStatus(
  words: Words,
  { phase, done, total }: importOperations.ImportProgress,
) {
  const text =
    phase === 'folders'
      ? words.transfer.importFolders
      : phase === 'pages'
        ? words.transfer.importPages
        : words.transfer.importSaving;
  return filled(text, { done: count(done), total: count(total) });
}

/** What an import stopped partway left, as the screen says it. */
export function stoppedStatus(words: Words, unfinished: number): string {
  return unfinished === 0
    ? words.transfer.stoppedAll
    : filled(words.transfer.stopped, { count: count(unfinished) });
}

/** What an import made, as the screen says it once it has finished. */
export function doneStatus(words: Words, summary: importOperations.ImportSummary): string {
  const { folders, pages, existing, attachments } = summary;
  const made = filled(words.transfer.done, {
    pages: count(pages.length),
    folders: count(folders),
    attachments: count(attachments),
  });
  return existing === 0
    ? made
    : `${made} ${filled(words.transfer.doneExisting, { count: count(existing) })}`;
}

/** Why a note or file was left out, in words. */
export function skipReason(
  words: Words,
  reason: importOperations.ImportSkipped['reason'],
  maxPage: string,
): string {
  if (reason === 'encrypted') return words.transfer.skipEncrypted;
  if (reason === 'unused') return words.transfer.skipUnused;
  return filled(words.transfer.skipTooLarge, { size: maxPage });
}

/** What the import screen shows: the web's dialog's steps. */
export type ImportStage =
  | { kind: 'choose' }
  | { kind: 'reading' }
  /** Files with no mark of either app: the person says which. */
  | { kind: 'ask'; files: ImportFile[] }
  /** `stopped` says what an import stopped by the person left, to run again. */
  | { kind: 'found'; source: ImportSource; stopped?: string }
  | {
      kind: 'importing';
      progress: importOperations.ImportProgress | null;
      /** Asking whether to stop, or stopped and waiting for the step running to end. */
      stop?: 'asking' | 'stopping';
    }
  | { kind: 'done'; summary: importOperations.ImportSummary };

export type ImportState = { stage: ImportStage; error: string | null };

/** A file the system's picker gave: its size, and its bytes once read. */
export type Picked = {
  /** Its size as the picker says it: 0 where the provider doesn't know it. */
  size: number;
  /** Its bytes, read while `wanted` holds: gone, the read stops and throws. */
  bytes: (wanted: () => boolean) => Promise<Uint8Array>;
  /** Done with it: a copy the picker made for the app (iOS's) is deleted. */
  release: () => void;
};

/** A file read that turned out larger than the phone takes. */
export class ReadTooLarge extends Error {}

/** A read given up, as the import was closed. */
export class ReadStopped extends Error {}

/** Bytes read at a time, so the system holds a piece of the file, never all of it. */
const READ_CHUNK = 4 * 1024 ** 2;

/**
 * A file read `READ_CHUNK` at a time with `read`, until a read gives
 * nothing, into one buffer: Android's own read (`bytes()`) would hold it
 * twice over in its heap. How much there is goes by what the reads give,
 * not by `size`, the picker's word for it, which only sizes the buffer at
 * first. Past `max` it throws `ReadTooLarge`, having read no more than
 * that and a piece, and once `wanted` no longer holds, `ReadStopped`.
 * Null where nothing could be read so, as from a provider that streams
 * it; the caller reads it whole then.
 */
export async function readInChunks(
  read: (length: number) => Promise<Uint8Array>,
  size: number,
  max: number,
  wanted: () => boolean = () => true,
): Promise<Uint8Array | null> {
  let bytes = new Uint8Array(Math.min(Math.max(size, READ_CHUNK), max + 1));
  let at = 0;
  for (;;) {
    // Given up, as the screen went: no more is read.
    if (!wanted()) throw new ReadStopped();
    const piece = await read(READ_CHUNK);
    if (piece.length === 0) break;
    if (at + piece.length > max) throw new ReadTooLarge();
    if (at + piece.length > bytes.length) {
      const grown = new Uint8Array(Math.min(Math.max(bytes.length * 2, at + piece.length), max));
      grown.set(bytes.subarray(0, at));
      bytes = grown;
    }
    bytes.set(piece, at);
    at += piece.length;
  }
  return at === 0 ? null : bytes.subarray(0, at);
}

/** What the import does, so it can be tried without a phone. */
export type ImportOperations = {
  /** The system's file picker: the file chosen, or null for none. */
  pick: () => Promise<Picked | null>;
  /** A JEX or zip's files (`archiveFiles`); throws for any other file. */
  archiveFiles: (bytes: Uint8Array) => ImportFile[];
  /** Which app the files say they came from, or null where they don't (`importFromOf`). */
  importFromOf: (files: readonly ImportFile[]) => Promise<ImportFrom | null>;
  /** What the files hold, read as `from`'s (`readImport`). */
  readImport: (files: readonly ImportFile[], from: ImportFrom) => Promise<ImportSource>;
  /** Make it in the place this import is for (`importNotes`). */
  importNotes: (
    source: ImportSource,
    onProgress: (progress: importOperations.ImportProgress) => void,
    signal: AbortSignal,
  ) => Promise<importOperations.ImportSummary>;
  /** For a stop (`ImportStopped`), the pages it left empty; null for any other failure. */
  stoppedWith: (error: unknown) => number | null;
  /** What a failure says; null once the session ended, which signs the phone out. */
  failure: (error: unknown) => string | null;
  signOut: () => void;
};

/**
 * One import screen's steps, as the web's dialog takes them: choose a
 * file, read it, ask which app it came from when it doesn't say, say what
 * it found, then import, with Stop asking first, since stopping leaves the
 * pages not saved yet as empty drafts. Stopped, it says how many, and
 * Import goes again, finishing them. Closed (`close`), as the screen goes
 * or the vault locks, the import stops, with nothing to say so.
 */
export class ImportFlow {
  #state: ImportState = { stage: { kind: 'choose' }, error: null };
  readonly #listeners = new Set<() => void>();
  readonly #operations: ImportOperations;
  readonly #words: Words;
  #running: AbortController | null = null;
  // Each read or pick its own, so a later one's answer isn't overwritten by an earlier's.
  #turn = 0;
  #closed = false;

  constructor(operations: ImportOperations, words: Words) {
    this.#operations = operations;
    this.#words = words;
  }

  /** What it shows now: the same object until it changes, for `useSyncExternalStore`. */
  get = (): ImportState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(stage: ImportStage, error: string | null = null) {
    if (this.#closed) return;
    this.#state = { stage, error };
    for (const listener of this.#listeners) listener();
  }

  /** Whether `failure` signs the phone out, else its words, shown on `stage`. */
  #failed(error: unknown, stage: ImportStage, wrap?: (text: string) => string) {
    const text = this.#operations.failure(error);
    if (text === null) {
      this.#operations.signOut();
      return;
    }
    this.#set(stage, wrap ? wrap(text) : text);
  }

  /** Busy reading or importing: nothing else starts. */
  get busy(): boolean {
    const { kind } = this.#state.stage;
    return kind === 'reading' || kind === 'importing';
  }

  /**
   * Choose a file…: the system's picker, then its files read, unless too
   * large. With `given`, a file picked already, as before a lock (#1378):
   * read as one just picked, and let go of if it isn't.
   */
  async choose(given?: Picked): Promise<void> {
    if (this.#closed || this.#state.stage.kind !== 'choose') return given?.release();
    const turn = ++this.#turn;
    // Busy while the picker is up, so a second press doesn't open another.
    this.#set({ kind: 'reading' });
    let picked: Picked | null;
    try {
      picked = given ?? (await this.#operations.pick());
    } catch (error) {
      if (turn === this.#turn) this.#failed(error, { kind: 'choose' });
      return;
    }
    if (!picked) {
      if (turn === this.#turn) this.#set({ kind: 'choose' });
      return;
    }
    const file = picked;
    try {
      if (turn !== this.#turn) return;
      if (file.size > MAX_IMPORT_BYTES) {
        this.#set({ kind: 'choose' }, this.#words.transfer.tooLarge);
        return;
      }
      await this.#read(turn, async () => {
        const bytes = await file.bytes(() => turn === this.#turn);
        // Gone meanwhile: nothing is unpacked.
        if (turn !== this.#turn) throw new Error('Import closed');
        // Its size as read, where the picker didn't know it.
        if (bytes.length > MAX_IMPORT_BYTES) throw new ReadTooLarge();
        return this.#operations.archiveFiles(bytes);
      });
    } finally {
      // Read, refused or given up: the picker's copy of it goes.
      file.release();
    }
  }

  /** The app the person says the files came from, when they didn't say. */
  async from(app: ImportFrom): Promise<void> {
    const { stage } = this.#state;
    if (stage.kind !== 'ask') return;
    await this.#read(++this.#turn, async () => stage.files, app);
  }

  async #read(turn: number, files: () => Promise<ImportFile[]>, from?: ImportFrom) {
    this.#set({ kind: 'reading' });
    try {
      const listed = await files();
      if (turn !== this.#turn) return;
      const app = from ?? (await this.#operations.importFromOf(listed));
      if (turn !== this.#turn) return;
      if (app === null) {
        this.#set({ kind: 'ask', files: listed });
        return;
      }
      const source = await this.#operations.readImport(listed, app);
      if (turn !== this.#turn) return;
      if (source.notes.length === 0 && source.encrypted === 0) {
        const none =
          app === 'obsidian' ? this.#words.transfer.noObsidian : this.#words.transfer.noJoplin;
        this.#set({ kind: 'choose' }, none);
        return;
      }
      this.#set({ kind: 'found', source });
    } catch (error) {
      if (turn !== this.#turn) return;
      if (error instanceof ReadTooLarge)
        this.#set({ kind: 'choose' }, this.#words.transfer.tooLarge);
      else this.#failed(error, { kind: 'choose' });
    }
  }

  /** Import what was found; again after a stop or failure, finishing what is left. */
  async start(): Promise<void> {
    const { stage } = this.#state;
    if (this.#closed || stage.kind !== 'found') return;
    const { source } = stage;
    const controller = new AbortController();
    this.#running = controller;
    this.#set({ kind: 'importing', progress: null });
    try {
      const summary = await this.#operations.importNotes(
        source,
        (progress) => {
          // An answer pending to Stop importing? stays: progress only moves on under it.
          const now = this.#state.stage;
          if (controller.signal.aborted || now.kind !== 'importing') return;
          this.#set({ ...now, progress });
        },
        controller.signal,
      );
      if (this.#running === controller) this.#set({ kind: 'done', summary });
    } catch (error) {
      // Gone with the screen: nobody to tell.
      if (this.#running !== controller) return;
      const unfinished = this.#operations.stoppedWith(error);
      if (unfinished !== null) {
        this.#set({ kind: 'found', source, stopped: stoppedStatus(this.#words, unfinished) });
        return;
      }
      this.#failed(error, { kind: 'found', source }, (text) =>
        filled(this.#words.transfer.failed, { error: text }),
      );
    } finally {
      if (this.#running === controller) this.#running = null;
    }
  }

  /** Cancel or back while importing: asks first. */
  ask(): void {
    const { stage } = this.#state;
    if (stage.kind === 'importing' && !stage.stop) this.#set({ ...stage, stop: 'asking' });
  }

  /** Keep importing: the question goes. */
  keepGoing(): void {
    const { stage } = this.#state;
    if (stage.kind === 'importing' && stage.stop === 'asking') {
      this.#set({ kind: 'importing', progress: stage.progress });
    }
  }

  /** Stop importing: once the step running ends, it says what it left. */
  stopNow(): void {
    const { stage } = this.#state;
    if (stage.kind !== 'importing' || stage.stop === 'stopping') return;
    this.#set({ ...stage, stop: 'stopping' });
    this.#running?.abort();
  }

  /** The screen gone: what runs stops, and nothing more is said. */
  close(): void {
    this.#running?.abort();
    this.#running = null;
    this.#turn++;
    this.#closed = true;
  }
}
