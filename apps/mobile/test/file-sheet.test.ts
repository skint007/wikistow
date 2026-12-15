import { describe, expect, it } from 'vite-plus/test';
import { FileSheet, type SheetFile, type SheetOperations } from '../src/file-sheet.ts';

const NOTES: SheetFile = { id: 'att-notes', name: 'notes.pdf', blobHash: 'hash-notes' };
const MAP: SheetFile = { id: 'att-map', name: 'map.pdf', blobHash: 'hash-map' };

/** A promise and what settles it, for a download the test lets go when it chooses. */
function held<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** A sheet whose files read when the test says, writing into `disk`. */
function sheetWith(over: Partial<SheetOperations<SheetFile>> = {}) {
  const disk = new Set<string>();
  const reads: { file: SheetFile; bytes: ReturnType<typeof held<Uint8Array>> }[] = [];
  let signedOut = 0;
  let forgotten = 0;
  const sheet = new FileSheet<SheetFile>({
    readable: async () => true,
    read: (file) => {
      const bytes = held<Uint8Array>();
      reads.push({ file, bytes });
      return bytes.promise;
    },
    forget: () => {
      forgotten += 1;
      disk.clear();
    },
    write: async (file) => {
      const uri = `file:///cache/opened-files/${file.name}`;
      disk.add(uri);
      return { uri, folder: uri, remove: () => disk.delete(uri) };
    },
    signedOut: (error) => error === 'unauthenticated',
    signOut: () => {
      signedOut += 1;
    },
    ...over,
  });
  return {
    sheet,
    disk,
    reads,
    signedOut: () => signedOut,
    forgotten: () => forgotten,
  };
}

/** Every promise settled that the sheet's reads chain on. */
const settle = () => new Promise((done) => setTimeout(done, 0));

describe('a file’s sheet', () => {
  it('names the file while it is decrypted, then offers it, handing it out only on Share…', async () => {
    const { sheet, disk, reads } = sheetWith();
    sheet.open(NOTES);
    expect(sheet.get()).toMatchObject({ file: NOTES, state: 'decrypting' });
    // Share… isn't there yet: nothing goes out.
    expect(sheet.share()).toBeNull();
    await settle();
    reads[0]!.bytes.resolve(new Uint8Array([1]));
    await settle();
    expect(sheet.get()).toMatchObject({ file: NOTES, state: 'ready' });
    expect(disk.size).toBe(1);
    const written = sheet.share();
    expect(written?.uri).toBe('file:///cache/opened-files/notes.pdf');
    // The sheet goes; the file stays for the app it goes to.
    expect(sheet.get()).toBeNull();
    expect(disk.size).toBe(1);
  });

  it('writes nothing for a file decrypted after its sheet closed', async () => {
    const { sheet, disk, reads } = sheetWith();
    sheet.open(NOTES);
    await settle();
    sheet.close();
    reads[0]!.bytes.resolve(new Uint8Array([1]));
    await settle();
    expect(sheet.get()).toBeNull();
    expect(disk.size).toBe(0);
    expect(sheet.share()).toBeNull();
  });

  it('a late download fills no later sheet', async () => {
    const { sheet, disk, reads } = sheetWith();
    sheet.open(NOTES);
    await settle();
    sheet.close();
    sheet.open(MAP);
    await settle();
    // The first file's bytes come in while the second's sheet is open.
    reads[0]!.bytes.resolve(new Uint8Array([1]));
    await settle();
    expect(sheet.get()).toMatchObject({ file: MAP, state: 'decrypting' });
    expect(disk.size).toBe(0);
    reads[1]!.bytes.resolve(new Uint8Array([2]));
    await settle();
    expect(sheet.share()?.uri).toBe('file:///cache/opened-files/map.pdf');
  });

  it('deletes a file decrypted but not shared as it closes', async () => {
    const { sheet, disk, reads } = sheetWith();
    sheet.open(NOTES);
    await settle();
    reads[0]!.bytes.resolve(new Uint8Array([1]));
    await settle();
    expect(disk.size).toBe(1);
    sheet.close();
    expect(disk.size).toBe(0);
    expect(sheet.get()).toBeNull();
  });

  it('deletes a file written as its sheet closed', async () => {
    const written = held<void>();
    const { sheet, disk, reads } = sheetWith({
      write: async (file) => {
        const uri = `file:///cache/opened-files/${file.name}`;
        disk.add(uri);
        await written.promise;
        return { uri, folder: uri, remove: () => disk.delete(uri) };
      },
    });
    sheet.open(NOTES);
    await settle();
    reads[0]!.bytes.resolve(new Uint8Array([1]));
    await settle();
    sheet.close();
    written.resolve();
    await settle();
    expect(disk.size).toBe(0);
  });

  it('opens one file at a time, the one handed out before going as the next is written', async () => {
    const { sheet, reads, forgotten } = sheetWith();
    sheet.open(NOTES);
    sheet.open(MAP);
    await settle();
    expect(reads.map(({ file }) => file)).toEqual([NOTES]);
    reads[0]!.bytes.resolve(new Uint8Array([1]));
    await settle();
    expect(forgotten()).toBe(1);
  });

  it('says a file isn’t kept, offline, without reading it', async () => {
    const { sheet, reads } = sheetWith({ readable: async () => false });
    sheet.open(NOTES);
    await settle();
    expect(sheet.get()).toMatchObject({ state: 'notKept' });
    expect(reads).toEqual([]);
  });

  it('says it failed, and signs out where the server no longer knows the session', async () => {
    const { sheet, reads, signedOut } = sheetWith();
    sheet.open(NOTES);
    await settle();
    reads[0]!.bytes.reject(new Error('network'));
    await settle();
    expect(sheet.get()).toMatchObject({ state: 'failed' });
    sheet.close();
    sheet.open(MAP);
    await settle();
    reads[1]!.bytes.reject('unauthenticated');
    await settle();
    expect(sheet.get()).toBeNull();
    expect(signedOut()).toBe(1);
  });

  it('signs out where the session ended, though the sheet closed while the file was read', async () => {
    const { sheet, reads, signedOut } = sheetWith();
    sheet.open(NOTES);
    await settle();
    sheet.close();
    reads[0]!.bytes.reject('unauthenticated');
    await settle();
    expect(signedOut()).toBe(1);
    expect(sheet.get()).toBeNull();
  });
});
