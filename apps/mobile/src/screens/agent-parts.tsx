// What the Agents screens (#1266) share: their reads, refreshing after a
// change, and the words a failed action says, as the web's agents pages.
import type { QueryClient } from '@tanstack/react-query';
import { sharesItHeld } from '@wikistow/client/agent-model';
import { ApiError } from '@wikistow/client/api';
import type { ShareId, SpaceId } from '@wikistow/contracts';
import { createContext, use, useEffect, useState } from 'react';
import { agentMessage, type AgentGroup, type ListedAgent } from '../agents';
import { shown } from '../pages';
import type { PagesTools } from './PagesTab';
import { refreshAccess, useAction, useLive, useSharingQuery } from './sharing-parts';
import type { YouTools } from './YouTab';

/** What the Agents screens need: the session's Pages tools, and the account's (for a recent sign-in). */
export type AgentTools = { pages: PagesTools; you: YouTools };

const Tools = createContext<AgentTools | null>(null);
export const AgentToolsProvider = Tools.Provider;

/**
 * The shares given new keys from a revocation's screens, for the revoke
 * screen to mark done, as the web's dialog marks them while it is open:
 * each revocation has its own marks (`revocation` names it), so a share
 * given new keys after one agent's revoking is offered again for another's.
 */
export type Rotated = {
  has: (revocation: string, shareId: string) => boolean;
  add: (revocation: string, shareId: string) => void;
};
const RotatedShares = createContext<Rotated | null>(null);
export const RotatedProvider = RotatedShares.Provider;

export function useRotated(): Rotated {
  const rotated = use(RotatedShares);
  if (!rotated) throw new Error('The Agents screens are drawn outside their tools');
  return rotated;
}

export function useAgentTools(): AgentTools {
  const tools = use(Tools);
  if (!tools) throw new Error('The Agents screens are drawn outside their tools');
  return tools;
}

/** Whether `error` is the server saying the session ended. */
export const isSignedOut = (error: unknown) =>
  error instanceof ApiError && error.code === 'unauthenticated';

/**
 * An agent read that tells the Pages tools when the server says the session
 * ended: in the read itself, so it is heard after the screen that asked went.
 */
export function agentRead<T>(tools: PagesTools, read: () => Promise<T>): () => Promise<T> {
  return () =>
    read().catch((error: unknown) => {
      if (isSignedOut(error)) tools.signedOut();
      throw error;
    });
}

/** This person's agents, live and revoked, as the server lists them. */
export const agentsQuery = (tools: PagesTools) => ({
  queryKey: ['agents', 'list'],
  queryFn: agentRead(tools, () => tools.library.agents.listAgents(tools.ctx)),
});

/** The groups owners put this person's agents in. */
export const agentGroupsQuery = (tools: PagesTools) => ({
  queryKey: ['agents', 'groups'],
  queryFn: agentRead(tools, () => tools.library.agents.listAgentGroups(tools.ctx)),
});

/** This person's agents, read afresh as each screen shows. */
export function useAgents(tools: PagesTools) {
  const online = useLive(tools);
  return useSharingQuery(tools, { ...agentsQuery(tools), enabled: online });
}

/** The groups owners put this person's agents in, read afresh as each screen shows. */
export function useAgentGroups(tools: PagesTools, enabled = true) {
  const online = useLive(tools);
  return useSharingQuery(tools, { ...agentGroupsQuery(tools), enabled: enabled && online });
}

type ShareRef = { spaceId: SpaceId; shareId: ShareId };

/**
 * Every share an agent could read, as the web's revoke dialog counts them:
 * its own record's shares, which the server can't hide, its grants, and
 * the shares of the groups it was confirmed in.
 */
export function sharesOfAgent(
  tools: PagesTools,
  agent: ListedAgent,
  groups: readonly AgentGroup[],
): ShareRef[] {
  const viaGroups = groups.flatMap((group) =>
    group.agentId === agent.agentId && group.confirmed
      ? group.shares.map(({ shareId }) => ({ spaceId: group.spaceId, shareId }))
      : [],
  );
  const recorded =
    tools.ctx.contacts.book.payloads.shared.agents.find(
      (entry) => entry.enrollment.agent.id === agent.agentId,
    )?.shares ?? [];
  return sharesItHeld<ShareRef>(
    recorded.map((s) => ({ spaceId: s.spaceId as SpaceId, shareId: s.shareId as ShareId })),
    [...agent.grants, ...viaGroups],
  );
}

/**
 * Everything an agent change touches loads again, as the web's
 * `refreshAccess`: the agents and their groups, and each space it reached
 * into, whose shares a pick may have made.
 */
export async function refreshAgents(
  queries: QueryClient,
  tools: PagesTools,
  spaceIds: readonly SpaceId[],
) {
  // Each space kept anew, then everything read again once, however many
  // spaces: `refreshAccess` reads the agents' lists again too.
  for (const spaceId of new Set(spaceIds)) tools.keepSpace(spaceId);
  await refreshAccess(queries, tools, null);
}

/** Agent work one at a time, as sharing's, saying what failed in the agents' words. */
export function useAgentAction(tools: PagesTools) {
  return useAction(tools, (error) => agentMessage(tools.words, error, tools.library.sharing));
}

/**
 * The name this person gave one of their own agents, from their record,
 * which the server can't change; else the server's, shown safely.
 */
export function agentName(tools: PagesTools, agent: { agentId: string; name: string }): string {
  const own = tools.library.agentLabelName(
    agent.agentId,
    tools.ctx.contacts.book.payloads.shared.agents,
  );
  return shown(own ?? agent.name);
}

/**
 * Whether a Copy button just copied: says so for a moment, then goes back,
 * as the web's code blocks do, so an older Copy never claims the clipboard.
 */
export function useCopied(): [boolean, (copied: boolean) => void] {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return [copied, setCopied];
}
