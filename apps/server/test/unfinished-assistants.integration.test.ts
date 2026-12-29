// Assistants an app left half made as it locked or closed (#1419): the next
// unlock takes them back whole, and never one that was added, or is being
// added now in another tab or on another device.
import {
  addingAppAgents,
  agentOperations,
  ApiError,
  appAgentOperations,
  closeSession,
  listAppAgents,
  openSession,
  replaceKeysOperations,
  saveContacts,
  sharingOperations as sharing,
  type ClientContext,
} from '@wikistow/client';
import { agentRoutes, contactsRoutes, type RouteDef } from '@wikistow/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import { personWithVault, rejection } from './support/content.ts';
import { createTestApp, type TestApp } from './support/harness.ts';
import { library, lyingServer } from './support/sharing.ts';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.drop());

type Alice = Awaited<ReturnType<typeof personWithVault>>;
const { AddingHere } = appAgentOperations;
const later = (ms: number) => () => new Date(Date.now() + ms);
const HOUR = 60 * 60_000;

/** A device: what it notes, and its tabs, each telling the others what it is adding. */
function device() {
  let text: string | null = null;
  const held = new Set<string>();
  return {
    noted: () => text,
    tab: () =>
      new AddingHere({
        note: { read: () => text, write: (next) => void (text = next) },
        locks: {
          hold: async (id) => {
            held.add(id);
            return () => void held.delete(id);
          },
          held: async (id) => held.has(id),
        },
      }),
  };
}

const next = (alice: Alice) => openSession(alice.api, alice.vault);
const remove = (ctx: ClientContext, here: InstanceType<typeof AddingHere>, now?: () => Date) =>
  appAgentOperations.removeUnfinishedAgents(ctx, now, here);
const adding = (ctx: ClientContext) => addingAppAgents(ctx.contacts.book.payloads.private);
const listed = async (alice: Alice) => agentOperations.listAgents(await next(alice));

/** Begin adding “Helper” in `ctx`, up to where its keys are to be kept. */
async function begin(
  ctx: ClientContext,
  here: InstanceType<typeof AddingHere>,
  picks: Parameters<typeof agentOperations.approveWithPicks>[1]['picks'] = [],
  renameRevoked: Parameters<typeof agentOperations.approveWithPicks>[1]['renameRevoked'] = null,
) {
  const enrollment = await appAgentOperations.beginLocalEnrollment(ctx, undefined, here);
  const approve = () =>
    agentOperations.approveWithPicks(ctx, {
      claim: enrollment.claim,
      comparedFingerprint: enrollment.claim.fingerprint,
      name: 'Helper',
      renameRevoked,
      picks,
    });
  return { enrollment, approve, agentId: enrollment.claim.agent.id };
}

const lost = new ApiError(0, 'network' as never, 'No answer');

describe('an assistant left unfinished', () => {
  it('is taken back at the next unlock, with what it shared, and its name is free', async () => {
    const alice = await personWithVault(t);
    const lib = await library(alice);
    const phone = device();
    const { approve, agentId } = await begin(alice.ctx, phone.tab(), [
      {
        spaceId: lib.spaceId,
        folderId: lib.shared,
        role: 'editor',
        canPublish: true,
        newShare: true,
      },
    ]);
    expect((await approve()).failed).toEqual([]);
    expect(adding(alice.ctx).map((each) => each.agentId)).toEqual([agentId]);
    const inShares = async (ctx: ClientContext) =>
      (await sharing.listShares(ctx, lib.spaceId)).flatMap((s) => s.agents.map((a) => a.agentId));
    expect(await inShares(alice.ctx)).toEqual([agentId]);
    closeSession(alice.ctx);

    // The app closed, too: only what the device keeps is left.
    const ctx = await next(alice);
    expect(await remove(ctx, phone.tab())).toEqual(['Helper']);
    expect(adding(ctx)).toEqual([]);
    expect(phone.noted()).toBe('[]');
    expect(ctx.contacts.book.payloads.shared.revokedAgents.map((r) => r.agentId)).toEqual([
      agentId,
    ]);
    expect((await agentOperations.listAgents(ctx))[0]?.revokedAt).not.toBeNull();
    expect(await inShares(ctx)).toEqual([]);
    // Said again in this session, as where the note is drawn again, and never in another.
    expect(await remove(ctx, phone.tab())).toEqual(['Helper']);
    expect(await remove(await next(alice), phone.tab())).toEqual([]);

    const again = await begin(ctx, phone.tab(), [], { agentId, name: 'Helper (revoked)' });
    await again.approve();
    await appAgentOperations.finishLocalEnrollment(ctx, again.enrollment);
    expect(listAppAgents(ctx.contacts.book.payloads).map((a) => a.agentId)).toEqual([
      again.agentId,
    ]);
    expect(adding(ctx)).toEqual([]);
    expect(await remove(await next(alice), phone.tab())).toEqual([]);
  });

  it('stays while another tab, or another device, is adding it', async () => {
    const alice = await personWithVault(t);
    const laptop = device();
    const { enrollment, approve, agentId } = await begin(alice.ctx, laptop.tab());
    await approve();
    // However long it takes, as sharing a large folder may, the tab still holds it.
    for (const now of [later(0), later(2 * HOUR)])
      expect(await remove(await next(alice), laptop.tab(), now)).toEqual([]);
    expect(await remove(await next(alice), device().tab())).toEqual([]);
    await appAgentOperations.finishLocalEnrollment(alice.ctx, enrollment);
    // Long after, too: it was added.
    expect(await remove(await next(alice), laptop.tab(), later(2 * HOUR))).toEqual([]);
    expect(listAppAgents((await next(alice)).contacts.book.payloads)).toMatchObject([{ agentId }]);
  });

  it('is taken back by another device once it was left there long enough', async () => {
    const alice = await personWithVault(t);
    const { approve } = await begin(alice.ctx, device().tab());
    await approve();
    closeSession(alice.ctx);
    const other = device().tab();
    expect(await remove(await next(alice), other, later(HOUR / 2))).toEqual([]);
    expect(await remove(await next(alice), other, later(2 * HOUR))).toEqual(['Helper']);
  });

  it('stays if it was added after all, as an unlock began from the record before', async () => {
    const alice = await personWithVault(t);
    const { enrollment, approve, agentId } = await begin(alice.ctx, device().tab());
    await approve();
    const before = await next(alice);
    await appAgentOperations.finishLocalEnrollment(alice.ctx, enrollment);
    expect(adding(before)).toHaveLength(1);
    expect(await remove(before, device().tab(), later(2 * HOUR))).toEqual([]);
    const now = await next(alice);
    expect(listAppAgents(now.contacts.book.payloads)).toMatchObject([{ agentId }]);
    expect((await agentOperations.listAgents(now))[0]?.revokedAt).toBeNull();
  });

  it('can’t be finished once it was taken back', async () => {
    const alice = await personWithVault(t);
    const { enrollment, approve } = await begin(alice.ctx, device().tab());
    await approve();
    expect(await remove(await next(alice), device().tab(), later(2 * HOUR))).toEqual(['Helper']);
    await expect(
      appAgentOperations.finishLocalEnrollment(alice.ctx, enrollment),
    ).rejects.toBeDefined();
    const now = await next(alice);
    expect(listAppAgents(now.contacts.book.payloads)).toEqual([]);
    expect(adding(now)).toEqual([]);
  });

  it('is named once by runs that overlap in a session', async () => {
    const alice = await personWithVault(t);
    const phone = device();
    const { approve } = await begin(alice.ctx, phone.tab());
    await approve();
    closeSession(alice.ctx);
    const ctx = await next(alice);
    const tab = phone.tab();
    expect(await Promise.all([remove(ctx, tab), remove(ctx, tab)])).toEqual([
      ['Helper'],
      ['Helper'],
    ]);
  });

  // What the person hears in the session it fails in: gone from the server, it is taken back.
  const steps: [string, RouteDef, number, string[]][] = [
    ['its record', contactsRoutes.putContacts, 1, []],
    ['turning it down', agentRoutes.rejectEnrollment, 1, []],
    ['revoking it', agentRoutes.revokeAgent, 1, []],
    ['the last write', contactsRoutes.putContacts, 2, ['Helper']],
  ];
  it.each(steps)(
    'is tried again at a later unlock when %s fails',
    async (_what, route, at, heard) => {
      const alice = await personWithVault(t);
      const phone = device();
      const { approve } = await begin(alice.ctx, phone.tab());
      await approve();
      closeSession(alice.ctx);
      let calls = 0;
      const offline = lyingServer(
        await next(alice),
        new Map([
          [
            route,
            async (input, send) => {
              if (++calls === at) throw lost;
              return send(input);
            },
          ],
        ]),
      );
      expect(await remove(offline.ctx, phone.tab())).toEqual(heard);
      expect(calls).toBe(at);
      const ctx = await next(alice);
      expect(adding(ctx)).toHaveLength(1);
      expect(await remove(ctx, phone.tab())).toEqual(['Helper']);
      expect(adding(await next(alice))).toEqual([]);
      expect((await listed(alice))[0]?.revokedAt).not.toBeNull();
    },
  );

  it('is noted again when the write that keeps its keys may have landed, and it can’t be revoked', async () => {
    const alice = await personWithVault(t);
    const phone = device();
    let writes = 0;
    const { ctx } = lyingServer(
      alice.ctx,
      new Map<
        RouteDef,
        Parameters<typeof lyingServer>[1] extends Map<RouteDef, infer A> ? A : never
      >([
        [
          contactsRoutes.putContacts,
          async (input, send) => {
            const answer = await send(input);
            // The second, with its keys: the server has it, and the answer is lost.
            if (++writes === 2) throw lost;
            return answer;
          },
        ],
        [
          agentRoutes.revokeAgent,
          async () => {
            throw lost;
          },
        ],
      ]),
    );
    const { enrollment, approve } = await begin(ctx, phone.tab());
    await approve();
    await expect(appAgentOperations.finishLocalEnrollment(ctx, enrollment)).rejects.toBeDefined();
    const now = await next(alice);
    expect(adding(now)).toHaveLength(1);
    expect(await remove(now, phone.tab())).toEqual(['Helper']);
    expect((await listed(alice))[0]?.revokedAt).not.toBeNull();
  });

  it('isn’t noted again by the app that began it, once another tab took it back', async () => {
    const alice = await personWithVault(t);
    const laptop = device();
    let writes = 0;
    const { ctx } = lyingServer(
      alice.ctx,
      new Map([
        [
          contactsRoutes.putContacts,
          async (input, send) => {
            const answer = await send(input);
            // The write that enrolls it lands, and its answer is lost.
            if (++writes === 1) throw lost;
            return answer;
          },
        ],
      ]),
    );
    const { approve, enrollment } = await begin(ctx, laptop.tab());
    await expect(approve()).rejects.toBeDefined();
    enrollment.end();
    expect(await remove(await next(alice), laptop.tab())).toEqual(['Helper']);
    // What this session still had queued goes with its next write.
    await saveContacts(ctx);
    expect(adding(await next(alice))).toEqual([]);
  });

  it('isn’t noted again by an app that couldn’t finish it, once another tab took it back', async () => {
    const alice = await personWithVault(t);
    const laptop = device();
    let writes = 0;
    const { ctx } = lyingServer(
      alice.ctx,
      new Map([
        [
          contactsRoutes.putContacts,
          async (input, send) => {
            // Offline from when its keys are kept, for the write that undoes it too.
            if (++writes === 2 || writes === 3) throw lost;
            return send(input);
          },
        ],
      ]),
    );
    const { approve, enrollment } = await begin(ctx, laptop.tab());
    await approve();
    await expect(appAgentOperations.finishLocalEnrollment(ctx, enrollment)).rejects.toBeDefined();
    expect(writes).toBe(3);
    expect(await remove(await next(alice), laptop.tab())).toEqual(['Helper']);
    // Back online, what it had queued goes.
    await saveContacts(ctx);
    const now = await next(alice);
    expect(adding(now)).toEqual([]);
    expect(listAppAgents(now.contacts.book.payloads)).toEqual([]);
  });

  it('is no agent to keep as the person replaces their keys', async () => {
    const alice = await personWithVault(t);
    const { approve } = await begin(alice.ctx, device().tab());
    await approve();
    expect(await replaceKeysOperations.keepableAgents(alice.ctx)).toEqual([]);
  });

  it('is never made by an approval that reaches the server after', async () => {
    const alice = await personWithVault(t);
    const phone = device();
    let arrive = (): Promise<unknown> => Promise.resolve();
    const { ctx } = lyingServer(
      alice.ctx,
      new Map([
        [
          agentRoutes.approveEnrollment,
          async (input, send) => {
            arrive = () => send(input);
            throw lost;
          },
        ],
      ]),
    );
    const { approve } = await begin(ctx, phone.tab());
    await expect(approve()).rejects.toBe(lost);
    closeSession(ctx);
    expect(await remove(await next(alice), phone.tab())).toEqual(['Helper']);
    expect(await rejection(arrive())).toBe('enrollment-state');
    expect(await listed(alice)).toEqual([]);
  });

  it('is taken back at once when its keys can’t be kept, or later if that fails too', async () => {
    for (const offline of [false, true]) {
      const alice = await personWithVault(t);
      const phone = device();
      const { ctx } = lyingServer(
        alice.ctx,
        new Map([
          [
            agentRoutes.revokeAgent,
            async (input, send) => {
              if (offline) throw lost;
              return send(input);
            },
          ],
        ]),
      );
      const { enrollment, approve } = await begin(ctx, phone.tab());
      await approve();
      // Past the enrollment's ten minutes: the token can't be collected any more.
      await expect(
        appAgentOperations.finishLocalEnrollment(ctx, enrollment, later(HOUR / 2)),
      ).rejects.toBeDefined();
      expect(adding(ctx)).toHaveLength(offline ? 1 : 0);
      expect(await remove(await next(alice), phone.tab())).toEqual(offline ? ['Helper'] : []);
      expect((await listed(alice))[0]?.revokedAt).not.toBeNull();
    }
  });
});
