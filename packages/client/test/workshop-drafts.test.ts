import { pluginDraftRoutes, pluginProposalRoutes, pluginRoutes } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import { ApiError, type ApiClient } from '../src/api/client.ts';
import {
  agoOf,
  copyStart,
  draftToReplace,
  notOnServer,
  oldServerStart,
  proposeOffer,
  startDraft,
} from '../src/workshop/drafts.ts';
import { OtherFiles, OtherVisibility, uploadVersion } from '../src/workshop/model.ts';

// The drafts' own rules, as the web's and the phone's workshops list,
// start, propose and publish them (#1272).

const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

describe('agoOf', () => {
  it('says just now, minutes, hours and days, then the day', () => {
    expect(agoOf(ago(0.5), NOW)).toEqual({ kind: 'justNow' });
    expect(agoOf(ago(5), NOW)).toEqual({ kind: 'minutes', count: 5 });
    expect(agoOf(ago(130), NOW)).toEqual({ kind: 'hours', count: 2 });
    expect(agoOf(ago(3 * 24 * 60), NOW)).toEqual({ kind: 'days', count: 3 });
    expect(agoOf(ago(8 * 24 * 60), NOW)).toEqual({ kind: 'on', iso: ago(8 * 24 * 60) });
  });
});

describe('draftToReplace', () => {
  const draft = (id: string) => ({ id }) as unknown as pluginDraftRoutes.DraftSummary;
  it('names the one changed longest ago only at the limit', () => {
    const below = Array.from({ length: pluginDraftRoutes.MAX_DRAFTS - 1 }, (_, i) =>
      draft(`d${i}`),
    );
    expect(draftToReplace(below)).toBeUndefined();
    const full = [...below, draft('oldest')];
    expect(draftToReplace(full)?.id).toBe('oldest');
  });
});

/** An API that records what it was asked and answers `answer`. */
function recording(answer: unknown) {
  const asked: { route: unknown; options: unknown }[] = [];
  const api = {
    call: async (route: unknown, options: unknown) => {
      asked.push({ route, options });
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as unknown as ApiClient;
  return { api, asked };
}

describe('startDraft', () => {
  it('opens a proposal as a draft, or makes one, deleting the one it replaces with it', async () => {
    const made = { draft: { id: 'new' } };
    const proposal = recording(made);
    await startDraft(proposal.api, { proposal: 'p1' }, 'old');
    expect(proposal.asked[0]).toEqual({
      route: pluginProposalRoutes.openProposal,
      options: { params: { proposalId: 'p1' }, body: { replaces: 'old' } },
    });
    const fresh = recording(made);
    expect((await startDraft(fresh.api, {})).id).toBe('new');
    expect(fresh.asked[0]).toEqual({ route: pluginDraftRoutes.createDraft, options: { body: {} } });
  });

  it('tells a server from before fonts and images by its refusal of them', () => {
    const refused = new ApiError(400, 'invalid-request', 'Invalid');
    expect(
      oldServerStart(refused, { files: [], binary: [{ path: 'public/a.png', data: 'AA' }] }),
    ).toBe(true);
    expect(oldServerStart(refused, { files: [] })).toBe(false);
  });
});

describe('proposeOffer', () => {
  const copy = { from: 'calc', id: 'calc-pat' };
  const to = { id: 'o', name: 'Olu' } as never;
  it('offers a copy to its plugin’s owner, from the person’s own open draft only', () => {
    expect(proposeOffer({ copy, sharedBy: null, phase: 'ready' }, { to, sent: null })).toEqual({
      from: 'calc',
      to: 'Olu',
      sent: null,
    });
    expect(
      proposeOffer({ copy: null, sharedBy: null, phase: 'ready' }, { to, sent: null }),
    ).toBeNull();
    expect(proposeOffer({ copy, sharedBy: 'Sam', phase: 'ready' }, { to, sent: null })).toBeNull();
    expect(
      proposeOffer({ copy, sharedBy: null, phase: 'starting' }, { to, sent: null }),
    ).toBeNull();
    expect(
      proposeOffer({ copy, sharedBy: null, phase: 'ready' }, { to: null, sent: null }),
    ).toBeNull();
    expect(proposeOffer({ copy, sharedBy: null, phase: 'ready' }, null)).toBeNull();
  });
});

describe('copyStart', () => {
  it('starts a copy from a version that carries its source, where the server has AI', () => {
    const newest = { hash: 'h', files: ['source/wikistow-plugin.json', 'ui.js'] };
    expect(copyStart('calc', newest, true)).toEqual({ from: { pluginId: 'calc', hash: 'h' } });
    expect(copyStart('calc', newest, false)).toBeNull();
    expect(copyStart('calc', { hash: 'h', files: ['ui.js'] }, true)).toBeNull();
  });
});

describe('notOnServer', () => {
  it('is a 404, as from a server without shared drafts or proposals', () => {
    expect(notOnServer(new ApiError(404, 'not-found', 'Not found'))).toBe(true);
    expect(notOnServer(new ApiError(403, 'forbidden', 'No'))).toBe(false);
  });
});

describe('uploadVersion', () => {
  const files = [{ path: 'wikistow-plugin.json', data: new TextEncoder().encode('{}') }];
  const built = { pluginId: 'calc', files, hash: 'h1' };
  /** A server whose Only me list is `onlyMe`, or fails with it, and the bodies uploaded to it. */
  const library = (onlyMe: string[] | Error, hash = 'h1') => {
    const uploads: { visibility?: string }[] = [];
    const api = {
      call: async (route: unknown, options?: { body: { visibility?: string } }) => {
        if (route === pluginRoutes.privatePlugins) {
          if (onlyMe instanceof Error) throw onlyMe;
          return { ids: onlyMe };
        }
        if (route !== pluginRoutes.uploadPlugin || !options) throw new Error('Unexpected call');
        uploads.push(options.body);
        return { pluginId: 'calc', version: { hash } };
      },
    } as unknown as ApiClient;
    return { api, uploads };
  };
  const shared = { visibility: 'shared', chosen: false } as const;
  const onlyMe = { visibility: 'private', chosen: false } as const;

  it('uploads the files, and refuses an answer with other files', async () => {
    const same = library([]);
    expect((await uploadVersion(same.api, built, shared)).hash).toBe('h1');
    expect(same.uploads).toHaveLength(1);
    const other = library([], 'h2');
    await expect(uploadVersion(other.api, built, shared)).rejects.toBeInstanceOf(OtherFiles);
  });

  it('always sends who the person chose sees it, whatever the server has (#1444)', async () => {
    for (const has of [[], ['calc']]) {
      for (const visibility of ['shared', 'private'] as const) {
        const { api, uploads } = library(has);
        await uploadVersion(api, built, { visibility, chosen: true });
        expect(uploads[0]?.visibility).toBe(visibility);
      }
    }
  });

  it('uploads nothing when what was shown isn’t so, and nobody chose it (#1444)', async () => {
    const madeOnlyMe = library(['calc']);
    await expect(uploadVersion(madeOnlyMe.api, built, shared)).rejects.toMatchObject({
      name: 'OtherVisibility',
      visibility: 'private',
    });
    const madeShared = library(['other']);
    await expect(uploadVersion(madeShared.api, built, onlyMe)).rejects.toBeInstanceOf(
      OtherVisibility,
    );
    expect([...madeOnlyMe.uploads, ...madeShared.uploads]).toEqual([]);
  });

  it('leaves Shared to the server when it was only shown, so it lists nothing to everyone', async () => {
    const asShared = library([]);
    await uploadVersion(asShared.api, built, shared);
    expect(asShared.uploads[0]).not.toHaveProperty('visibility');
    const asOnlyMe = library(['calc']);
    await uploadVersion(asOnlyMe.api, built, onlyMe);
    expect(asOnlyMe.uploads[0]?.visibility).toBe('private');
  });

  it('uploads to a server from before Only me without the field it refuses', async () => {
    const old = new ApiError(404, 'not-found', 'Not found');
    for (const chosen of [false, true]) {
      const { api, uploads } = library(old);
      await uploadVersion(api, built, { visibility: 'shared', chosen });
      expect(uploads[0]).not.toHaveProperty('visibility');
    }
  });

  it('uploads nothing while the server can’t say who sees it', async () => {
    const { api, uploads } = library(new ApiError(503, 'unavailable' as never, 'Down'));
    await expect(uploadVersion(api, built, { ...onlyMe, chosen: true })).rejects.toThrow('Down');
    expect(uploads).toEqual([]);
  });
});
