// Why a file couldn't be added to a page, as the person is told.
import { ApiError } from '@wikistow/client/api';
import { ReadTooLarge } from './transfer';
import type { Words } from './words';

/** The server won't take a file this large (#1953). A proxy's own 413 counts, a full account doesn't. */
const overServerLimit = (error: unknown) =>
  error instanceof ApiError && error.status === 413 && error.code !== 'storage-full';

/** Too large for the server or for the phone, which trying again won't change, or not just now. */
export function fileProblem(words: Words, error: unknown): string {
  if (overServerLimit(error)) return words.edit.fileTooLarge;
  if (error instanceof ReadTooLarge) return words.edit.fileOverPhoneLimit;
  return words.edit.fileNotAdded;
}
