// Files for a page, chosen in the system's picker opened by the app (#1891).
import { File, FileMode, type FileHandle } from 'expo-file-system';
import { letGoOfPicked, pickedName } from '../modules/wikistow-page';
import { readInChunks, ReadTooLarge } from './transfer';

/** A file to add to a page, as it is sealed and uploaded. */
export type FileBytes = { name: string; mediaType: string; bytes: Uint8Array };

/**
 * A file chosen, not read yet: `read` reads it, and throws if it can't, or
 * it is over `max` bytes; `release` gives up the app's access to it, once
 * it is read or if it never will be.
 */
export type FileToAdd = { read(max: number): Promise<FileBytes>; release?(): void };

/** What one choice in the picker gave, all let go of by `release`. */
export type PickedFiles = { files: FileToAdd[]; release: () => void };

/**
 * Files from the system's picker, or null if the person chose none. Android
 * hands over where each is, never a copy: the app reads the person's own
 * document, once it is added. Expo keeps the access past the app's end, so
 * it is given up (`release`).
 */
export async function pickFiles(): Promise<PickedFiles | null> {
  const picked = await File.pickFileAsync({ multipleFiles: true });
  if (picked.canceled || picked.result.length === 0) return null;
  const files = picked.result.map((file) => ({
    read: (max: number) => readFile(file, max),
    release: () => letGoOfPicked(file.uri),
  }));
  return {
    files,
    release: () => {
      for (const file of files) file.release();
    },
  };
}

async function readFile(file: File, max: number): Promise<FileBytes> {
  return {
    name: (await pickedName(file.uri)) ?? file.name,
    mediaType: file.type || 'application/octet-stream',
    bytes: await bytesOf(file, max),
  };
}

async function bytesOf(file: File, max: number): Promise<Uint8Array> {
  if (file.size > max) throw new ReadTooLarge();
  // A piece at a time, where the file opens so: Android's whole read holds
  // it twice in its heap.
  let handle: FileHandle | null = null;
  try {
    handle = file.open(FileMode.ReadOnly);
    const open = handle;
    const read = await readInChunks((length) => open.readBytes(length), file.size, max);
    if (read) return read;
  } catch (error) {
    if (error instanceof ReadTooLarge) throw error;
    // Not one that opens so: read whole, as below.
  } finally {
    try {
      handle?.close();
    } catch {
      // Closed already.
    }
  }
  const bytes = await file.bytes();
  if (bytes.length > max) throw new ReadTooLarge();
  return bytes;
}
