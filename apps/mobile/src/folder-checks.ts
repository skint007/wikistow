import { Directory, File, Paths } from 'expo-file-system';
import { directoryNames } from './directory-names';

/** What is wrong with how this phone lists a folder strictly (`directoryNames`), if anything (#1552). */
export async function folderProblems(): Promise<string[]> {
  const problems: string[] = [];
  const root = new Directory(Paths.cache, 'folder-check');
  if (root.exists) root.delete();
  try {
    const folder = new Directory(root, 'items');
    const none = await directoryNames(folder);
    if (none.length > 0) problems.push(`a folder not made yet lists ${none.join(', ')}`);
    folder.create({ intermediates: true });
    for (const name of ['one', 'two.next']) new File(folder, name).create();
    const names = (await directoryNames(folder)).sort((a, b) => (a < b ? -1 : 1)).join(', ');
    if (names !== 'one, two.next') problems.push(`a folder of two files lists "${names}"`);
    // Something there the system can't list: a file, said to be a folder.
    const { uri } = new File(folder, 'one');
    const listed = await directoryNames({ exists: true, uri }).catch(() => null);
    if (listed !== null) problems.push('a folder that can’t be listed lists as empty');
  } finally {
    if (root.exists) root.delete();
  }
  return problems;
}
