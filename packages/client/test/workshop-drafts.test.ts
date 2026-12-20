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
import { OtherFiles, uploadVersion } from '../src/workshop/model.ts';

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
  it('uploads the files, and refuses an answer with other files', async () => {
    const same = recording({ version: { hash: 'h1' } });
    expect((await uploadVersion(same.api, { files, hash: 'h1' }, 'private')).hash).toBe('h1');
    expect(same.asked[0]?.route).toBe(pluginRoutes.uploadPlugin);
    const sent = same.asked[0]?.options as { body: { visibility?: string } } | undefined;
    expect(sent?.body.visibility).toBe('private');
    const other = recording({ version: { hash: 'h2' } });
    await expect(uploadVersion(other.api, { files, hash: 'h1' })).rejects.toBeInstanceOf(
      OtherFiles,
    );
  });
});
