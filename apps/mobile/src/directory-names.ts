import type { Directory } from 'expo-file-system';
import { readDirectoryAsync } from 'expo-file-system/legacy';

/**
 * The names of what `directory` holds, none for one not made yet. One that
 * can't be read for now fails. `Directory.list` doesn't on Android: it
 * answers a folder the system couldn't list with nothing (`expo-file-system`
 * 58), which the keeper would take for a folder with nothing in it (#1552).
 * The older API tells the two apart.
 */
export async function directoryNames(
  directory: Pick<Directory, 'exists' | 'uri'>,
): Promise<string[]> {
  return directory.exists ? readDirectoryAsync(directory.uri) : [];
}
