// Search by meaning's model on the phone (#1269): its two files, downloaded
// once from the server, as a browser downloads them (ADR 0016, decision 3),
// checked by their pinned hashes, and kept in the app's own files until
// search by meaning is turned off or the person signs out. The runtime's
// WebAssembly is in the app (`meaning.html`).
import {
  MEANING_MODEL,
  MEANING_PATHS,
  PAGE_PART_BYTES,
  type PageFile,
} from '@wikistow/client/meaning-worker';
import { CryptoDigestAlgorithm, digest } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';

/** Where each file is fetched from: a server's own copy, or the model's at Hugging Face. */
export type ModelSource = (file: PageFile) => string;

/** A WikiStow server's copy of the files (`apps/web/meaning.ts`). */
export const fromServer =
  (server: string): ModelSource =>
  (file) =>
    `${server.replace(/\/+$/, '')}${MEANING_PATHS[file]}`;

/** The pinned revision at Hugging Face, for the checks, which have no server. */
export const fromHuggingFace: ModelSource = (file) =>
  `https://huggingface.co/${MEANING_MODEL.repository}/resolve/${MEANING_MODEL.revision}/${MEANING_MODEL.files[file].path}`;

const FILES: readonly PageFile[] = ['model', 'tokenizer'];

/**
 * How many times the files were deleted (`forget`), by any instance: a
 * download begun before a delete keeps nothing after it, so turning search
 * by meaning off, or signing out, never leaves a file a download finished.
 */
let forgets = 0;
let downloads = 0;
/** Downloads under way, by any instance: parts are cleared only while there are none. */
let active = 0;
/**
 * The download under way into each folder, whichever instance began it, as
 * a session ended by a lock and the next one's both want the model: one
 * download, which both wait for.
 */
const ensuring = new Map<string, Promise<{ downloaded: boolean }>>();

/** Thrown into a download that a delete overtook. */
const overtaken = () => new Error('The model’s files were deleted meanwhile');

const hex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');

/** The bytes of `file`, all of them, read in parts. */
async function bytesOf(file: File): Promise<Uint8Array<ArrayBuffer>> {
  const handle = file.open();
  try {
    const size = handle.size ?? file.size;
    const all = new Uint8Array(size);
    let at = 0;
    while (at < size) {
      const part = await handle.readBytes(Math.min(PAGE_PART_BYTES, size - at));
      if (part.length === 0) break;
      all.set(part, at);
      at += part.length;
    }
    if (at !== size) throw new Error(`${file.name} ended early`);
    return all;
  } finally {
    handle.close();
  }
}

/**
 * The model's files in `folder` (by default the app's documents'
 * `meaning-model`): downloaded from `source` when missing, kept once their
 * hashes check out, and handed out in parts.
 */
export class ModelFiles {
  readonly #folder: Directory;
  readonly #source: ModelSource;

  constructor(source: ModelSource, folder = new Directory(Paths.document, 'meaning-model')) {
    this.#source = source;
    this.#folder = folder;
  }

  /** The file kept for `file`, named for its hash, so another model's is never taken for it. */
  #file(file: PageFile) {
    return new File(this.#folder, MEANING_MODEL.files[file].sha256.slice(0, 16));
  }

  /** Whether both files are here. */
  get here(): boolean {
    return FILES.every((file) => this.#file(file).exists);
  }

  /**
   * Both files, downloaded first if either is missing: whether any was.
   * One download at a time, which a second caller shares.
   */
  ensure(): Promise<{ downloaded: boolean }> {
    const key = this.#folder.uri;
    let under = ensuring.get(key);
    if (!under) {
      under = this.#ensure().finally(() => {
        active -= 1;
        if (ensuring.get(key) === under) ensuring.delete(key);
      });
      ensuring.set(key, under);
    }
    return under;
  }

  async #ensure(): Promise<{ downloaded: boolean }> {
    const since = forgets;
    let downloaded = false;
    active += 1;
    // Parts a download left as the app was ended, which a new one's name may
    // take: only while this is the one download under way.
    if (active === 1 && this.#folder.exists) {
      for (const each of this.#folder.list()) {
        if (each instanceof File && each.name.endsWith('.part')) each.delete();
      }
    }
    for (const name of FILES) {
      const kept = this.#file(name);
      if (kept.exists) continue;
      if (since !== forgets) throw overtaken();
      let moved = false;
      if (!this.#folder.exists) this.#folder.create({ intermediates: true, idempotent: true });
      // Beside it until checked, so a file cut short is never taken for the
      // model, and named for this download alone.
      const part = new File(this.#folder, `${kept.name}.${++downloads}.part`);
      try {
        const url = this.#source(name);
        await File.downloadFileAsync(url, part).catch((error: unknown) => {
          throw new Error(`Couldn’t download ${url}`, { cause: error });
        });
        if (since !== forgets) throw overtaken();
        const hash = hex(await digest(CryptoDigestAlgorithm.SHA256, await bytesOf(part)));
        if (hash !== MEANING_MODEL.files[name].sha256) {
          throw new Error(`${url} isn’t the file this app names`);
        }
        // At once after the check, with nothing awaited between: a delete
        // can't come in between them.
        if (since !== forgets) throw overtaken();
        // Kept meanwhile, by a download this one didn't share: that one stands.
        if (!kept.exists) {
          part.moveSync(kept);
          moved = true;
        }
        downloaded = true;
      } finally {
        // A part not moved goes; once moved, `part` names the kept file.
        if (!moved && part.exists) part.delete();
      }
    }
    return { downloaded };
  }

  /**
   * Each part of `file`, in base64url, in order, given to `each` with where
   * it starts and the file's size; `last` with the last.
   */
  async parts(
    file: PageFile,
    /** False to stop reading, as when the page it goes to went. */
    each: (part: string, at: number, size: number, last: boolean) => boolean,
  ): Promise<void> {
    // Late: the client library loads once libsodium has (`src/sodium.ts`).
    const { toBase64 } = await import('@wikistow/client');
    const kept = this.#file(file);
    const handle = kept.open();
    try {
      const size = handle.size ?? kept.size;
      let at = 0;
      do {
        const part = await handle.readBytes(Math.min(PAGE_PART_BYTES, size - at));
        if (!each(toBase64(part), at, size, at + part.length >= size || part.length === 0)) return;
        at += part.length;
        if (part.length === 0) break;
      } while (at < size);
    } finally {
      handle.close();
    }
  }

  /** Delete them, as when search by meaning is turned off or the person signs out. */
  forget() {
    forgets += 1;
    // A download under way keeps nothing now: the next starts afresh.
    ensuring.delete(this.#folder.uri);
    if (this.#folder.exists) this.#folder.delete();
  }

  /** How many bytes they take here. */
  get size(): number {
    return FILES.reduce((total, file) => {
      const kept = this.#file(file);
      return total + (kept.exists ? kept.size : 0);
    }, 0);
  }
}
