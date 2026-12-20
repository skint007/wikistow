import { PageId, RevisionId, SpaceId } from '@wikistow/contracts';
import {
  BATCH_LIMIT,
  PluginError,
  type DraftResult,
  type Json,
  type PageChange,
  type PageHandle,
  type PageRef,
  type PageVersion,
} from '@wikistow/plugin-sdk';
import { METHODS } from '@wikistow/plugin-sdk/protocol';
import * as searchOperations from '../operations/search.ts';
import { pageRows, queryRows, readableSpace, readPluginQuery } from '../plugin-host/page-rows.ts';
import type { Caller, HostPages } from '../plugin-host/pages.ts';
import { checkMoves, linkableAs, moveTargets, relinkPage } from '../plugin-host/relink.ts';
import { indexedContent } from '../search.ts';

/** The space the workshop's sample pages are in, which no real page is. */
export const SAMPLE_SPACE = 'workshop-samples';

/**
 * A page of the workshop's own (#257): disposable text the preview shows
 * and the plugin being built reads and changes, kept with the draft
 * (#314). A real page comes in only as a copy the person chose to take,
 * which is never kept.
 */
export type Sample = {
  pageId: string;
  title: string;
  markdown: string;
  data: Json | null;
  /** Counts every change, the base a plugin's save names. */
  revision: number;
  /** Counts changes made outside the preview's editor, which shows them afresh. */
  outside: number;
  /** The real page it is a copy of, by title, if the person took one. */
  copyOf: string | null;
};

const unloaded = () => new PluginError('unloaded', 'The plugin was turned off');
/** A batch's failure for one sample: the samples' own errors are `PluginError`s already. */
const failure = (error: unknown) =>
  error instanceof PluginError
    ? error
    : new PluginError('failed', error instanceof Error ? error.message : 'Something went wrong');
const elsewhere = () =>
  new PluginError('not-found', 'The workshop’s preview has only its own sample pages');

const invalidArguments = () => new PluginError('invalid', 'Invalid arguments or ID');

/** How deep a sample's data may nest, as the app's strict JSON reader reads it (`MAX_DEPTH`). */
const MAX_DEPTH = 256;

/**
 * `value` as plain JSON, each member read once and nothing of it run: no
 * `toJSON`, no prototype's. Anything else is refused, not changed: a number
 * that isn't finite, an undefined member, a hole in a list, an object that
 * isn't a plain one (a date, a map), a cycle, or nesting past `MAX_DEPTH`.
 * A key named `__proto__` stays an own key.
 */
function plainJson(value: unknown, depth = 0, path = new Set<object>()): Json {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw invalidArguments();
    return value;
  }
  if (typeof value !== 'object' || depth >= MAX_DEPTH || path.has(value)) throw invalidArguments();
  path.add(value);
  try {
    if (Array.isArray(value)) {
      const list: Json[] = [];
      for (let at = 0; at < value.length; at += 1) {
        if (!(at in value)) throw invalidArguments();
        list.push(plainJson(value[at], depth + 1, path));
      }
      return list;
    }
    const prototype = Object.getPrototypeOf(value) as unknown;
    if (prototype !== Object.prototype && prototype !== null) throw invalidArguments();
    const object: Record<string, Json> = {};
    for (const key of Object.keys(value)) {
      const member: unknown = (value as Record<string, unknown>)[key];
      if (member === undefined) throw invalidArguments();
      Object.defineProperty(object, key, {
        value: plainJson(member, depth + 1, path),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return object;
  } finally {
    path.delete(value);
  }
}

/**
 * The fields `keys` of `value`, each read once: left out where undefined,
 * as an optional field is; `data` as plain JSON, `page` as a page's
 * reference, anything else as it is, for the SDK's schema to check.
 */
function fieldsOf(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalidArguments();
  const fields: Record<string, unknown> = {};
  for (const key of keys) {
    const field: unknown = (value as Record<string, unknown>)[key];
    if (field === undefined) continue;
    fields[key] =
      key === 'data'
        ? plainJson(field)
        : key === 'page'
          ? fieldsOf(field, ['spaceId', 'pageId'])
          : field;
  }
  return fields;
}

const CHANGE = ['title', 'markdown', 'data'] as const;

/** What each write takes, as the SDK names it: its arguments, each copied by `fieldsOf`. */
const TAKES = {
  'pages.create': [['spaceId', 'folderId'], CHANGE],
  'pages.saveDraft': [
    ['spaceId', 'pageId'],
    ['base', ...CHANGE],
  ],
  'page.edit': [CHANGE],
} as const;

/**
 * `args` as the SDK types `method`'s (`METHODS`), as the app's host checks
 * a plugin's call before its page operations see it: a change's title and
 * Markdown text or left out, its data JSON; anything else, or more
 * arguments than it takes, is refused `invalid` before it reaches a sample
 * (#1472). What is checked is a copy of the fields the SDK names, each read
 * once (`fieldsOf`), and that copy is what is saved, so nothing can change
 * between the two. Zod's own copy isn't used: it would drop a data key
 * named `__proto__`.
 */
function checked<A extends unknown[]>(
  method: 'pages.create' | 'pages.saveDraft' | 'pages.saveDrafts' | 'page.edit',
  args: unknown[],
): A {
  try {
    let copy: unknown[];
    if (method === 'pages.saveDrafts') {
      const [changes] = args;
      if (args.length > 1 || !Array.isArray(changes)) throw invalidArguments();
      copy = [
        Array.from(changes, (change: unknown) => fieldsOf(change, ['page', 'base', ...CHANGE])),
      ];
    } else {
      const takes = TAKES[method];
      if (args.length > takes.length) throw invalidArguments();
      copy = takes.map((keys, at) => fieldsOf(args[at], keys));
    }
    if (!METHODS[method].safeParse(copy).success) throw invalidArguments();
    return copy as A;
  } catch {
    // Its own refusal, or one of the SDK's checks thrown, nested too deeply for it.
    throw invalidArguments();
  }
}

/** The preview's editor of a sample: what is typed handed over, and its cursor. */
export type SampleEditor = {
  handOver: () => void;
  /** What is selected, as Markdown, or `''`. */
  selection: () => string;
  /** Put Markdown in at the cursor, as the person's edit. */
  insert: (markdown: string) => void;
};

/** The sample page shown, as a command or view gets a handle on it. */
export type SampleShown = { page: PageRef; version: PageVersion['version'] };

/**
 * What a plugin asks to move to the trash (`host.pages.trash`), as each app
 * asks the person: its name, and each page's title with its folders.
 */
export type SampleTrashRequest = {
  plugin: string;
  pages: readonly { title: string | null; folders: readonly string[] }[];
};

/**
 * The workshop's sample pages, in the order they were made. `askTrash`
 * asks the person, as the app asks before a plugin's trash: true once they
 * agree, false if they say no or `signal` aborts first.
 */
export function sampleStore({
  askTrash,
}: {
  askTrash: (request: SampleTrashRequest, signal: AbortSignal) => Promise<boolean>;
}) {
  let samples: Sample[] = [];
  let made = 0;
  /** A copy of a real page was made here, even if something was written over it since. */
  let copied = false;
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };

  /** The preview's editor of each sample shown: each hands over what is typed in it. */
  const editors = new Map<string, SampleEditor>();
  /** What is typed in a sample's editor, into the store first, as the app saves a draft's typing before a plugin reads or edits it. */
  const flush = (pageId: string) => editors.get(pageId)?.handOver();

  const find = (ref: PageRef) =>
    ref.spaceId === SAMPLE_SPACE
      ? samples.find((sample) => sample.pageId === ref.pageId)
      : undefined;

  /**
   * When each sample last changed in this session, as the index's `updated`
   * would have it; one restored with the draft has none until it changes.
   */
  const savedAt = new Map<string, string>();

  const set = (pageId: string, change: Partial<Sample>, outside: boolean) => {
    savedAt.set(pageId, new Date().toISOString());
    samples = samples.map((sample) =>
      sample.pageId === pageId
        ? {
            ...sample,
            ...change,
            revision: sample.revision + 1,
            outside: sample.outside + (outside ? 1 : 0),
          }
        : sample,
    );
    changed();
  };

  const add = (page: Pick<Sample, 'title' | 'markdown' | 'data' | 'copyOf'>): Sample => {
    made += 1;
    if (page.copyOf !== null) copied = true;
    const sample: Sample = { ...page, pageId: `sample-${made}`, revision: 1, outside: 0 };
    samples = [...samples, sample];
    savedAt.set(sample.pageId, new Date().toISOString());
    changed();
    return sample;
  };

  const versionOf = (sample: Sample, version: PageVersion['version']): PageVersion => ({
    spaceId: SAMPLE_SPACE,
    pageId: sample.pageId,
    folderId: null,
    title: sample.title,
    markdown: sample.markdown,
    revision: String(sample.revision),
    version,
    data: sample.data,
  });

  /**
   * Samples the previewed plugin made or changed while a copy of a real
   * page was among them, by ID: they may hold its text, so they aren't
   * kept with the conversation either (#314).
   */
  const fromCopies = new Set<string>();
  const byPlugin = (pageId: string) => {
    if (copied) fromCopies.add(pageId);
  };

  /** Apply a plugin's `change` to `ref` on top of `base`; a newer revision is a conflict. */
  const save = (ref: PageRef, base: string, change: PageChange) => {
    const sample = find(ref);
    if (!sample) throw elsewhere();
    byPlugin(sample.pageId);
    if (String(sample.revision) !== base) {
      throw new PluginError('conflict', 'This sample changed since that revision; read it again');
    }
    set(
      sample.pageId,
      {
        ...(change.title === undefined ? {} : { title: change.title }),
        ...(change.markdown === undefined ? {} : { markdown: change.markdown }),
        ...(change.data === undefined ? {} : { data: change.data }),
      },
      true,
    );
    const saved = find(ref);
    if (!saved) throw elsewhere();
    return versionOf(saved, 'draft');
  };

  /** The samples as the app's search index would hold them, with what is typed: drafts, at the top of the space. */
  const indexed = () => {
    for (const pageId of editors.keys()) flush(pageId);
    const index = new searchOperations.PageIndex();
    const spaceId = SpaceId.parse(SAMPLE_SPACE);
    for (const sample of samples) {
      index.addText(
        {
          spaceId,
          pageId: PageId.parse(sample.pageId),
          revisionId: RevisionId.parse(String(sample.revision)),
          parentId: null,
          folderIds: [],
          path: [],
          draft: true,
          unpublished: false,
        },
        {
          title: sample.title,
          ...indexedContent(sample.markdown),
          updated: savedAt.get(sample.pageId) ?? null,
        },
      );
    }
    return readableSpace(
      index.list({ spaceId }),
      { folders: [], pages: samples.map((sample) => ({ id: sample.pageId, parentId: null })) },
      () => true,
    );
  };

  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: () => samples,

    /** How many samples were made: the next is `sample-<made + 1>`. */
    made: () => made,

    /** Samples that may hold a copy's text, which the plugin wrote while one was here. */
    fromCopies: (): ReadonlySet<string> => fromCopies,

    /**
     * Start from samples kept with the draft (#314), before any is made
     * here. Numbering carries on after `count`, so a sample the kept
     * conversation names, such as a copy that wasn't kept, is never another.
     */
    restore(
      kept: readonly Pick<Sample, 'pageId' | 'title' | 'markdown' | 'data'>[],
      count: number,
    ) {
      if (made > 0) return;
      made = count;
      samples = kept.map((page) => ({ ...page, revision: 1, outside: 0, copyOf: null }));
      changed();
    },

    /** Add a sample page, or with `pageId` replace one's title and text. */
    put({
      pageId,
      title,
      markdown,
      copyOf = null,
    }: {
      pageId?: string | undefined;
      title: string;
      markdown: string;
      copyOf?: string | null;
    }): Sample {
      if (pageId === undefined) return add({ title, markdown, data: null, copyOf });
      if (!samples.some((sample) => sample.pageId === pageId)) {
        throw new Error(`There’s no sample page ${pageId}.`);
      }
      if (copyOf !== null) copied = true;
      set(pageId, { title, markdown, copyOf }, true);
      const sample = samples.find((s) => s.pageId === pageId);
      if (!sample) throw new Error(`There’s no sample page ${pageId}.`);
      return sample;
    },

    /** The preview's editor shows `pageId`, until the returned function runs. */
    editing(pageId: string, editor: SampleEditor) {
      editors.set(pageId, editor);
      return () => {
        if (editors.get(pageId) === editor) editors.delete(pageId);
      };
    },

    /** Every sample with what is typed in its editor, for reading them all. */
    flushed() {
      for (const pageId of editors.keys()) flush(pageId);
      return samples;
    },

    /**
     * The person typed in the preview's editor, which already shows it, drawn
     * for the sample's `outside` count. Its new revision, or null if nothing
     * changed, or the report is from an editor a change from outside replaced.
     */
    typed(pageId: string, markdown: string, outside: number): string | null {
      const sample = samples.find((s) => s.pageId === pageId);
      if (!sample || sample.outside !== outside || sample.markdown === markdown) return null;
      set(pageId, { markdown }, false);
      return String(sample.revision + 1);
    },

    /**
     * The page operations the plugin in the preview gets: its sample pages
     * only, within the access its manifest asks for. Folders and moves
     * aren't in a workshop.
     */
    pages(caller: Caller): HostPages {
      const allow = (needs: 'read' | 'write') => {
        if (!caller.live()) throw unloaded();
        if (caller.access === 'none' || (needs === 'write' && caller.access !== 'write')) {
          throw new PluginError(
            'not-granted',
            needs === 'write'
              ? 'Its manifest doesn’t ask to change pages ("access": "write")'
              : 'Its manifest asks for no page access ("access")',
          );
        }
        if (needs === 'write') caller.write();
      };
      return {
        async read(ref) {
          allow('read');
          flush(ref.pageId);
          const sample = find(ref);
          if (!sample) throw elsewhere();
          return versionOf(sample, 'draft');
        },
        async list({ spaceId, folderId }) {
          allow('read');
          if (spaceId !== SAMPLE_SPACE || folderId !== null) throw elsewhere();
          return samples.map((sample) => ({
            kind: 'page',
            spaceId: SAMPLE_SPACE,
            pageId: sample.pageId,
            title: sample.title,
          }));
        },
        async tree(spaceId) {
          allow('read');
          if (spaceId !== SAMPLE_SPACE) throw elsewhere();
          return samples.map((sample) => ({
            kind: 'page',
            spaceId: SAMPLE_SPACE,
            pageId: sample.pageId,
            title: sample.title,
            parentId: null,
          }));
        },
        async search(text, options) {
          allow('read');
          for (const pageId of editors.keys()) flush(pageId);
          const needle = text.toLowerCase();
          return samples
            .filter((sample) =>
              `${sample.title}\n${sample.markdown}`.toLowerCase().includes(needle),
            )
            .slice(0, options?.limit ?? 20)
            .map((sample) => ({
              spaceId: SAMPLE_SPACE,
              pageId: sample.pageId,
              title: sample.title,
              draft: true,
            }));
        },
        async index(spaceId) {
          allow('read');
          if (spaceId !== SAMPLE_SPACE) throw elsewhere();
          return pageRows(indexed());
        },
        async query(query) {
          allow('read');
          const read = readPluginQuery(query);
          if (query.spaceId !== SAMPLE_SPACE) throw elsewhere();
          return queryRows(read, indexed());
        },
        async create(...args: unknown[]) {
          const [{ spaceId, folderId }, { title, markdown = '', data }] = checked<
            Parameters<HostPages['create']>
          >('pages.create', args);
          allow('write');
          if (spaceId !== SAMPLE_SPACE || folderId !== null) throw elsewhere();
          const sample = add({ title, markdown, data: data ?? null, copyOf: null });
          byPlugin(sample.pageId);
          caller.wrote({ spaceId: SAMPLE_SPACE, pageId: sample.pageId }, String(sample.revision));
          return versionOf(sample, 'draft');
        },
        async createFolder() {
          allow('write');
          throw new PluginError('unsupported', 'The workshop’s preview has no folders');
        },
        async saveDraft(...args: unknown[]) {
          const [ref, { base, ...change }] = checked<Parameters<HostPages['saveDraft']>>(
            'pages.saveDraft',
            args,
          );
          allow('write');
          flush(ref.pageId);
          const saved = save(ref, base, change);
          caller.wrote(ref, saved.revision);
          return saved;
        },
        async move() {
          allow('write');
          throw new PluginError('unsupported', 'The workshop’s preview has no folders');
        },
        // A batch is one write, as in the app, saved at once: samples have no server to pace.
        async saveDrafts(...args: unknown[]) {
          const [given] = args;
          if (Array.isArray(given) && given.length > BATCH_LIMIT)
            throw new PluginError('invalid', `At most ${BATCH_LIMIT} pages a batch`);
          const [changes] = checked<Parameters<HostPages['saveDrafts']>>('pages.saveDrafts', args);
          if (changes.some(({ page }) => !find(page))) throw elsewhere();
          if (changes.length === 0) {
            allow('read');
            return [];
          }
          allow('write');
          return changes.map(({ page: ref, base, ...change }): DraftResult => {
            const page = { spaceId: ref.spaceId, pageId: ref.pageId };
            try {
              flush(page.pageId);
              const version = save(page, base, change);
              caller.wrote(page, version.revision);
              return { page, ok: true, version };
            } catch (error) {
              const { code, message } = failure(error);
              return { page, ok: false, code, message };
            }
          });
        },
        // Asked as the app asks: once, listing them all. They go for good, as samples do.
        async trash(refs) {
          if (refs.length === 0 || refs.length > BATCH_LIMIT)
            throw new PluginError('invalid', `From 1 to ${BATCH_LIMIT} pages at a time`);
          const found = refs.map(find);
          if (found.some((sample) => !sample)) throw elsewhere();
          allow('write');
          const ids = new Set(found.flatMap((sample) => (sample ? [sample.pageId] : [])));
          const agreed = await askTrash(
            {
              plugin: caller.name,
              pages: samples
                .filter(({ pageId }) => ids.has(pageId))
                .map(({ title }) => ({ title, folders: [] })),
            },
            caller.signal,
          );
          if (!agreed || !caller.live()) return false;
          samples = samples.filter(({ pageId }) => !ids.has(pageId));
          changed();
          return true;
        },
        async relink(moves) {
          checkMoves(moves);
          const [first] = moves;
          if (!first) return [];
          if (first.from.page.spaceId !== SAMPLE_SPACE) throw elsewhere();
          if (moves.some(({ from, to }) => !find(from.page) || !find(to.page))) throw elsewhere();
          // Reading, as in the app: a write only once a sample changes.
          allow('read');
          let counted = false;
          for (const pageId of editors.keys()) flush(pageId);
          const linkable = linkableAs(
            samples.map(({ pageId, title }) => ({ id: pageId, title, folders: [] })),
          );
          const targets = moveTargets(moves, linkable);
          const results: DraftResult[] = [];
          for (const sample of samples) {
            const page = { spaceId: SAMPLE_SPACE, pageId: sample.pageId };
            try {
              // Samples hold no link table: links name them by title.
              const markdown = relinkPage(
                sample.markdown,
                sample.pageId,
                new Map(),
                moves,
                targets,
                linkable,
              );
              if (markdown === null) continue;
              if (!counted) {
                allow('write');
                counted = true;
              }
              const version = save(page, String(sample.revision), { markdown });
              caller.wrote(page, version.revision);
              results.push({ page, ok: true, version });
            } catch (error) {
              const { code, message } = failure(error);
              results.push({ page, ok: false, code, message });
            }
          }
          return results;
        },
      };
    },

    /**
     * The handle a command or view gets for a sample shown: it reads the
     * sample as it is now, and, in the preview's editor, `edit` changes it
     * as the person's edit would, on top of what it last read. `read`: the
     * revision it last read, where the handle is held elsewhere, as in a
     * phone's preview page, which asks for each of its calls afresh.
     */
    handle(caller: Caller, shown: SampleShown, read: string | null = null): PageHandle {
      let lastRead: string | null = read;
      return {
        page: { ...shown.page },
        read: async () => {
          if (!caller.live()) throw unloaded();
          flush(shown.page.pageId);
          const sample = find(shown.page);
          if (!sample) throw elsewhere();
          lastRead = String(sample.revision);
          return versionOf(sample, shown.version);
        },
        edit:
          shown.version === 'draft'
            ? async (...args: unknown[]) => {
                if (!caller.live()) throw unloaded();
                const [change] = checked<[PageChange]>('page.edit', args);
                caller.write();
                // What was typed since it read makes its edit a conflict, as in a draft.
                flush(shown.page.pageId);
                const sample = find(shown.page);
                if (!sample) throw elsewhere();
                const saved = save(shown.page, lastRead ?? String(sample.revision), change);
                lastRead = saved.revision;
                return saved;
              }
            : null,
        // At the cursor in the preview's editor, as in a draft.
        editor:
          shown.version === 'draft'
            ? {
                selection: async () => {
                  if (!caller.live()) throw unloaded();
                  return editors.get(shown.page.pageId)?.selection() ?? '';
                },
                insert: async (markdown: string) => {
                  if (!caller.live()) throw unloaded();
                  const editor = editors.get(shown.page.pageId);
                  if (!editor) throw new PluginError('unloaded', 'The preview’s editor was closed');
                  caller.write();
                  byPlugin(shown.page.pageId);
                  editor.insert(markdown);
                },
              }
            : null,
      };
    },
  };
}

export type SampleStore = ReturnType<typeof sampleStore>;
