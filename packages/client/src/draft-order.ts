import {
  importRoutes,
  liveRoutes,
  pageRoutes,
  structureRoutes,
  type PageId,
  type RevisionId,
} from '@wikistow/contracts';
import { ApiError, type ApiClient, type CallInput, type CallOptions } from './api/client.ts';

/** What this session knows of one page's drafts, once it has sent one of its own. */
type PageDrafts = {
  /** Each draft of this session's the server took, and the one it went on top of. */
  savedOn: Map<RevisionId, RevisionId>;
  /** Heads the server named, but those known to be older than a draft it took since. */
  named: Set<RevisionId>;
};

type HeadNamed = (pageId: PageId, head: RevisionId, options: { listed: boolean }) => void;

/**
 * Which drafts of a page are older than one this session saved (#1844), in
 * memory only: offline, the page's head comes from what the device keeps,
 * and the keeper follows a save a little later, so the head may be a draft
 * this session has saved over since, which is no news.
 *
 * It rests on what the server does: it takes a draft only on top of the
 * page's head, and no head goes back to an earlier ID. So the draft a save
 * went on top of is older than it, and so is any head the server named
 * before that save was sent. Whatever else the server named may be someone
 * else's newer draft, and while there is one, nothing here is called older:
 * the draft view then tells a conflict as it does without this.
 */
export class DraftOrder {
  readonly #pages = new Map<PageId, PageDrafts>();
  readonly #heard: HeadNamed;

  /** `heard` is told of each draft head the server names, but one this session just saved. */
  constructor(heard: HeadNamed = () => {}) {
    this.#heard = heard;
  }

  /**
   * Whether `head` is a draft that `base`, saved by this session, goes on
   * from through its own saves alone, with no head heard of that may be newer.
   */
  isOlder(pageId: PageId, head: RevisionId, base: RevisionId): boolean {
    return head !== base && this.#newestChain(pageId, base)?.has(head) === true;
  }

  /** Whether no head was named that may be newer than `revisionId`, a draft this session saved. */
  isNewest(pageId: PageId, revisionId: RevisionId): boolean {
    return this.#newestChain(pageId, revisionId) !== null;
  }

  // `base` and each draft it goes on from through this session's own saves,
  // or null if a head was named that isn't one of them, and so may be newer.
  #newestChain(pageId: PageId, base: RevisionId): ReadonlySet<RevisionId> | null {
    const page = this.#pages.get(pageId);
    if (!page) return null;
    const chain = new Set([base]);
    for (let at = page.savedOn.get(base); at && !chain.has(at); at = page.savedOn.get(at)) {
      chain.add(at);
    }
    return [...page.named].every((named) => chain.has(named)) ? chain : null;
  }

  /** The server named `head` as the page's draft head; with `listed`, one of many in an answer. */
  named(
    pageId: PageId,
    head: RevisionId | null | undefined,
    { listed = false }: { listed?: boolean } = {},
  ): void {
    if (!head) return;
    // Before this session sends a draft, whatever is named is older than the draft it sends.
    this.#pages.get(pageId)?.named.add(head);
    this.#heard(pageId, head, { listed });
  }

  /**
   * A draft is about to be sent. The result takes the server's answer:
   * `taken` where that answer is to this very request, not a save sent
   * before, which other drafts named since may have gone on top of.
   */
  sending(
    pageId: PageId,
    { revisionId, basedOn }: { revisionId: RevisionId; basedOn: RevisionId | null },
  ): (taken: boolean) => void {
    const page = this.#pages.get(pageId) ?? { savedOn: new Map(), named: new Set() };
    this.#pages.set(pageId, page);
    const before = [...page.named];
    return (taken) => {
      if (taken && basedOn) {
        page.savedOn.set(revisionId, basedOn);
        for (const older of before) page.named.delete(older);
      } else this.#heard(pageId, revisionId, { listed: false });
      page.named.add(revisionId);
    };
  }

  /**
   * `api`, noting here each draft it saves and each draft head its answers
   * name. `others`: it saves as someone else, as the app's agent does, so
   * this session never has the draft as its own last save (#1868).
   */
  following(api: ApiClient, { others = false }: { others?: boolean } = {}): ApiClient {
    const call = async (...args: Parameters<ApiClient['call']>) => {
      const [route, input, options] = args as [unknown, unknown, CallOptions | undefined];
      const pageId = (input as { params?: { pageId?: PageId } } | undefined)?.params?.pageId;
      let answered: ((taken: boolean) => void) | null = null;
      if (pageId && route === pageRoutes.saveDraft) {
        const { record } = (input as CallInput<typeof pageRoutes.saveDraft>).body.revision;
        answered = this.sending(pageId, {
          revisionId: record.revisionId as RevisionId,
          basedOn: record.basedOn as RevisionId | null,
        });
      }
      let answer: unknown;
      try {
        answer = await api.call(...args);
      } catch (error) {
        // A save refused as another came first says which.
        if (pageId && error instanceof ApiError) {
          this.named(pageId, error.detail.draftHead as RevisionId | null | undefined);
        }
        throw error;
      }
      if (answered) {
        const { replayed, revisionId } = answer as AnswerOf<typeof pageRoutes.saveDraft>;
        if (others && pageId) this.#heard(pageId, revisionId, { listed: false });
        // Under a key of its own, an earlier request's answer comes back as it was.
        answered(!replayed && options?.idempotencyKey === undefined);
      } else if (route === pageRoutes.getPage) {
        const { heads } = answer as AnswerOf<typeof pageRoutes.getPage>;
        if (pageId) this.named(pageId, heads.draftHead);
      } else if (route === liveRoutes.getLive) {
        const { draftHead } = answer as AnswerOf<typeof liveRoutes.getLive>;
        if (pageId) this.named(pageId, draftHead);
      } else if (route === structureRoutes.tree) {
        const { pages } = answer as AnswerOf<typeof structureRoutes.tree>;
        for (const page of pages) this.named(page.id, page.draftHead, { listed: true });
      } else if (route === importRoutes.batch) {
        const { pages } = answer as AnswerOf<typeof importRoutes.batch>;
        for (const page of pages) this.named(page.pageId, page.draftHead, { listed: true });
      }
      return answer;
    };
    return { ...api, call: call as ApiClient['call'] };
  }
}

type AnswerOf<R extends { response: { _zod: { output: unknown } } }> =
  R['response']['_zod']['output'];
