// Assistants an app left half made as it locked or closed (#1419): the next
// unlock takes them back whole, and never one that was added, or is being
// added now in another tab or on another device.
import {
  addingAppAgents,
  agentEnrollment,
  agentOperations,
  ApiError,
  appAgentOperations,
  closeSession,
  generateIdentity,
  keyHash,
  listAppAgents,
  newId,
  openSession,
  replaceKeysOperations,
  saveContacts,
  sharingOperations as sharing,
  type ClientContext,
  type ContactsChange,
} from '@wikistow/client';
import {
  agentRoutes,
  contactsRoutes,
  IdentityId,
  SpaceId,
  systemRoutes,
  type RouteDef,
} from '@wikistow/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import { personWithVault, rejection } from './support/content.ts';
import { createTestApp, type TestApp } from './support/harness.ts';
import { library, lyingServer, type Answer } from './support/sharing.ts';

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

/** A person this one accepts as an owner of `spaceId`: a change that has nothing to do with agents. */
const acceptIn = (spaceId: SpaceId) => {
  const owner = generateIdentity({ kind: 'human', id: newId(IdentityId) }).public;
  return {
    kind: 'accept-owner',
    spaceId,
    owner: { id: owner.id, keyHash: keyHash(owner) },
  } satisfies ContactsChange;
};

/** A CLI's enrollment, claimed by `ctx`'s person and confirmed by the CLI. */
async function confirmedClaim(ctx: ClientContext): Promise<agentOperations.Claim> {
  const pending = await agentEnrollment.requestEnrollment(ctx.api);
  const claim = await agentOperations.claimEnrollment(ctx, pending.requested.lookupCode);
  const polled = await agentEnrollment.pollEnrollment(ctx.api, pending);
  if (polled.state !== 'claimed') throw new Error('expected a claim');
  await agentEnrollment.confirmEnrollment(ctx.api, pending, polled.claimer);
  return claim;
}

const approveAs = (
  ctx: ClientContext,
  claim: agentOperations.Claim,
  name: string,
  picks: Parameters<typeof agentOperations.approveWithPicks>[1]['picks'] = [],
  renameRevoked: Parameters<typeof agentOperations.approveWithPicks>[1]['renameRevoked'] = null,
) =>
  agentOperations.approveWithPicks(ctx, {
    claim,
    comparedFingerprint: claim.fingerprint,
    name,
    renameRevoked,
    picks,
  });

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

// A CLI's agent, which has no note of being added: turned down as the
// connection drops, before its approval arrives or as the answer to the
// write that enrolls it is lost (#1845).
describe('a CLI agent turned down offline', () => {
  /** A session offline from the route `at` on, whose request lands or not, until `back`. */
  function goingOffline(from: ClientContext, at: RouteDef, landed: boolean) {
    let state: 'up' | 'dropping' | 'down' = 'dropping';
    const routes: RouteDef[] = [
      contactsRoutes.getContacts,
      contactsRoutes.putContacts,
      agentRoutes.approveEnrollment,
      agentRoutes.rejectEnrollment,
      agentRoutes.myAgents,
    ];
    const answer = (route: RouteDef) => async (input: never, send: (input: never) => unknown) => {
      if (state === 'down') throw lost;
      if (state === 'dropping' && route === at) {
        state = 'down';
        if (landed) await send(input);
        throw lost;
      }
      return send(input);
    };
    const answers = new Map(routes.map((route) => [route, answer(route)]));
    const { ctx } = lyingServer(from, answers as unknown as Parameters<typeof lyingServer>[1]);
    return { ctx, back: () => void (state = 'up') };
  }

  /** The next session, on a server whose clock says `ms` from now. */
  const nextIn = async (alice: Alice, ms: number | null) => {
    const said = async (input: never, send: (input: never) => Promise<object>) => ({
      ...(await send(input)),
      now: ms === null ? undefined : later(ms)().toISOString(),
    });
    const answers = new Map([[systemRoutes.installation, said]]);
    return lyingServer(await next(alice), answers as never).ctx;
  };
  const live = ({ contacts }: ClientContext) => {
    const { agents, revokedAgents } = contacts.book.payloads.shared;
    const gone = new Set(revokedAgents.map((each) => each.agentId as string));
    return agents
      .filter((each) => !gone.has(each.enrollment.agent.id))
      .map((each) => each.label.name);
  };

  const ways = [
    { way: 'its approval never arrived', at: agentRoutes.approveEnrollment, landed: false },
    { way: 'its enrolling write got no answer', at: contactsRoutes.putContacts, landed: true },
  ];

  it.each(ways)('frees its name at a later unlock: $way (#1845)', async ({ at, landed }) => {
    const alice = await personWithVault(t);
    const { ctx } = goingOffline(alice.ctx, at, landed);
    const claim = await confirmedClaim(ctx);
    await expect(approveAs(ctx, claim, 'Helper')).rejects.toBe(lost);
    await agentOperations.rejectEnrollment(ctx, claim).catch(() => {});
    // Locked meanwhile. It might be approved still, or the server doesn't say its time: it stays.
    for (const ms of [0, null]) {
      const early = await nextIn(alice, ms);
      await agentOperations.agentWork(early);
      expect(live(early)).toEqual(['Helper']);
    }
    const unlocked = await nextIn(alice, 2 * HOUR);
    await agentOperations.agentWork(unlocked);
    expect(live(unlocked)).toEqual([]);
    // Its name can be freed, as any revoked agent's.
    const freed = { agentId: claim.agent.id, name: 'Helper (revoked)' };
    await approveAs(unlocked, await confirmedClaim(unlocked), 'Helper', [], freed);
    expect(live(await next(alice))).toEqual(['Helper']);
  });

  it.each(ways)(
    'frees its name as the next code is claimed: $way (#1845)',
    async ({ at, landed }) => {
      const alice = await personWithVault(t);
      const { ctx, back } = goingOffline(alice.ctx, at, landed);
      const claim = await confirmedClaim(ctx);
      await expect(approveAs(ctx, claim, 'Helper')).rejects.toBe(lost);
      await agentOperations.rejectEnrollment(ctx, claim).catch(() => {});
      back();
      // Before the form, which refuses a live agent's name.
      const again = await confirmedClaim(ctx);
      expect(live(ctx)).toEqual([]);
      const freed = { agentId: claim.agent.id, name: 'Helper (revoked)' };
      await approveAs(ctx, again, 'Helper', [], freed);
      expect(live(await next(alice))).toEqual(['Helper']);
    },
  );

  it('is never forgotten where the server made it after all (#1845)', async () => {
    const alice = await personWithVault(t);
    const { ctx, back } = goingOffline(alice.ctx, agentRoutes.approveEnrollment, true);
    const claim = await confirmedClaim(ctx);
    await expect(approveAs(ctx, claim, 'Helper')).rejects.toBe(lost);
    await agentOperations.rejectEnrollment(ctx, claim).catch(() => {});
    back();
    await confirmedClaim(ctx);
    expect(live(ctx)).toEqual(['Helper']);
    const unlocked = await nextIn(alice, 2 * HOUR);
    await agentOperations.agentWork(unlocked);
    expect(live(unlocked)).toEqual(['Helper']);
    expect((await listed(alice)).map((agent) => agent.revokedAt)).toEqual([null]);
  });

  // Another device unlocks between the write that enrolls the agent and its approval.
  it('is never forgotten where it is approved as another device looks, long asleep meanwhile (#1845)', async () => {
    const alice = await personWithVault(t);
    const held = Promise.withResolvers<void>();
    const written = Promise.withResolvers<void>();
    const { ctx } = lyingServer(
      alice.ctx,
      new Map([
        [
          agentRoutes.approveEnrollment,
          async (input, send) => {
            written.resolve();
            await held.promise;
            return send(input);
          },
        ],
      ]),
    );
    const approving = approveAs(ctx, await confirmedClaim(ctx), 'Helper');
    await written.promise;
    let asked = 0;
    const waking = lyingServer(
      await nextIn(alice, 2 * HOUR),
      new Map([
        [
          agentRoutes.myAgents,
          async (input, send) => {
            const answer = await send(input);
            asked += 1;
            // Asleep once it has the first list.
            if (asked === 1) {
              held.resolve();
              await approving;
            }
            return answer;
          },
        ],
      ]),
    ).ctx;
    await agentOperations.agentWork(waking);
    expect(live(waking)).toEqual(['Helper']);
  });

  it.each([-61 * 60_000, 400 * 24 * HOUR])(
    'goes by the server’s time, the approving device’s clock off by %s ms (#1845)',
    async (off) => {
      const alice = await personWithVault(t);
      const { ctx } = goingOffline(alice.ctx, agentRoutes.approveEnrollment, false);
      const claim = await confirmedClaim(ctx);
      const approval = { claim, comparedFingerprint: claim.fingerprint, name: 'Helper', picks: [] };
      // That device goes by its own clock throughout, its deadline too.
      const now = later(off);
      const deadline = new Date(now().getTime() + 600_000);
      const own = { ...approval, claim: { ...claim, deadline }, now };
      await expect(agentOperations.approveEnrollment(ctx, own)).rejects.toBe(lost);
      const early = await nextIn(alice, 0);
      await agentOperations.agentWork(early);
      expect(live(early)).toEqual(['Helper']);
      const unlocked = await nextIn(alice, 2 * HOUR);
      await agentOperations.agentWork(unlocked);
      expect(live(unlocked)).toEqual([]);
    },
  );

  it('is never forgotten while its approval may still arrive, as turning it down got no answer (#1845)', async () => {
    const alice = await personWithVault(t);
    const { ctx } = lyingServer(
      alice.ctx,
      new Map<RouteDef, () => Promise<never>>([
        [agentRoutes.approveEnrollment, () => Promise.reject(lost)],
        [agentRoutes.rejectEnrollment, () => Promise.reject(lost)],
      ]),
    );
    const claim = await confirmedClaim(ctx);
    await expect(approveAs(ctx, claim, 'Helper')).rejects.toBe(lost);
    await expect(agentOperations.rejectEnrollment(ctx, claim)).rejects.toBe(lost);
    await confirmedClaim(ctx);
    expect(live(ctx)).toEqual(['Helper']);
    expect(live(await next(alice))).toEqual(['Helper']);
  });

  // The first approval is still on its way as the second try fails.
  it.each(['is refused', 'gets no answer to its enrolling write'] as const)(
    'is never forgotten as a second try at approving it %s (#1845)',
    async (second) => {
      const alice = await personWithVault(t);
      let approvals = 0;
      let arrive: (() => Promise<unknown>) | null = null;
      const { ctx } = lyingServer(
        alice.ctx,
        new Map<RouteDef, Answer>([
          [
            agentRoutes.approveEnrollment,
            async (input, send) => {
              approvals += 1;
              if (approvals > 1) throw new ApiError(404, 'not-found', 'No such share');
              arrive = () => send(input);
              throw lost;
            },
          ],
          [
            contactsRoutes.putContacts,
            async (input, send) => {
              const answer = await send(input);
              if (approvals > 0 && second !== 'is refused') throw lost;
              return answer;
            },
          ],
          [agentRoutes.rejectEnrollment, () => Promise.reject(lost)],
        ]),
      );
      const claim = await confirmedClaim(ctx);
      await expect(approveAs(ctx, claim, 'Helper')).rejects.toBe(lost);
      await expect(approveAs(ctx, claim, 'Other')).rejects.toBeInstanceOf(ApiError);
      await expect(agentOperations.rejectEnrollment(ctx, claim)).rejects.toBe(lost);
      await arrive!();
      const unlocked = await nextIn(alice, 2 * HOUR);
      await agentOperations.agentWork(unlocked);
      expect(live(unlocked)).toEqual(['Other']);
      expect((await listed(alice)).map((agent) => agent.revokedAt)).toEqual([null]);
    },
  );

  it('leaves an assistant noted as being added to its own take-back (#1845)', async () => {
    const alice = await personWithVault(t);
    const { ctx } = goingOffline(alice.ctx, agentRoutes.approveEnrollment, false);
    const { approve } = await begin(ctx, device().tab());
    await expect(approve()).rejects.toBe(lost);
    const unlocked = await nextIn(alice, 2 * HOUR);
    await agentOperations.agentWork(unlocked);
    expect(live(unlocked)).toEqual(['Helper']);
    expect(adding(unlocked)).toHaveLength(1);
  });
});

// Trying again in the same session (#1816): whether the write that enrolls
// the first reached the server, whether the app could then turn it down, and
// whether the second has its name.
describe('an assistant added again after a lost connection', () => {
  const cases = [true, false].flatMap((landed) =>
    [true, false].flatMap((offlineAfter) =>
      ['Helper', 'Other'].map((name) => ({ landed, offlineAfter, name })),
    ),
  );

  /** A session whose connection goes as the first contacts write does, until `back`. */
  function dropping(from: ClientContext, landed: boolean) {
    let state: 'up' | 'dropping' | 'down' = 'dropping';
    const routes: RouteDef[] = [
      contactsRoutes.getContacts,
      contactsRoutes.putContacts,
      agentRoutes.rejectEnrollment,
      agentRoutes.revokeAgent,
      agentRoutes.myAgents,
    ];
    const { ctx } = lyingServer(
      from,
      new Map(
        routes.map((route) => [
          route,
          async (input, send) => {
            if (state === 'down') throw lost;
            if (state === 'dropping' && route === contactsRoutes.putContacts) {
              state = 'down';
              if (landed) await send(input);
              throw lost;
            }
            return send(input);
          },
        ]),
      ),
    );
    return { ctx, back: () => void (state = 'up') };
  }

  /** What the form has for `name` as the record stands (`checkAgentName`). */
  const renameFor = (ctx: ClientContext, name: string) => {
    const { shared } = ctx.contacts.book.payloads;
    const holder = shared.agents.find((agent) => agent.label.name === name);
    const gone = shared.revokedAgents.some((r) => r.agentId === holder?.enrollment.agent.id);
    return holder && gone
      ? { agentId: holder.enrollment.agent.id, name: `${name} (revoked)` }
      : null;
  };

  it.each(cases)(
    'works in the app: landed $landed, offline after $offlineAfter, then $name',
    async ({ landed, offlineAfter, name }) => {
      const alice = await personWithVault(t);
      const laptop = device();
      const { ctx, back } = dropping(alice.ctx, landed);
      const add = async (called: string) => {
        const enrollment = await appAgentOperations.beginLocalEnrollment(
          ctx,
          undefined,
          laptop.tab(),
        );
        try {
          await agentOperations.approveWithPicks(ctx, {
            claim: enrollment.claim,
            comparedFingerprint: enrollment.claim.fingerprint,
            name: called,
            renameRevoked: renameFor(ctx, called),
            picks: [],
          });
        } catch (error) {
          if (!offlineAfter) back();
          await appAgentOperations.abandonLocalEnrollment(ctx, enrollment).catch(() => {});
          throw error;
        }
        await appAgentOperations.finishLocalEnrollment(ctx, enrollment);
        return enrollment.claim.agent.id;
      };
      await expect(add('Helper')).rejects.toBe(lost);
      back();
      // The name went as the next enrollment was claimed (#1845).
      const agentId = await add(name);
      // Nothing waits, and an unrelated change of the person's still goes.
      const spaceId = newId(SpaceId);
      await saveContacts(ctx, [acceptIn(spaceId)]);
      expect(ctx.contacts.pending).toEqual([]);

      const now = await next(alice);
      await remove(now, laptop.tab());
      expect(listAppAgents(now.contacts.book.payloads)).toMatchObject([{ agentId, name }]);
      expect(now.contacts.book.payloads.shared.spaceOwners.map((e) => e.spaceId)).toContain(
        spaceId,
      );
      expect(adding(now)).toEqual([]);
      const { agents, revokedAgents } = now.contacts.book.payloads.shared;
      expect(agents).toHaveLength(landed ? 2 : 1);
      expect(revokedAgents).toHaveLength(landed ? 1 : 0);
      expect((await listed(alice)).map((agent) => agent.agentId)).toEqual([agentId]);
    },
  );

  it.each(cases)(
    'works for a CLI with a new code: landed $landed, offline after $offlineAfter, then $name',
    async ({ landed, offlineAfter, name }) => {
      const alice = await personWithVault(t);
      const { ctx, back } = dropping(alice.ctx, landed);
      const first = await confirmedClaim(ctx);
      await expect(approveAs(ctx, first, 'Helper')).rejects.toBe(lost);
      if (!offlineAfter) back();
      await agentOperations.rejectEnrollment(ctx, first).catch(() => {});
      back();
      const second = await confirmedClaim(ctx);
      // The name went as the second code was claimed, so the form frees it at once (#1845).
      await approveAs(ctx, second, name, [], renameFor(ctx, name));
      await saveContacts(ctx, [acceptIn(newId(SpaceId))]);
      expect(ctx.contacts.pending).toEqual([]);
      const { shared } = (await next(alice)).contacts.book.payloads;
      const live = shared.agents.filter(
        (agent) => !shared.revokedAgents.some((r) => r.agentId === agent.enrollment.agent.id),
      );
      expect(live.map((agent) => [agent.enrollment.agent.id, agent.label.name])).toEqual([
        [second.agent.id, name],
      ]);
      expect(shared.agents).toHaveLength(landed ? 2 : 1);
      expect(shared.revokedAgents).toHaveLength(landed ? 1 : 0);
    },
  );

  it.each([true, false])(
    'approves the same code again under another name with other folders: landed %s',
    async (landed) => {
      const alice = await personWithVault(t);
      const lib = await library(alice);
      const preview = await sharing.previewShare(alice.ctx, {
        spaceId: lib.spaceId,
        rootId: lib.shared,
      });
      const shareId = await sharing.shareFolder(alice.ctx, { preview, people: [] });
      const { ctx, back } = dropping(alice.ctx, landed);
      const claim = await confirmedClaim(ctx);
      await expect(approveAs(ctx, claim, 'Helper')).rejects.toBe(lost);
      back();
      await approveAs(ctx, claim, 'Other', [
        {
          spaceId: lib.spaceId,
          folderId: lib.shared,
          role: 'reader',
          canPublish: false,
          newShare: false,
        },
      ]);
      const { shared } = (await next(alice)).contacts.book.payloads;
      expect(shared.agents.map((agent) => agent.label.name)).toEqual(['Other']);
      expect(shared.agents[0]?.shares.map((share) => share.shareId)).toEqual([shareId]);
      expect((await listed(alice)).map((agent) => agent.name)).toEqual(['Other']);
    },
  );

  it('leaves an agent as it was approved, when only the answer was lost', async () => {
    const alice = await personWithVault(t);
    let approvals = 0;
    const { ctx } = lyingServer(
      alice.ctx,
      new Map([
        [
          agentRoutes.approveEnrollment,
          async (input, send) => {
            const answer = await send(input);
            if (++approvals === 1) throw lost;
            return answer;
          },
        ],
      ]),
    );
    const claim = await confirmedClaim(ctx);
    await expect(approveAs(ctx, claim, 'Helper')).rejects.toBe(lost);
    await expect(approveAs(ctx, claim, 'Other')).rejects.toMatchObject({
      code: 'enrollment-state',
    });
    const { shared } = (await next(alice)).contacts.book.payloads;
    expect(shared.agents.map((agent) => agent.label.name)).toEqual(['Helper']);
    expect(shared.revokedAgents).toEqual([]);
    expect((await listed(alice)).map((agent) => agent.name)).toEqual(['Helper']);
  });

  it('says a code turned down offline has ended, when it is approved after all', async () => {
    const alice = await personWithVault(t);
    const { ctx, back } = dropping(alice.ctx, true);
    const claim = await confirmedClaim(ctx);
    await expect(approveAs(ctx, claim, 'Helper')).rejects.toBe(lost);
    await agentOperations.rejectEnrollment(ctx, claim).catch(() => {});
    back();
    await expect(approveAs(ctx, claim, 'Helper')).rejects.toMatchObject({
      code: 'binding-mismatch',
    });
    expect(await listed(alice)).toEqual([]);
  });

  it('frees a revoked agent’s name with a later try, whatever became of the first', async () => {
    const alice = await personWithVault(t);
    const old = await confirmedClaim(alice.ctx);
    await approveAs(alice.ctx, old, 'Helper');
    await agentOperations.revokeAgent(alice.ctx, old.agent.id);
    // The write that renames it is the one that doesn't arrive.
    const { ctx, back } = dropping(alice.ctx, false);
    const claim = await confirmedClaim(ctx);
    const as = (name: string) =>
      approveAs(ctx, claim, 'Helper', [], { agentId: old.agent.id, name });
    await expect(as('Helper (revoked)')).rejects.toBe(lost);
    back();
    // Another device renamed it meanwhile: no rename left waiting may stop every write.
    await agentOperations.renameAgent(await next(alice), old.agent.id, 'Helper (old)');
    await expect(as('Helper (revoked)')).rejects.toBeDefined();
    await saveContacts(ctx, [acceptIn(newId(SpaceId))]);
    await approveAs(ctx, claim, 'Helper');
    expect(ctx.contacts.pending).toEqual([]);
    const { shared } = (await next(alice)).contacts.book.payloads;
    expect(shared.agents.map((agent) => agent.label.name)).toEqual(['Helper (old)', 'Helper']);
  });

  it('leaves what else waits in the queue', async () => {
    const alice = await personWithVault(t);
    const { ctx, back } = dropping(alice.ctx, false);
    const owner = acceptIn(newId(SpaceId));
    ctx.contacts.pending.push(owner);
    const claim = await confirmedClaim(ctx);
    // The connection goes as what waits is sent.
    await expect(approveAs(ctx, claim, 'Helper')).rejects.toBe(lost);
    expect(ctx.contacts.pending).toEqual([owner]);
    back();
    await approveAs(ctx, claim, 'Helper');
    expect(ctx.contacts.pending).toEqual([]);
    const { shared } = (await next(alice)).contacts.book.payloads;
    expect(shared.spaceOwners.map((entry) => entry.spaceId)).toEqual([owner.spaceId]);
  });
});
