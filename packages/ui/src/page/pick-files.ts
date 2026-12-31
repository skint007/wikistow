import { createContext, use, type MouseEvent } from 'react';

/**
 * Where files are chosen in place of the browser's own picker, given to
 * `take` once chosen; null for the browser's, as on the web. The phone's app
 * opens its own where a file chosen in its editor's page would be lost, as
 * the vault locks behind the picker (#1891).
 */
export const PickFilesContext = createContext<((take: (files: File[]) => void) => void) | null>(
  null,
);

/** A file input's `onClick`: the app's picker for `take`, where it has one, instead of the browser's. */
export function usePickFiles(take: (files: File[]) => void) {
  const pick = use(PickFilesContext);
  if (!pick) return undefined;
  return (event: MouseEvent) => {
    event.preventDefault();
    pick(take);
  };
}
