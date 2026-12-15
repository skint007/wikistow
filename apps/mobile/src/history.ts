// A page's History as the web's sheet lists it (`history-sheet.tsx`, ADR
// 0008): published versions, newest first, the newest `LISTED` until more
// are asked for; a version made by changes while reading says what
// changed, and a run of them by one publisher folds into its newest. Pure,
// so Node's tests run it; `HistorySheet` draws it.
import type { ChangeSummary, ClientContext, pageOperations } from '@wikistow/client';
import type { RevisionId } from '@wikistow/contracts';
import { filled, type Words } from './words';

/** How many versions History lists at first, and adds each time more are asked for. */
export const LISTED = 20;

export type Version = Awaited<ReturnType<typeof pageOperations.loadHistory>>[number];

/** At most this many properties are named in a change; the rest are counted. */
const NAMED = 3;

/**
 * A change as History says it: "Ticked 3, unticked 1, changed servings".
 * Each clause has its own words for coming first, so no language's
 * capitals are made in code, and property names stay as written. The
 * phone's words have no plurals: a count is said as a number beside them.
 */
export function changeLabel(words: Words, { ticked, unticked, properties }: ChangeSummary): string {
  const said = words.pageHistory;
  const parts: string[] = [];
  const first = () => parts.length === 0;
  const count = (n: number) => ({ count: String(n) });
  if (ticked > 0) parts.push(filled(first() ? said.firstTicked : said.ticked, count(ticked)));
  if (unticked > 0)
    parts.push(filled(first() ? said.firstUnticked : said.unticked, count(unticked)));
  if (properties.length > 0) {
    const more = properties.length > NAMED;
    const named = more ? properties.slice(0, NAMED) : properties.slice(0, -1);
    const last = more
      ? filled(said.more, count(properties.length - NAMED))
      : (properties.at(-1) ?? '');
    const names =
      named.length > 0 ? filled(said.list, { items: named.join(said.comma), last }) : last;
    parts.push(filled(first() ? said.firstChanged : said.changed, { names }));
  }
  if (parts.length === 0) return said.whileReading;
  return parts.join(said.comma);
}

/**
 * Who published a version, as the web names them (`AgentName`, section
 * 9.5): a person by the server's account name, or "Someone"; an agent of
 * this person's by their own name for it, "(for you)"; anyone else's by the
 * server's name for it, quoted, for the person it acts for, by this
 * person's own name for them where they have one.
 */
export function publisherName(
  words: Words,
  { publisher }: Pick<Version, 'publisher'>,
  names: {
    /** This person's own name for one of their agents (`agentLabelName`), or null. */
    ownAgent: (agentId: string) => string | null;
    /** This person's own name for someone, from their contacts record, or null. */
    contact: (id: string) => string | null;
    /** A name as the page shows it: control characters shown, and isolated in the sentence. */
    shown: (text: string) => string;
  },
): string {
  const said = words.pageHistory;
  if (publisher.agentName === null) {
    return publisher.name === null ? said.someone : names.shown(publisher.name);
  }
  const own = names.ownAgent(publisher.identityId);
  if (own !== null) return `${names.shown(own)} ${said.forYou}`;
  const label = publisher.personId === null ? null : names.contact(publisher.personId);
  const person = label
    ? names.shown(label)
    : publisher.name === null
      ? null
      : filled(said.quoted, { name: names.shown(publisher.name) });
  const agent = filled(said.quoted, { name: names.shown(publisher.agentName) });
  return `${agent} ${person === null ? said.forSomeone : filled(said.forPerson, { person })}`;
}

/** One line of the list: a version, or where readers' history starts. */
export type HistoryLine =
  | {
      kind: 'version';
      version: Version;
      /** Its place among the versions listed: 0 is the latest. */
      index: number;
      /** What it changed while reading, or null for an ordinary publish. */
      change: ChangeSummary | null;
      /** It is the one the page shows (`showing`). */
      current: boolean;
      /** The newest of a run, with the earlier ones it folds (0 for none), and whether they show. */
      fold: { earlier: number; open: boolean } | null;
    }
  | { kind: 'readersStart'; after: RevisionId };

/**
 * The lines History draws for `shown`, the versions listed. A run of
 * versions made by changes while reading, by one publisher, folds into its
 * newest, unless `unfolded` names it or the version viewed is in it; the
 * version readers' history starts at is in none, so its line stays in
 * place. `showing` is the version the page shows, or null for the latest.
 */
export function historyLines({
  shown,
  changeOf,
  showing,
  readersFrom,
  unfolded,
}: {
  shown: readonly Version[];
  changeOf: (version: Version) => ChangeSummary | null;
  showing: RevisionId | null;
  /** Where readers' history starts (`readerHistoryFrom`), which editors are told; null for readers. */
  readersFrom: number | null;
  unfolded: ReadonlySet<RevisionId>;
}): HistoryLine[] {
  const isCurrent = (version: Version) =>
    showing === version.revisionId || (showing === null && version === shown[0]);
  // Readers lost the versions below this one when the page was unpublished.
  const readersStart = (version: Version) =>
    readersFrom !== null && readersFrom > 1 && version.publishedSeq === readersFrom;
  const runs: Version[][] = [];
  for (const version of shown) {
    const run = runs.at(-1);
    const last = run?.at(-1);
    const joins =
      run !== undefined &&
      last !== undefined &&
      changeOf(last) !== null &&
      changeOf(version) !== null &&
      last.publisher.identityId === version.publisher.identityId &&
      !readersStart(last) &&
      !readersStart(version);
    if (joins) run.push(version);
    else runs.push([version]);
  }
  const lines: HistoryLine[] = [];
  for (const run of runs) {
    const [newest] = run;
    if (!newest) continue;
    // The version viewed is never folded away.
    const whole = run.slice(1).some(isCurrent);
    const open = whole || unfolded.has(newest.revisionId);
    const earlier = run.length - 1;
    for (const version of open ? run : [newest]) {
      lines.push({
        kind: 'version',
        version,
        index: shown.indexOf(version),
        change: changeOf(version),
        current: isCurrent(version),
        fold: version === newest && earlier > 0 && !whole ? { earlier, open } : null,
      });
      if (readersStart(version)) lines.push({ kind: 'readersStart', after: version.revisionId });
    }
  }
  return lines;
}
