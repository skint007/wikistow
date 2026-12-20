/**
 * A plugin's start, made once a session for each version, where the app
 * starts it again in every document that shows it (#1469). The web starts a
 * plugin once: its `activate` runs in one place, and what it writes as it
 * starts is written once. On the phone each document, and each frame in it
 * that draws one of its views, runs its `activate` again. So each write a
 * start makes is matched to those every other start of the version made:
 * by its kind and what it writes to (a page, a folder, the pages of a
 * batch), and its place among the start's writes of those. The first start
 * to make the n-th such write makes it; any other start's n-th is answered
 * from it, through `replay`, and not made again. A write no start made yet
 * is made, whichever start makes it, so nothing waits on another start.
 * Reads are always answered afresh, and a write made once the plugin has
 * started is its own.
 */

/** The writes a start may make, of the page operations a plugin calls (`HostPages`). */
export const START_WRITES: ReadonlySet<string> = new Set([
  'pages.create',
  'pages.createFolder',
  'pages.saveDraft',
  'pages.saveDrafts',
  'pages.move',
  'pages.trash',
  'pages.relink',
]);

type Ref = { spaceId: string; pageId: string };

const text = (value: unknown) => typeof value === 'string';
const field = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;
const refOf = (value: unknown): Ref | null => {
  const spaceId = field(value, 'spaceId');
  const pageId = field(value, 'pageId');
  return text(spaceId) && text(pageId)
    ? { spaceId: spaceId as string, pageId: pageId as string }
    : null;
};
const folderOf = (value: unknown) => {
  const spaceId = field(value, 'spaceId');
  const folderId = field(value, 'folderId');
  return text(spaceId) && (folderId === null || text(folderId)) ? [spaceId, folderId] : null;
};
/** Each item's page, or null unless every item names one. */
const pagesOf = (value: unknown, pick: (item: unknown) => unknown) => {
  if (!Array.isArray(value)) return null;
  const refs = value.map((item) => refOf(pick(item)));
  return refs.every((ref) => ref !== null) ? refs : null;
};

/**
 * What a write writes to, as text, or null for one whose arguments don't
 * name it plainly, which is made as it is and matched to none.
 */
export function startTarget(call: string, args: readonly unknown[]): string | null {
  const [first, second] = args;
  let target: unknown;
  switch (call) {
    case 'pages.create':
    case 'pages.createFolder':
      target = folderOf(first);
      break;
    case 'pages.saveDraft':
      target = refOf(first);
      break;
    case 'pages.saveDrafts':
      target = pagesOf(first, (item) => field(item, 'page'));
      break;
    case 'pages.trash':
      target = pagesOf(first, (item) => item);
      break;
    case 'pages.move': {
      const spaceId = field(first, 'spaceId');
      const id = field(first, 'id');
      const to = folderOf(second);
      target = text(spaceId) && text(id) && to ? [spaceId, id, to] : null;
      break;
    }
    case 'pages.relink': {
      const from = pagesOf(first, (move) => field(field(move, 'from'), 'page'));
      const to = pagesOf(first, (move) => field(field(move, 'to'), 'page'));
      target = from && to ? [from, to] : null;
      break;
    }
    default:
      return null;
  }
  if (target === null) return null;
  return `${call} ${JSON.stringify(target)}`;
}

export type StartWrites = {
  /**
   * Answer `call`, a write made by the start `start` of the plugin version
   * `version` (a key the app gives, such as the plugin's ID and installed
   * hash): `make` makes it, unless another start of that version made its
   * counterpart, whose answer `replay` gives this start (a page's version
   * read afresh, say, so it is given only what it may read now).
   */
  answer(
    version: string,
    start: string,
    call: string,
    args: readonly unknown[],
    make: () => Promise<unknown>,
    replay: (made: unknown) => Promise<unknown>,
  ): Promise<unknown>;
  /** Forget `version`'s starts, so its next start makes its writes again, as when it is turned off. */
  forget(version: string): void;
};

type Version = {
  /** Each write made at a start, by what it writes to, in order: its answer, failure and all. */
  made: Map<string, { answer: Promise<unknown> }[]>;
  /** How many of each its starts have made, by start. */
  counted: Map<string, Map<string, number>>;
};

export function startWrites(): StartWrites {
  const versions = new Map<string, Version>();
  return {
    async answer(version, start, call, args, make, replay) {
      const target = startTarget(call, args);
      if (target === null) return make();
      let kept = versions.get(version);
      if (!kept) {
        kept = { made: new Map(), counted: new Map() };
        versions.set(version, kept);
      }
      const counts = kept.counted.get(start) ?? new Map<string, number>();
      kept.counted.set(start, counts);
      const index = counts.get(target) ?? 0;
      counts.set(target, index + 1);
      const made = kept.made.get(target) ?? [];
      kept.made.set(target, made);
      const found = made[index];
      if (found) return replay(await found.answer);
      // Kept before anything waits, so another start's n-th finds it at once.
      const answer = make();
      made[index] = { answer };
      return answer;
    },
    forget(version) {
      versions.delete(version);
    },
  };
}

const isVersion = (value: unknown): value is Ref & { revision: string } =>
  refOf(value) !== null && text(field(value, 'revision'));

/**
 * A start's answer as another start is given it: each page version in it
 * (a made or saved page, a batch's results) read afresh through `read`, the
 * plugin's own page operations, so it is checked against the page access
 * the person set now and holds the page as it is now. A failure to read
 * it is the batch's failure for that page, or the call's. What names no
 * page's content (a folder made, a move, a trash's yes or no) is given as
 * it was.
 */
export function replayFrom(read: (ref: Ref) => Promise<unknown>) {
  const again = (version: Ref) => read({ spaceId: version.spaceId, pageId: version.pageId });
  return async (made: unknown): Promise<unknown> => {
    if (isVersion(made)) return again(made);
    if (!Array.isArray(made)) return made;
    return Promise.all(
      made.map(async (result: unknown) => {
        const version = field(result, 'version');
        if (field(result, 'ok') !== true || !isVersion(version)) return result;
        const page = field(result, 'page');
        try {
          return { page, ok: true, version: await again(version) };
        } catch (error) {
          const code = field(error, 'code');
          return {
            page,
            ok: false,
            code: text(code) ? code : 'failed',
            message: error instanceof Error ? error.message : 'Something went wrong',
          };
        }
      }),
    );
  };
}
