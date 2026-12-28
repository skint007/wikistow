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

/** The first words of a note, as one line, for telling two of a day apart. Empty for an empty one. */
export const firstWords = (markdown: string): string =>
  markdown
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
