import type { CellProblem } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { errorMessage } from '../errors';

// A folder's view of the pages directly in it (ADR 0006, decision 8): its
// columns and what a cell's edit builds on are the client library's
// (`folder-table.ts`), which the phone's table shares; how a failed save
// reads is the app's.

export {
  cellKey,
  folderColumns,
  inFolderOrder,
  nextOwnWrite,
  NO_CHOICE,
  shownVersion,
  withColumn,
  type CellProblem,
  type Column,
  type ColumnTag,
  type FolderChoice,
  type FolderLayout,
  type OwnWrite,
} from '@wikistow/client';

/**
 * What a cell shows for a save that failed: a conflict when the draft moved
 * on since the version the cell read (`stale-head`), as nothing was
 * overwritten, else why.
 */
export const cellProblem = (error: unknown): CellProblem =>
  error instanceof ApiError && error.code === 'stale-head'
    ? { kind: 'conflict' }
    : { kind: 'failed', message: errorMessage(error) };
