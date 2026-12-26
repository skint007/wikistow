import { ChangesHeld, PublishSending } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { describe, expect, it } from 'vite-plus/test';
import { doneOn, runningOn, startOn } from '../src/page-running.ts';
import {
  detachMessage,
  LinkedPage,
  NeedsConnection,
  publishDraft,
  letGoMessage,
  publishFailedText,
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
    expect(publishMessage(words, new LinkedPage())).toBe(words.pageLinks.linkedNow);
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

  it('says what a change the phone couldn’t take up holds back, by the client’s name for it (#1549)', () => {
    expect(publishMessage(words, new ChangesHeld())).toBe(words.offlineChanges.heldFirst);
    expect(unpublishMessage(words, new ChangesHeld())).toBe(words.offlineChanges.heldFirst);
  });

  it('says a Publish on its way can’t be cancelled, by the client’s name for it (#1310)', () => {
    expect(letGoMessage(words, new PublishSending())).toBe(words.pagePublish.publishSending);
    expect(letGoMessage(words, new Error('other'))).toBe(words.pagePublish.generic);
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

  it('says a refused Detach as the web’s detach dialog does', () => {
    expect(detachMessage(words, refused('stale-head'))).toBe(
      'This page was detached or changed meanwhile, so nothing changed. Look again.',
    );
    expect(detachMessage(words, refused('forbidden'))).toBe(words.pageDetach.forbidden);
    expect(detachMessage(words, refused('not-found'))).toBe(words.pageDetach.gone);
    expect(detachMessage(words, refused('storage-full'))).toBe(words.pagePublish.storageFull);
    expect(detachMessage(words, refused('unreadable-response'))).toBe(words.pageDetach.unclear);
    expect(detachMessage(words, refused('network'))).toBe(words.sharing.refusedNetwork);
    expect(detachMessage(words, new NeedsConnection())).toBe(words.pagePublish.needsConnection);
    expect(detachMessage(words, new Error('other'))).toBe(words.pagePublish.generic);
  });
});

describe('one action on a page at a time', () => {
  it('starts nothing on a page while another action runs on it, across screens', () => {
    const ctx = {} as never;
    expect(startOn(ctx, 'p1', 'publish')).toBe(true);
    // Unpublish, from this screen or the page opened again, waits.
    expect(startOn(ctx, 'p1', 'unpublish')).toBe(false);
    expect(runningOn(ctx, 'p1')).toBe('publish');
    // Another page goes on as it is.
    expect(startOn(ctx, 'p2', 'discard')).toBe(true);
    doneOn(ctx, 'p1');
    expect(runningOn(ctx, 'p1')).toBeNull();
    expect(startOn(ctx, 'p1', 'unpublish')).toBe(true);
  });
});

describe('a Publish that stopped', () => {
  it('says why, in the web’s words', () => {
    expect(publishFailedText(words, { kind: 'gone' })).toBe(words.pagePublish.publishGone);
    expect(publishFailedText(words, { kind: 'conflict' })).toBe(
      `${words.pagePublish.publishNotSent} ${words.pagePublish.staleHead}`,
    );
    expect(publishFailedText(words, { kind: 'refused', message: 'Too large.' })).toBe(
      'Wasn’t published. Too large.',
    );
  });

  it('says it offline too, where Unpublish now needs the connection', () => {
    expect(unpublishMessage(words, new NeedsConnection())).toBe(words.pagePublish.needsConnection);
  });
});
