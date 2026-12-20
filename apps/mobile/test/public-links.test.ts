import { CryptoError, publicLinkOperations, type ClientContext } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import type { PageId, RevisionId, SpaceId } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import {
  fromOthers,
  linkAddress,
  NotUpdated,
  publicLinkMessage,
  PublishedUnnoted,
  publishLinked,
  Unnoted,
  uploadPublic,
  type LinkLibrary,
  type Published,
  type Step,
} from '../src/public-links.ts';
import { wordsFor } from '../src/words.ts';

const words = wordsFor('en');
const ctx = {} as ClientContext;
const page = { spaceId: 's1' as SpaceId, pageId: 'p1' as PageId };
const PLAIN = 'Just text.';
// A reference to another page's value, which a public copy shows too.
const VALUES = 'Due `=[[Plan]].due`.';

const version = (markdown: string, revisionId = 'r2'): Published =>
  ({ revisionId: revisionId as RevisionId, payload: { markdown } }) as unknown as Published;

/** A library that records what it was asked, the server's answers as given. */
function library(given: { published?: Published; upload?: () => Promise<void> } = {}) {
  const ran: string[] = [];
  const links: LinkLibrary = {
    list: async () => [],
    turnOn: async () => {
      ran.push('turnOn');
      return 'link-1' as Awaited<ReturnType<LinkLibrary['turnOn']>>;
    },
    turnOff: async () => {
      ran.push('turnOff');
    },
    shareCopy: async (_ctx, _page, options) => {
      ran.push(`shareCopy ${options?.published?.revisionId ?? 'opened'}`);
      if (options?.drawDiagram) ran.push(`drawn ${JSON.stringify(await options.drawDiagram('A'))}`);
      await given.upload?.();
      return { copyId: 'c1' } as Awaited<ReturnType<LinkLibrary['shareCopy']>>;
    },
    openPublished: async () => {
      ran.push('openPublished');
      return given.published ?? version(PLAIN);
    },
    fromOtherPages: publicLinkOperations.fromOtherPages,
    origin: async () => null,
    CryptoError,
  };
  return { links, ran };
}

describe('Share public link', () => {
  it('opens the version first, then turns the link on and uploads it', async () => {
    const { links, ran } = library();
    const steps: (Step | null)[] = [];
    await uploadPublic(links, ctx, page, {
      turnOn: true,
      noted: () => false,
      step: (step) => steps.push(step),
    });
    expect(ran).toEqual(['openPublished', 'turnOn', 'shareCopy r2']);
    expect(steps).toEqual(['turningOn', 'uploading', null]);
  });

  // As the web's copy has them (#1344).
  it('hands the copy the phone’s way of drawing its diagrams', async () => {
    const { links, ran } = library();
    await uploadPublic(links, ctx, page, {
      turnOn: false,
      noted: () => false,
      step: () => {},
      drawDiagram: async (source) =>
        source === 'A' ? { png: new Uint8Array([1]), width: 4 } : null,
    });
    expect(ran).toEqual(['openPublished', 'shareCopy r2', 'drawn {"png":{"0":1},"width":4}']);
    const published = library();
    await publishLinked(published.links, ctx, page, words, {
      published: version(PLAIN),
      publish: async () => version(PLAIN),
      noted: PLAIN,
      step: () => {},
      drawDiagram: async () => null,
    });
    expect(published.ran).toEqual(['shareCopy r2', 'drawn null']);
  });

  it('only uploads when the link is on already', async () => {
    const { links, ran } = library();
    await uploadPublic(links, ctx, page, { turnOn: false, noted: () => false, step: () => {} });
    expect(ran).toEqual(['openPublished', 'shareCopy r2']);
  });

  it('turns nothing on for a version showing other pages the note didn’t say', async () => {
    const { links, ran } = library({ published: version(VALUES, 'r3') });
    const going = uploadPublic(links, ctx, page, {
      turnOn: true,
      noted: (revisionId) => revisionId === 'r2',
      step: () => {},
    });
    await expect(going).rejects.toBeInstanceOf(Unnoted);
    await going.catch((error: Unnoted) =>
      expect(error.seen).toEqual({ revisionId: 'r3', markdown: VALUES }),
    );
    expect(ran).toEqual(['openPublished']);
    expect(
      publicLinkMessage(
        words,
        links,
        new Unnoted({ revisionId: 'r3' as RevisionId, markdown: VALUES }),
      ),
    ).toBe(words.pageLinks.unnoted);
  });

  it('uploads a version showing other pages once its note was on screen', async () => {
    const { links, ran } = library({ published: version(VALUES, 'r3') });
    await uploadPublic(links, ctx, page, {
      turnOn: true,
      noted: (revisionId) => revisionId === 'r3',
      step: () => {},
    });
    expect(ran).toEqual(['openPublished', 'turnOn', 'shareCopy r3']);
  });

  it('says what a copy shows of other pages, or nothing', () => {
    const { links } = library();
    expect(fromOthers(links, null)).toBeNull();
    expect(fromOthers(links, PLAIN)).toBeNull();
    expect(fromOthers(links, VALUES)).toBe('values');
  });

  it('names the public page by the server’s origin', () => {
    expect(linkAddress('https://wiki.example/', 'ab-1')).toBe('https://wiki.example/p/ab-1');
  });
});

describe('Publish on a page with a public link', () => {
  const steps = (links: LinkLibrary, given: Partial<Parameters<typeof publishLinked>[4]>) =>
    publishLinked(links, ctx, page, words, {
      published: null,
      publish: async () => version(PLAIN, 'r5'),
      noted: PLAIN,
      step: () => {},
      ...given,
    });

  it('publishes, then uploads the version just published', async () => {
    const { links, ran } = library();
    await steps(links, {});
    expect(ran).toEqual(['shareCopy r5']);
  });

  it('tries only the upload again with the version it published', async () => {
    const { links, ran } = library();
    let published = 0;
    await steps(links, {
      published: version(PLAIN, 'r5'),
      publish: async () => {
        published += 1;
        return version(PLAIN, 'r6');
      },
    });
    expect(published).toBe(0);
    expect(ran).toEqual(['shareCopy r5']);
  });

  it('holds the copy when the version published shows other pages the note didn’t say', async () => {
    const { links, ran } = library();
    await expect(
      steps(links, { publish: async () => version(VALUES, 'r5'), noted: PLAIN }),
    ).rejects.toBeInstanceOf(PublishedUnnoted);
    expect(ran).toEqual([]);
    expect(publicLinkMessage(words, links, new PublishedUnnoted())).toBe(
      words.pageLinks.publishedUnnoted,
    );
  });

  it('says the page changed meanwhile, and offers no retry, when it was published again', async () => {
    const { links } = library({
      upload: async () => {
        throw new ApiError(409, 'stale-head', 'Published again');
      },
    });
    const error = await steps(links, {}).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(NotUpdated);
    expect((error as NotUpdated).stale).toBe(true);
    expect(publicLinkMessage(words, links, error)).toBe(
      words.pageLinks.notUpdated.replace('{{why}}', words.pageLinks.changedMeanwhile),
    );
  });

  it('keeps the retry when the upload failed for another reason', async () => {
    const { links } = library({
      upload: async () => {
        throw new ApiError(507, 'storage-full', 'Full');
      },
    });
    const error = await steps(links, {}).catch((caught: unknown) => caught);
    expect((error as NotUpdated).stale).toBe(false);
    expect(publicLinkMessage(words, links, error)).toBe(
      words.pageLinks.notUpdated.replace('{{why}}', words.pageLinks.refusedStorageFull),
    );
  });
});

describe('publicLinkMessage', () => {
  const { links } = library();
  it('says the server’s refusals and a newer app’s version as the web does', () => {
    expect(publicLinkMessage(words, links, new ApiError(403, 'forbidden', 'No'))).toBe(
      words.pageLinks.refusedForbidden,
    );
    expect(publicLinkMessage(words, links, new CryptoError('unsupported-format', 'Newer'))).toBe(
      words.pageLinks.newer,
    );
    expect(publicLinkMessage(words, links, new Error('?'))).toBe(words.pagePublish.generic);
  });
});
