import { templatesIn, type spaceOperations } from '@wikistow/client';
import { plainText } from '@/components/name';
import { shellText } from '../lib/shell-text';
import { nameOf } from '../sharing/names';

type Tree = Awaited<ReturnType<typeof spaceOperations.loadTree>>;

/** A space's templates with a version to copy, each named by the folders it is in, then its title. */
export function templatesOf(tree: Tree) {
  const folders = tree.folders.map(({ id, parentId, metadata }) => ({
    id,
    parentId,
    name: nameOf(metadata),
  }));
  return templatesIn(folders, tree.pages)
    .filter(({ page }) => page.draftHead ?? page.publishedHead)
    .map(({ page, path }) => ({
      page,
      label: [...path, page.title?.trim() || shellText('sidebar.untitled')]
        .map(plainText)
        .join(' › '),
    }));
}
