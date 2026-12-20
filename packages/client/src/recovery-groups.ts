// A new recovery key is saved before anything is sent with it: two of its
// groups, chosen at random, are typed back as proof. Shared by the web, the
// desktop app and the phone (vault setup and Replace my keys). Nothing here
// needs libsodium, so the phone can load it at start.

/** The groups of a recovery key, as it is shown. */
export const recoveryGroups = (recoveryKey: string): string[] => recoveryKey.split('-');

/** Two groups of `count`, chosen at random and in order, to type back. */
export function pickGroups(count: number, random: () => number = Math.random): [number, number] {
  const first = Math.floor(random() * count);
  const second = (first + 1 + Math.floor(random() * (count - 1))) % count;
  return first < second ? [first, second] : [second, first];
}

/** Whether what was typed for `asked` is those groups of the key, spacing and capitals aside. */
export const groupsTyped = (
  groups: readonly string[],
  asked: readonly number[],
  typed: readonly string[],
): boolean => asked.every((index, i) => (typed[i] ?? '').trim().toLowerCase() === groups[index]);
