// The files chosen in the app's own picker that the editor's page is adding
// (#1891): the page has a key for each, and asks for it back as it uploads
// it (`upload` in `EditScreen`). Nothing is read until then.
import type { FileToAdd } from './picked-files';

export class GivenFiles {
  #files = new Map<number, FileToAdd>();
  #next = 0;

  /** `files` for the page to add: the key it asks for each by. */
  give(files: readonly FileToAdd[]): number[] {
    return files.map((file) => {
      this.#next += 1;
      this.#files.set(this.#next, file);
      return this.#next;
    });
  }

  /** The file `key` names, asked for once; null for none. */
  take(key: number): FileToAdd | null {
    const file = this.#files.get(key) ?? null;
    this.#files.delete(key);
    return file;
  }

  /** The page is done, or went: true if it hadn't asked for some, let go of here, which it now never will. */
  gone(): boolean {
    const left = [...this.#files.values()];
    this.#files.clear();
    for (const file of left) file.release?.();
    return left.length > 0;
  }
}
