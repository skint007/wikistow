import {
  agentOperations,
  FolderId,
  IdentityId,
  ShareId,
  SpaceId,
  type ClientContext,
} from '@wikistow/client';
import { GroupId } from '@wikistow/contracts';
import { z } from 'zod';
import { PartlyDone } from '../agents/messages';
import { chatStore } from '../ai/chat';
import type { Command, CommandEnv } from './command';

/**
 * Where an agent command runs: the open session, and who hears what a
 * command found out (the claim a code named, or the agent approved).
 */
export type AgentEnv = CommandEnv & {
  ctx: ClientContext;
  onClaim?: (claim: agentOperations.Claim) => void;
  onApproved?: (agentId: IdentityId) => void;
  /** Hears each part of a long approval as it starts. */
  onStep?: (step: ApprovalStep) => void;
};

/** A part of an approval: the approval itself, then each pick made a share. */
export type ApprovalStep = agentOperations.ApprovalStep;

// Claims come from the client's own operations, which already checked them.
const Claim = z.custom<agentOperations.Claim>(
  (value) => typeof value === 'object' && value !== null && 'enrollmentId' in value,
);
const Role = z.enum(['reader', 'editor']);

/** Where an agent may work: a folder, or the space for null, and its access there. */
const Pick = z.object({
  spaceId: SpaceId,
  folderId: FolderId.nullable(),
  role: Role,
  canPublish: z.boolean(),
  /** In the owner region: it becomes a share, with the agent its only member. */
  newShare: z.boolean(),
  /** The share the folder must be in, if the pick names one; null for a new share. */
  shareId: ShareId.nullable().optional(),
});
const command = <Input extends z.ZodType>(
  id: string,
  input: Input,
  run: Command<Input, AgentEnv>['run'],
): Command<Input, AgentEnv> => ({ id, input, requires: ['unlocked-vault'], run });

/** Claim the enrollment a lookup code names; `onClaim` gets what to compare. */
export const claimAgent = command(
  'agent.claim',
  z.object({ lookupCode: z.string().min(1).max(32) }),
  async ({ lookupCode }, { ctx, onClaim }) => {
    onClaim?.(await agentOperations.claimEnrollment(ctx, lookupCode));
  },
);

/** The fingerprints didn't match, or the person changed their mind. */
export const rejectAgent = command(
  'agent.reject',
  z.object({ claim: Claim }),
  async ({ claim }, { ctx }) => agentOperations.rejectEnrollment(ctx, claim),
);

/**
 * Approve a claimed enrollment the person compared: free the name from a
 * revoked agent first if asked, approve with the picks inside shares, then
 * make each pick in the owner region a share. Picks that fail after the
 * approval are `PartlyDone`: the agent exists, so the person adds them later.
 */
export const approveAgent = command(
  'agent.approve',
  z.object({
    claim: Claim,
    comparedFingerprint: z.string(),
    name: z.string().trim().min(1).max(100),
    renameRevoked: z.object({ agentId: IdentityId, name: z.string().min(1).max(100) }).nullable(),
    picks: z.array(Pick),
  }),
  async (input, { ctx, onApproved, onStep }) => {
    const { agentId, failed, cause } = await agentOperations.approveWithPicks(ctx, input, {
      ...(onApproved && { onApproved }),
      ...(onStep && { onStep }),
    });
    if (failed.length > 0) throw new PartlyDone(agentId, failed, cause);
  },
);

/** Give an agent a folder, or change its access there. */
export const pickForAgent = command(
  'agent.pick',
  z.object({ agentId: IdentityId, pick: Pick }),
  async ({ agentId, pick }, { ctx }) => agentOperations.pickForAgent(ctx, agentId, pick),
);

/** Take a folder away from an agent. It keeps the keys it had; owners can rotate them. */
export const removeAgentPick = command(
  'agent.remove-pick',
  z.object({ agentId: IdentityId, spaceId: SpaceId, shareId: ShareId }),
  async ({ agentId, spaceId, shareId }, { ctx }) =>
    agentOperations.removeAgentPick(ctx, agentId, { spaceId, shareId }),
);

/**
 * Confirm a group an owner put one of this person's agents in: it gets the
 * group's folders, sealed to it now, at the group's access, never more
 * than this person's.
 */
export const confirmAgentGroup = command(
  'agent.confirm-group',
  z.object({ agentId: IdentityId, spaceId: SpaceId, groupId: GroupId }),
  async (input, { ctx }) => agentOperations.confirmAgentGroup(ctx, input),
);

/** Take an agent out of a group. It keeps the keys it had; owners can rotate them. */
export const leaveAgentGroup = command(
  'agent.leave-group',
  z.object({ agentId: IdentityId, spaceId: SpaceId, groupId: GroupId }),
  async (input, { ctx }) => agentOperations.leaveAgentGroup(ctx, input),
);

/**
 * Revoke an agent: its token ends now, and a chat with it ends here at
 * once. Keys it already holds stay with it.
 */
export const revokeAgent = command(
  'agent.revoke',
  z.object({ agentId: IdentityId }),
  async ({ agentId }, { ctx }) => {
    await agentOperations.revokeAgent(ctx, agentId);
    chatStore.agentRevoked(agentId);
  },
);

/** Seal to this person's agents the key versions they lack (at every unlock). */
export const resealAgents = command('agents.reseal', z.object({}), async (_input, { ctx }) => {
  await agentOperations.resealAgents(ctx);
});
