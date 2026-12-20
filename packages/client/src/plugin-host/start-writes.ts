/**
 * A plugin's start, made once a session for each version, where the app
 * starts it again in every document that shows it (#1469). The web starts a
 * plugin once: its `activate` runs in one place, and what it writes as it
 * starts is written once. On the phone each document, and each frame in it
 * that draws one of its views, runs its `activate` again. So a write a
 * start makes is matched to the same write, the same call with the same
 * arguments, as the n-th of those its start made (`occurrence`, which the
 * page counts for each frame's start), that another start of the version
 * made. The first start to make it makes it; any other start is answered
 * from it, through `replay`, and it isn't made again. A write that differs
 * in anything is its own, made as it comes: nothing is answered for a write
 * that wasn't asked. A write that failed is kept by none, so the next start
 * tries it again, as it would on its own. Nothing waits on another start.
 */

/** The writes a start's are matched among, of the page operations a plugin calls (`HostPages`). */
export const START_WRITES: ReadonlySet<string> = new Set([
  'pages.create',
  'pages.createFolder',
  'pages.saveDraft',
  'pages.saveDrafts',
  'pages.move',
  'pages.trash',
]);

type Ref = { spaceId: string; pageId: string };

const text = (value: unknown): value is string => typeof value === 'string';
const field = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;
const versionRef = (value: unknown): Ref | null => {
  const spaceId = field(value, 'spaceId');
  const pageId = field(value, 'pageId');
  return text(spaceId) && text(pageId) && text(field(value, 'revision'))
    ? { spaceId, pageId }
    : null;
};

/**
 * A start's answer as it is kept for the others: the page each version in
 * it is of, not its text, which is read afresh for each (`replayFrom`).
 */
export type KeptAnswer =
  | { kind: 'version'; page: Ref }
  | {
      kind: 'results';
      results: (
        | { page: unknown; ok: true; version: Ref }
        | { page: unknown; ok: false; code: unknown; message: unknown }
      )[];
    }
  | { kind: 'as-is'; value: unknown };

/** What a write answered, kept: a page version, a batch's results, or what names no page's text. */
export function keptAnswer(made: unknown): KeptAnswer {
  const page = versionRef(made);
  if (page) return { kind: 'version', page };
  if (Array.isArray(made))
    return {
      kind: 'results',
      results: made.map((result: unknown) => {
        const version = versionRef(field(result, 'version'));
        return field(result, 'ok') === true && version
          ? { page: field(result, 'page'), ok: true as const, version }
          : {
              page: field(result, 'page'),
              ok: false as const,
              code: field(result, 'code'),
              message: field(result, 'message'),
            };
      }),
    };
  return { kind: 'as-is', value: made };
}

/**
 * A kept answer as another start is given it: each page version in it read
 * afresh through `read`, the plugin's own page operations, so it is checked
 * against the page access the person set now and holds the page as it is
 * now. A batch's page that can't be read so is its failure there.
 */
export function replayFrom(read: (ref: Ref) => Promise<unknown>) {
  return async (kept: KeptAnswer): Promise<unknown> => {
    if (kept.kind === 'version') return read(kept.page);
    if (kept.kind === 'as-is') return kept.value;
    return Promise.all(
      kept.results.map(async (result) => {
        if (!result.ok) return result;
        try {
          return { page: result.page, ok: true, version: await read(result.version) };
        } catch (error) {
          const code = field(error, 'code');
          return {
            page: result.page,
            ok: false,
            code: text(code) ? code : 'failed',
            message: error instanceof Error ? error.message : 'Something went wrong',
          };
        }
      }),
    );
  };
}

export type StartWrites = {
  /**
   * Answer `call` with `args`, a write a start of the plugin version
   * `version` (a key the app gives, such as the plugin's ID and installed
   * hash) makes as the `occurrence`-th of the same in that start: `make`
   * makes it, unless another start of that version made it, whose answer
   * `replay` gives this one.
   */
  answer(
    version: string,
    call: string,
    args: readonly unknown[],
    occurrence: number,
    make: () => Promise<unknown>,
    replay: (kept: KeptAnswer) => Promise<unknown>,
  ): Promise<unknown>;
  /** Forget `version`'s starts, so its next start makes its writes again, as when it is turned off. */
  forget(version: string): void;
};

export function startWrites(): StartWrites {
  const versions = new Map<string, Map<string, Promise<KeptAnswer>>>();
  return {
    async answer(version, call, args, occurrence, make, replay) {
      let key: string;
      try {
        key = `${call} ${JSON.stringify(args)} #${occurrence}`;
      } catch {
        return make();
      }
      let made = versions.get(version);
      if (!made) {
        made = new Map();
        versions.set(version, made);
      }
      const found = made.get(key);
      if (found) return replay(await found);
      // Kept before anything waits, so another start's finds it at once.
      const answer = make();
      const kept = answer.then(keptAnswer);
      made.set(key, kept);
      const mine = made;
      // Failed: kept by none, so the next start makes it afresh.
      kept.catch(() => {
        if (mine.get(key) === kept) mine.delete(key);
      });
      return answer;
    },
    forget(version) {
      versions.delete(version);
    },
  };
}
