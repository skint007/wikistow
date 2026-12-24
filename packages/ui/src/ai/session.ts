import {
  createAiSession,
  type AiFailure,
  type AiSession,
  type AiSessionOptions,
} from '@wikistow/client';
import { aiRoutes } from '@wikistow/contracts';
import { queryOptions, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { api } from '../api';
import { connection } from '../data/connection';
import { vaultStore } from '../vault/store';

/** Whether this server has AI set up, and with which provider and model. */
export const aiStatusQuery = queryOptions({
  queryKey: ['ai-status'],
  queryFn: () => api.call(aiRoutes.status),
  staleTime: 5 * 60_000,
});

/**
 * After a reply failed as `changed`, read the AI status again: the server's
 * provider isn't at the host the chat shows. True once the chat shows
 * another, `host`, which its disclosure then says before more is sent.
 */
export function useProviderChanged(failure: AiFailure | null, host: string): boolean {
  const queryClient = useQueryClient();
  const changed = failure?.code === 'changed' ? failure : null;
  useEffect(() => {
    if (!changed) return;
    // The refusal itself says the server is back, if this app counted itself offline.
    void connection
      .check()
      .then(() => queryClient.invalidateQueries({ queryKey: aiStatusQuery.queryKey }));
  }, [changed, queryClient]);
  return changed !== null && changed.host !== host;
}

const open = new Set<AiSession>();
let watching = false;

/**
 * Start an AI conversation while the vault is open (`createAiSession`).
 * Locking the vault, which signing out and a lost session do too, closes
 * every open conversation: its reply stops, anything arriving later is
 * dropped without running a tool, and the conversation is forgotten.
 */
export function openAiSession(options: AiSessionOptions = {}): AiSession {
  if (vaultStore.get().status !== 'unlocked') throw new Error('The vault is locked');
  if (!watching) {
    watching = true;
    vaultStore.subscribe(() => {
      if (vaultStore.get().status !== 'locked') return;
      for (const session of [...open]) session.close();
    });
  }
  const session = createAiSession(options);
  open.add(session);
  const unsubscribe = session.subscribe(() => {
    if (session.state().status !== 'closed') return;
    open.delete(session);
    unsubscribe();
  });
  return session;
}
