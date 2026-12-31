// Agents a person's own app runs, for the page chat: enrolled by the app
// playing both sides of protocol section 9.2, kept in the person's private
// contacts payload, and opened as an agent's session with the agent's own
// keys and token, never the person's.
import { agentRoutes, type IdentityId } from '@wikistow/contracts';
import { ApiError, createApiClient, type Fetch } from '../api/client.ts';
import {
  addingAppAgents,
  appAgentIdentity,
  appAgentSecrets,
  type AddingAppAgent,
} from '../app-agents.ts';
import { toBase64 } from '../encoding.ts';
import { CryptoError } from '../errors.ts';
import { sameKeys } from '../identity.ts';
import { MemoryKeyVersionMarks } from '../key-versions.ts';
import {
  agentIdentity,
  confirmEnrollment,
  openDeliveredToken,
  pollEnrollment,
  requestEnrollment,
  type PendingEnrollment,
} from './agent-enrollment.ts';
import {
  claimEnrollment,
  listAgents,
  mayBeRecorded,
  rejectEnrollment,
  revokeAgent,
  type Claim,
} from './agents.ts';
import {
  MemoryAgentPins,
  onSessionClosed,
  openAgentSession,
  saveContacts,
  type ClientContext,
} from './session.ts';

/** How a device's tabs tell each other which assistants they are adding. */
export type AddingLocks = {
  /** Hold `agentId` for as long as it is being added here. Answers how to let go. */
  hold(agentId: string): Promise<() => void>;
  /** Whether a tab of this device holds it; null where that can't be told. */
  held(agentId: string): Promise<boolean | null>;
};

/** What a device notes in the clear, as text: only agents' IDs, which the server knows. */
export type AddingNote = { read(): string | null; write(text: string): void };

/** One added on another device is left alone this long: enrolling allows it ten minutes. */
const LEFT_ELSEWHERE_MS = 60 * 60_000;
/** The most a device notes: those before were taken back elsewhere, or their account never opened again. */
const MAX_NOTED = 50;

/**
 * Which assistants this device is adding (#1419), so that an unlock can tell
 * one whose session ended from one being added now. The person's record says
 * which are being added, but not where, or whether that app still runs.
 * `note` is kept from one run of the app to the next; without `locks`, the
 * app is one process, as on the phone.
 */
export class AddingHere {
  readonly #note: AddingNote | null;
  readonly #locks: AddingLocks | null;
  readonly #running = new Set<string>();

  constructor({ note, locks }: { note?: AddingNote; locks?: AddingLocks } = {}) {
    this.#note = note ?? null;
    this.#locks = locks ?? null;
  }

  #noted(): string[] {
    try {
      const noted: unknown = JSON.parse(this.#note?.read() ?? '[]');
      return Array.isArray(noted) ? noted.filter((id) => typeof id === 'string') : [];
    } catch {
      return [];
    }
  }

  #write(noted: readonly string[]) {
    try {
      this.#note?.write(JSON.stringify(noted.slice(-MAX_NOTED)));
    } catch {
      // Not noted: one that stops is then taken back as one from another device is.
    }
  }

  /** `agentId` is being added in the session `ctx`, until that closes or the answer is called. */
  async begin(ctx: ClientContext, agentId: string): Promise<() => void> {
    const letGo = await this.#locks?.hold(agentId);
    this.#running.add(agentId);
    this.#write([...this.#noted(), agentId]);
    const end = () => {
      this.#running.delete(agentId);
      letGo?.();
    };
    onSessionClosed(ctx, end);
    return end;
  }

  /** It was added, or taken back. */
  forget(agentId: string) {
    const noted = this.#noted();
    if (noted.includes(agentId)) this.#write(noted.filter((id) => id !== agentId));
  }

  /** Whether `adding` has stopped: begun here and running nowhere here, or left elsewhere long ago. */
  async stopped({ agentId, startedAt }: AddingAppAgent, now: Date): Promise<boolean> {
    if (this.#running.has(agentId)) return false;
    const held = this.#locks ? await this.#locks.held(agentId) : false;
    if (held) return false;
    if (held === false && this.#noted().includes(agentId)) return true;
    return Math.abs(now.getTime() - Date.parse(startedAt)) >= LEFT_ELSEWHERE_MS;
  }
}

/** For an app that notes nothing, as a test. */
const unnoted = new AddingHere();

/** An enrollment this app is making for itself: its agent's side, and its person's claim. */
export type LocalEnrollment = {
  pending: PendingEnrollment;
  claim: Claim;
  /** Where it is noted as being added here, and how to say it no longer is under way. */
  here: AddingHere;
  end: () => void;
};

/**
 * Steps 1 to 4 of section 9.2, both sides in this app, after a recent
 * sign-in: request with fresh keys, claim the code the server gave, check,
 * and confirm as the agent. The check stands in for two people comparing
 * fingerprints: the agent keys the server served with the claim are exactly
 * the ones this app made, and the person it served to the agent's side is
 * this person at their current keys. Either way round, a key the server
 * swapped fails here, as it would show as a different fingerprint. Then
 * approve the claim as for any agent (`approveEnrollment`),
 * and collect the token with `finishLocalEnrollment`, or give up with
 * `abandonLocalEnrollment`. A failure turns the claim down. If the session
 * ends before either, a later unlock takes the agent back
 * (`removeUnfinishedAgents`); `here` is what this device knows of that.
 */
export async function beginLocalEnrollment(
  ctx: ClientContext,
  now: () => Date = () => new Date(),
  here: AddingHere = unnoted,
): Promise<LocalEnrollment> {
  const pending = await requestEnrollment(ctx.api, now);
  if (pending.installationId !== ctx.installationId) {
    throw new CryptoError('binding-mismatch', 'The server is another installation');
  }
  const claim = await claimEnrollment(ctx, pending.requested.lookupCode, now);
  try {
    if (!sameKeys(claim.agent, agentIdentity(pending, ctx.identity.public).public)) {
      throw new CryptoError('binding-mismatch', 'The server served other keys for the agent');
    }
    const polled = await pollEnrollment(ctx.api, pending, now);
    if (polled.state !== 'claimed') {
      throw new CryptoError('binding-mismatch', `The enrollment is ${polled.state}`);
    }
    const { claimer } = polled;
    if (
      !sameKeys(claimer.person, ctx.identity.public) ||
      claimer.fingerprint !== claim.fingerprint
    ) {
      throw new CryptoError('binding-mismatch', 'The server served the agent another person');
    }
    await confirmEnrollment(ctx.api, pending, claimer);
    const end = await here.begin(ctx, claim.agent.id);
    return { pending, claim: { ...claim, inApp: true }, here, end };
  } catch (error) {
    await rejectEnrollment(ctx, claim, now).catch(() => {});
    throw error;
  }
}

/**
 * Step 6 once the claim is approved: collect the agent's token, checked as
 * the CLI checks it, and keep it with the agent's secret keys in the
 * person's private contacts payload, in a confirmed write, which also ends
 * its note there of being added. If any of that fails, the token and keys
 * are lost with this app's memory, so the agent is taken back rather than
 * left unusable, holding its name. If that fails too, a later unlock does it.
 */
export async function finishLocalEnrollment(
  ctx: ClientContext,
  { pending, claim, here, end }: LocalEnrollment,
  now: () => Date = () => new Date(),
): Promise<void> {
  const agentId = claim.agent.id;
  // As the record had it before the write below, which may land though it fails.
  const adding = addingIn(ctx, agentId);
  try {
    const polled = await pollEnrollment(ctx.api, pending, now);
    if (polled.state !== 'approved') {
      throw new CryptoError('binding-mismatch', `The enrollment is ${polled.state}`);
    }
    const { token, identity } = openDeliveredToken(pending, ctx.identity.public, polled);
    const secret = {
      agentId,
      boxSecretKey: toBase64(identity.boxSecretKey),
      signSecretKey: toBase64(identity.signSecretKey),
      token,
    };
    await saveContacts(ctx, [{ kind: 'app-agent', secret }], {
      holds: (payloads) =>
        appAgentSecrets(payloads.private).some((s) => s.agentId === agentId && s.token === token),
    });
    here.forget(agentId);
  } catch (error) {
    await (
      adding
        ? takeBack(ctx, adding, { here, now, evenAdded: true })
        : revokeAgent(ctx, agentId, now)
    ).catch(() => {});
    throw error;
  } finally {
    end();
  }
}

/**
 * Give up on an enrollment this app was making for itself, when approving
 * it failed: turn it down, and if the server made the agent anyway (its
 * answer was lost), revoke it, since this app no longer holds its keys. If
 * the write that enrolls it failed, it may have landed or not: it is taken
 * back if the record lists it (#1816). If any of that fails too, as
 * offline, the session's next write or a later unlock does it.
 */
export async function abandonLocalEnrollment(
  ctx: ClientContext,
  { claim, here, end }: LocalEnrollment,
  now: () => Date = () => new Date(),
): Promise<void> {
  const agentId = claim.agent.id;
  try {
    const adding = addingIn(ctx, agentId);
    if (adding) return await takeBack(ctx, adding, { here, now });
    if (mayBeRecorded(ctx, agentId)) {
      const { enrollmentId } = claim;
      // Nothing was sent to approve it yet, so this may go first, whatever the record says.
      await ctx.api
        .call(agentRoutes.rejectEnrollment, { params: { enrollmentId } })
        .catch(() => {});
      const noted = { agentId, enrollmentId, startedAt: now().toISOString() };
      return await takeBack(ctx, noted, { here, now });
    }
    await rejectEnrollment(ctx, claim, now).catch(() => {});
    const made = (await listAgents(ctx)).some(
      (agent) => agent.agentId === agentId && agent.revokedAt === null,
    );
    if (made) await revokeAgent(ctx, agentId, now);
    here.forget(agentId);
  } finally {
    end();
  }
}

/** `agentId` as the person's record notes it being added, if it does. */
const addingIn = (ctx: ClientContext, agentId: string) =>
  addingAppAgents(ctx.contacts.book.payloads.private).find((each) => each.agentId === agentId);

/**
 * Take back an assistant that was being added: into `revokedAgents` first,
 * in a confirmed write, so nothing is sealed to it again, then turned down
 * and revoked on the server, which ends its token and grants as revoking
 * any agent does. Turned down first, as an approval still on its way is
 * then refused, or was made by the time it is revoked. Its note goes last,
 * so what fails on the way is tried again. `onRevoked` hears once it is
 * gone, though that last write may still fail. One the record says was added
 * after all stays, unless `evenAdded`: the app that added it couldn't tell,
 * and told the person it failed.
 */
async function takeBack(
  ctx: ClientContext,
  adding: AddingAppAgent,
  {
    here,
    now,
    evenAdded = false,
    onRevoked,
  }: { here: AddingHere; now: () => Date; evenAdded?: boolean; onRevoked?: () => void },
): Promise<void> {
  const agentId = adding.agentId;
  const revokedIn = ({ shared }: ClientContext['contacts']['book']['payloads']) =>
    shared.revokedAgents.some((entry) => entry.agentId === agentId);
  if (evenAdded || !revokedIn(ctx.contacts.book.payloads)) {
    const revokedAt = now().toISOString();
    await saveContacts(
      ctx,
      evenAdded
        ? [{ kind: 'undo-app-agent', adding, revokedAt }]
        : [{ kind: 'revoke-adding', agentId, revokedAt }],
      {
        holds: (payloads) =>
          revokedIn(payloads) ||
          !addingAppAgents(payloads.private).some((each) => each.agentId === agentId),
      },
    );
  }
  if (revokedIn(ctx.contacts.book.payloads)) {
    const { enrollmentId } = adding;
    await unlessOver(ctx.api.call(agentRoutes.rejectEnrollment, { params: { enrollmentId } }));
    await unlessOver(ctx.api.call(agentRoutes.revokeAgent, { params: { agentId } }));
    onRevoked?.();
    await saveContacts(ctx, [{ kind: 'forget-adding', agentId }]);
  }
  here.forget(agentId);
}

// An enrollment decided already, or an agent never made or revoked before, is over all the same.
async function unlessOver(call: Promise<unknown>): Promise<void> {
  try {
    await call;
  } catch (error) {
    if (!(error instanceof ApiError && ['enrollment-state', 'not-found'].includes(error.code))) {
      throw error;
    }
  }
}

/** Those each session took back, by agent ID, with their names: asking again in it still says so. */
const takenBack = new WeakMap<ClientContext['contacts'], Map<string, string>>();
/** Each session's last run, which the next waits for. */
const removing = new WeakMap<ClientContext['contacts'], Promise<unknown>>();

/**
 * At every unlock, before the other work on this person's agents
 * (`agentWork`): take back the assistants whose app locked or closed while
 * it was adding them (#1419), which nobody can use, and which hold their
 * names. One being added now, in another tab or on another device, stays
 * (`AddingHere.stopped`), as does one that was added after all. What fails,
 * as offline, is left for a later unlock. Answers the names of those this
 * session took back, for the app to tell the person. A session runs it once
 * at a time.
 */
export function removeUnfinishedAgents(
  ctx: ClientContext,
  now: () => Date = () => new Date(),
  here: AddingHere = unnoted,
): Promise<readonly string[]> {
  const before = removing.get(ctx.contacts) ?? Promise.resolve();
  const run = before.then(() => removeNoted(ctx, now, here));
  // One that can't be done never holds up the next.
  removing.set(
    ctx.contacts,
    run.catch(() => {}),
  );
  return run;
}

async function removeNoted(
  ctx: ClientContext,
  now: () => Date,
  here: AddingHere,
): Promise<readonly string[]> {
  const names = takenBack.get(ctx.contacts) ?? new Map<string, string>();
  takenBack.set(ctx.contacts, names);
  if (ctx.agent) return [];
  const { shared, private: own } = ctx.contacts.book.payloads;
  for (const adding of addingAppAgents(own)) {
    if (!(await here.stopped(adding, now()))) continue;
    const agent = shared.agents.find((each) => each.enrollment.agent.id === adding.agentId);
    const onRevoked = () => agent && names.set(adding.agentId, agent.label.name);
    try {
      await takeBack(ctx, adding, { here, now, onRevoked });
    } catch {
      // Still noted in the record: a later unlock tries again.
    }
  }
  return [...names.values()];
}

/**
 * Open one of this person's app-run agents as its own session (section
 * 9.3): its keys, its bearer token in a client of its own, and this person
 * at their current keys. It starts from the contacts version this person's
 * session accepted, so it never takes an older one. Nothing it opens goes
 * into the person's keyring or revision cache, and it keeps no pins or
 * marks beyond this session. `baseUrl` and `fetch` are as for
 * `createApiClient`.
 */
export async function openAppAgent(
  ctx: ClientContext,
  agentId: IdentityId,
  connection: { baseUrl?: string; fetch?: Fetch } = {},
): Promise<ClientContext> {
  const { payloads } = ctx.contacts.book;
  const entry = payloads.shared.agents.find((agent) => agent.enrollment.agent.id === agentId);
  const secret = appAgentSecrets(payloads.private).find((s) => s.agentId === agentId);
  if (!entry || !secret) throw new CryptoError('wrong-recipient', 'This app runs no such agent');
  const api = createApiClient({ ...connection, token: secret.token });
  // What it saves, the person's own session hears of (#1844).
  return openAgentSession(ctx.draftOrder?.following(api, { others: true }) ?? api, {
    identity: appAgentIdentity(entry, secret),
    person: ctx.identity.public,
    mark: ctx.contacts.book.mark,
    marks: new MemoryKeyVersionMarks(),
    pins: new MemoryAgentPins(),
  });
}
