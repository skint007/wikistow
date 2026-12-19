// What the Agents screens (#1266) share: their reads, refreshing after a
// change, and the words a failed action says, as the web's agents pages.
import type { QueryClient } from '@tanstack/react-query';
import type { SpaceId } from '@wikistow/contracts';
import { createContext, use } from 'react';
import { agentMessage } from '../agents';
import { shown } from '../pages';
import type { PagesTools } from './PagesTab';
import { refreshAccess, useAction, useLive, useSharingQuery } from './sharing-parts';
import type { YouTools } from './YouTab';

/** What the Agents screens need: the session's Pages tools, and the account's (for a recent sign-in). */
export type AgentTools = { pages: PagesTools; you: YouTools };

const Tools = createContext<AgentTools | null>(null);
export const AgentToolsProvider = Tools.Provider;

/**
 * The shares given new keys from an agent's screens, for the revoke screen
 * to mark done, as the web's dialog marks them: for as long as the tab is.
 */
export type Rotated = { has: (shareId: string) => boolean; add: (shareId: string) => void };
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

/** This person's agents, live and revoked, as the server lists them; read afresh as each screen shows. */
export function useAgents(tools: PagesTools) {
  const online = useLive(tools);
  return useSharingQuery(tools, {
    queryKey: ['agents', 'list'],
    queryFn: () => tools.library.agents.listAgents(tools.ctx),
    enabled: online,
  });
}

/** The groups owners put this person's agents in. */
export function useAgentGroups(tools: PagesTools, enabled = true) {
  const online = useLive(tools);
  return useSharingQuery(tools, {
    queryKey: ['agents', 'groups'],
    queryFn: () => tools.library.agents.listAgentGroups(tools.ctx),
    enabled: enabled && online,
  });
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
  await Promise.all([
    queries.invalidateQueries({ queryKey: ['agents'] }),
    ...[...new Set(spaceIds)].map((spaceId) => refreshAccess(queries, tools, spaceId)),
  ]);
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
