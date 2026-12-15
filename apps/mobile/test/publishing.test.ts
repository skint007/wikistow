import { ApiError } from '@wikistow/client/api';
import { describe, expect, it } from 'vite-plus/test';
import {
  LinkedPage,
  publishDraft,
  publishMessage,
  unpublishMessage,
  type PublishSteps,
} from '../src/publishing.ts';
import { wordsFor } from '../src/words.ts';

const words = wordsFor('en');

/** Steps that record what ran, as the page's Publish takes them. */
function steps(given: { live?: boolean; waiting?: boolean; linked?: boolean } = {}) {
  const ran: string[] = [];
  const all: PublishSteps = {
    live: () => given.live ?? true,
    waiting: async () => {
      ran.push('waiting');
      return given.waiting ?? false;
    },
    linked: async () => {
      ran.push('linked');
      return given.linked ?? false;
    },
    publish: async () => {
      ran.push('publish');
    },
    queue: async () => {
      ran.push('queue');
    },
  };
  return { all, ran };
}

describe('Publish', () => {
  it('publishes at once online, once it knows the page has no public link', async () => {
    const { all, ran } = steps();
    expect(await publishDraft(all)).toBe('published');
    expect(ran).toEqual(['waiting', 'linked', 'publish']);
  });

  it('waits on this phone offline, never asking the server', async () => {
    const { all, ran } = steps({ live: false, linked: true });
    expect(await publishDraft(all)).toBe('queued');
    // A public link is checked once it is sent (#331).
    expect(ran).toEqual(['queue']);
  });

  it('waits behind a change of the page waiting here, sent after it (#331)', async () => {
    const { all, ran } = steps({ waiting: true });
    expect(await publishDraft(all)).toBe('queued');
    expect(ran).toEqual(['waiting', 'queue']);
  });

  it('leaves a page with a public link to the browser, publishing nothing', async () => {
    const { all, ran } = steps({ linked: true });
    await expect(publishDraft(all)).rejects.toBeInstanceOf(LinkedPage);
    expect(ran).toEqual(['waiting', 'linked']);
    expect(publishMessage(words, new LinkedPage())).toBe(words.pagePublish.linkedInBrowser);
  });

  it('fails with what the server said, nothing queued', async () => {
    const { all, ran } = steps();
    all.publish = async () => {
      throw new ApiError(409, 'stale-head', 'moved on');
    };
    await expect(publishDraft(all)).rejects.toThrow('moved on');
    expect(ran).not.toContain('queue');
  });
});

describe('what a failure says', () => {
  const refused = (code: string) => new ApiError(409, code as never, code);

  it('says a refused Publish in the web’s words', () => {
    expect(publishMessage(words, refused('stale-head'))).toBe(words.pagePublish.staleHead);
    expect(publishMessage(words, refused('storage-full'))).toBe(words.pagePublish.storageFull);
    expect(publishMessage(words, new Error('other'))).toBe(words.pagePublish.generic);
  });

  it('says a refused Unpublish as the web’s unpublish dialog does', () => {
    expect(unpublishMessage(words, refused('stale-head'))).toBe(
      'Someone published or unpublished this page since you opened it, so nothing changed. Look again.',
    );
    expect(unpublishMessage(words, refused('permission-version'))).toBe(
      words.pagePublish.unpublishPermission,
    );
    expect(unpublishMessage(words, refused('not-found'))).toBe(words.pagePublish.unpublishGone);
  });
});
