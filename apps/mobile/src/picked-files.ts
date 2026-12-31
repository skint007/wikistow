// Files for a page, chosen in the system's picker opened by the app (#1891).
import { File, FileMode, type FileHandle } from 'expo-file-system';
import { pickedName } from '../modules/wikistow-page';
import { readInChunks, ReadTooLarge } from './transfer';

/** A file to add to a page, as it is sealed and uploaded. */
export type FileBytes = { name: string; mediaType: string; bytes: Uint8Array };

/** A file chosen, not read yet: `read` reads it, and throws if it can't, or it is over `max` bytes. */
export type FileToAdd = { read(max: number): Promise<FileBytes> };

/** What one choice in the picker gave: handles only, so there is nothing to delete (`release`). */
export type PickedFiles = { files: FileToAdd[]; release: () => void };

/**
 * Files from the system's picker, or null if the person chose none. Android
 * hands over where each is, never a copy: the app reads the person's own
 * document, once it is added.
 */
export async function pickFiles(): Promise<PickedFiles | null> {
  const picked = await File.pickFileAsync({ multipleFiles: true });
  if (picked.canceled || picked.result.length === 0) return null;
  return {
    files: picked.result.map((file) => ({ read: (max) => readFile(file, max) })),
    release: () => {},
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
