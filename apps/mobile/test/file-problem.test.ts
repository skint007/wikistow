import { ApiError } from '@wikistow/client/api';
import { expect, it } from 'vite-plus/test';
import { fileProblem } from '../src/file-problem.ts';
import en from '../src/locales/en.json';
import { ReadTooLarge } from '../src/transfer.ts';

it('says a file is too large, rather than to try again (#1953)', () => {
  const said = (error: unknown) => fileProblem(en, error);
  expect(said(new ApiError(413, 'payload-too-large', 'Too large'))).toBe(en.edit.fileTooLarge);
  // A proxy's, whose answer isn't WikiStow's.
  expect(said(new ApiError(413, 'unreadable-response', 'Too large'))).toBe(en.edit.fileTooLarge);
  expect(said(new ReadTooLarge())).toBe(en.edit.fileOverPhoneLimit);
  // Room made in the account lets it in, so it may be tried again.
  expect(said(new ApiError(413, 'storage-full', 'Full'))).toBe(en.edit.fileNotAdded);
  expect(said(new ApiError(0, 'network', 'No answer'))).toBe(en.edit.fileNotAdded);
  expect(said(new Error('Not taken'))).toBe(en.edit.fileNotAdded);
});
