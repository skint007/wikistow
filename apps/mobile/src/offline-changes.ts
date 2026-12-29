// What Changes made offline under You says of each change waiting on this
// phone, and which choices it offers (#1286), by the web's offline note's
// rules (`packages/client/src/offline-changes.ts`): every kind the phone
// makes, pages, folders made here, renames, deletes, moves, orders and
// publishes, waiting or stopped.
import type {
  GoneKey,
  Lost,
  LostKey,
  queueOperations,
  RefusedKey,
  StoppedWhy,
} from '@wikistow/client';
import { isolated, shown } from './pages';
import { filled, type Words } from './words';

type Entry = queueOperations.QueueEntry;

/**
 * The client library's rules for changes made offline (`offline-changes.ts`),
 * which the phone reads through its library (`PagesLibrary.offlineChanges`),
 * loaded once its crypto is ready, never at start.
 */
export type OfflineRules = Pick<
  typeof import('@wikistow/client'),
  | 'changeName'
  | 'goneKey'
  | 'lostWords'
  | 'nothingLeft'
  | 'publishTriedAgain'
  | 'REFUSED_KEY'
  | 'renameYours'
  | 'stoppedAbove'
  | 'stoppedWhy'
>;

/** A choice a change offers, as the web's note offers it. */
export type Choice =
  /** Send it again (`retry`). */
  | 'tryAgain'
  /** Send a stopped publish again, with what was typed after (`retryPublish`). */
  | 'tryPublishAgain'
  /** Keep a page's change as a page of its own in the home space. */
  | 'saveAsNew'
  | 'copyText'
  /**
   * For a page someone else saved first: open its draft, whose editor
   * merges the two, as the web's note links to it.
   */
  | 'openDraft'
  /** For a folder made here that is inside itself: put it somewhere else, which sends it (#1547). */
  | 'moveOut'
  /** Drop it, asked first. */
  | 'discard'
  /**
   * For a rename someone else changed meanwhile: send the changes made here
   * on top of theirs (`renameOnTop`), shown with the folder as it would be.
   */
  | 'yours'
  /** For a rename someone else changed meanwhile: theirs stays, and the rename goes (`discard`). */
  | 'theirs'
  /** Nothing left to save of it: told, it goes (`discard`). */
  | 'ok';

export type ChangeRow = {
  /** Unique in the list: an item has at most one entry of each kind. */
  key: string;
  entry: Entry;
  name: string;
  /** What kind of change it is, for a change that isn't a page's text. */
  kind: string | null;
  /** Why it stopped, or that it waits. */
  said: string;
  stopped: boolean;
  /** For one waiting: the folder made here that stopped, which it waits behind. */
  waitsFor: string | null;
  choices: Choice[];
};

const capital = (key: string) => key[0]!.toUpperCase() + key.slice(1);

// A page the server has, gone, is said as its editor says it (`pageFailureText`).
type GoneWord = Exclude<GoneKey, 'page'>;

const goneWords = (words: Words, key: GoneKey): string =>
  key === 'page'
    ? words.edit.goneWhileAway
    : words.offlineChanges[`gone${capital(key)}` as `gone${Capitalize<GoneWord>}`];

const refusedWords = (words: Words, key: RefusedKey): string =>
  words.offlineChanges[`refused${capital(key)}` as `refused${Capitalize<RefusedKey>}`];

const KINDS = {
  folder: 'kindFolder',
  rename: 'kindRename',
  delete: 'kindDelete',
  move: 'kindMove',
  order: 'kindOrder',
  publish: 'kindPublish',
} as const;

/** What kind of change `entry` is, or null for a page's change, which its title says. */
function kindOf(words: Words, entry: Entry): string | null {
  if (entry.kind === 'page') return entry.newPage ? words.offlineChanges.kindNewPage : null;
  // A folder's look changed, its name not: not a rename to the person.
  if (entry.kind === 'rename' && entry.changes.name === undefined) {
    return words.offlineChanges.kindLook;
  }
  return words.offlineChanges[KINDS[entry.kind]];
}

/**
 * Why a page's change stopped, in the person's words, as its editor says
 * it: someone saved first, the page is gone, or the server's reason.
 */
export const pageFailureText = (
  words: Words,
  failure: queueOperations.QueueFailure | null,
): string =>
  failure?.kind === 'conflict'
    ? words.edit.changedWhileAway
    : failure?.kind === 'gone'
      ? words.edit.goneWhileAway
      : `${words.edit.notSent} ${failure?.kind === 'refused' ? failure.message : ''}`.trim();

// What this phone's own reasons to stop a change say (`stoppedWhy`).
const WHY = {
  inLoop: 'whyInLoop',
  stillInside: 'whyStillInside',
  mayBeInside: 'whyMayBeInside',
  mayHoldLost: 'whyMayHoldLost',
} as const satisfies Record<StoppedWhy, string>;

/** Why a change stopped, in the web's note's words. */
function stoppedText(rules: OfflineRules, words: Words, entry: Entry): string {
  const { goneKey, REFUSED_KEY, stoppedWhy } = rules;
  const { failure } = entry;
  const why = stoppedWhy(entry);
  if (why) return words.offlineChanges[WHY[why]];
  if (entry.kind === 'page' && !entry.newPage) return pageFailureText(words, failure);
  if (failure?.kind === 'gone') return goneWords(words, goneKey(entry));
  if (entry.kind === 'rename' && failure?.kind === 'conflict') {
    return words.offlineChanges.renamedChoose;
  }
  const reason = failure?.kind === 'refused' ? failure.message : '';
  return `${refusedWords(words, REFUSED_KEY[entry.kind])} ${reason}`.trim();
}

/** What this phone went on without, as it couldn't be read for good (#1613), in the web's note's words. */
export function lostText(rules: Pick<OfflineRules, 'lostWords'>, words: Words, lost: Lost): string {
  const { key, name, file } = rules.lostWords(lost);
  return filled(words.offlineChanges[`lost${capital(key)}` as `lost${Capitalize<LostKey>}`], {
    name: isolated(shown(name || words.pages.untitled)),
    file: isolated(shown(file)),
  });
}

/** The choices a stopped change offers, as the web's note offers them. */
function choicesFor(rules: OfflineRules, entry: Entry, entries: readonly Entry[]): Choice[] {
  const { nothingLeft, publishTriedAgain, stoppedWhy } = rules;
  const { failure } = entry;
  if (entry.kind === 'page') {
    // Its text is kept to copy, waiting or not.
    if (!failure) return ['copyText'];
    return [
      // Sent again where it may go now: refused, or gone, as a page
      // restored since. Not where someone else saved first, which only its
      // editor settles.
      ...(failure.kind !== 'conflict' ? (['tryAgain'] as const) : []),
      // Kept as a page of its own where its page, or its folder, is gone.
      ...(failure.kind === 'gone' ? (['saveAsNew'] as const) : []),
      ...(failure.kind === 'conflict' ? (['openDraft'] as const) : []),
      'copyText',
      'discard',
    ];
  }
  // One that waits may be on its way: it isn't dropped.
  if (!failure) return [];
  // Someone else changed the folder meanwhile: which stays, as the web's
  // note asks it (#1407).
  if (entry.kind === 'rename' && failure.kind === 'conflict') return ['yours', 'theirs'];
  if (nothingLeft(entry)) {
    return [
      ...(entry.kind === 'publish' && publishTriedAgain(entry, entries)
        ? (['tryPublishAgain'] as const)
        : []),
      'ok',
    ];
  }
  // Inside itself, it would only stop again.
  if (stoppedWhy(entry) === 'inLoop') return ['moveOut', 'discard'];
  return ['tryAgain', 'discard'];
}

/** How many changes stopped, and wait for the person to choose: the You tab's badge (#1728). */
export const stoppedCount = (entries: readonly Pick<Entry, 'failure'>[]): number =>
  entries.filter((entry) => entry.failure !== null).length;

/**
 * Of what waits for one page, the change that stopped, which its page says
 * needs a choice (#1728): its text's before any other. Not a Publish, which
 * the page says apart, with Discard (`publishFailed`).
 */
export function pageStopped(entries: readonly Entry[]): Entry | null {
  const stopped = entries.filter((entry) => entry.failure !== null && entry.kind !== 'publish');
  return stopped.find((entry) => entry.kind === 'page') ?? stopped[0] ?? null;
}

/** Each change waiting on this phone, in the order made, as the list shows it. */
export function changeRows(
  rules: OfflineRules,
  words: Words,
  entries: readonly Entry[],
): ChangeRow[] {
  const { changeName, stoppedAbove } = rules;
  // Only while a folder made here stopped can anything wait behind one.
  const anyStopped = entries.some((entry) => entry.kind === 'folder' && entry.failure !== null);
  return entries.map((entry) => {
    const stopped = entry.failure !== null;
    const above = stopped || !anyStopped ? null : stoppedAbove(entry, entries);
    return {
      key: `${entry.kind} ${entry.id}`,
      entry,
      name: shown(changeName(entry, words.pages.untitled)),
      kind: kindOf(words, entry),
      said: stopped ? stoppedText(rules, words, entry) : words.edit.notSentYet,
      stopped,
      waitsFor: above
        ? filled(words.offlineChanges.waitsFor, {
            name: isolated(shown(changeName(above, words.pages.untitled))),
          })
        : null,
      choices: choicesFor(rules, entry, entries),
    };
  });
}
