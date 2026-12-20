// The person's plugin drafts (ADR 0004), as every app lists and starts
// them (#1272): how long ago each changed, which one a new draft replaces
// at the limit, and starting one from nothing, a library version, a
// project's files or a proposal.
import { pluginDraftRoutes, pluginProposalRoutes } from '@wikistow/contracts';
import type { z } from 'zod';
import { ApiError, type ApiClient } from '../api/client.ts';

type DraftSummary = pluginDraftRoutes.DraftSummary;

/**
 * When something changed or was sent, as the workshop's lists say it: just
 * now, so many minutes, hours or days ago, or on a day, past a week.
 */
export type Ago =
  | { kind: 'justNow' }
  | { kind: 'minutes' | 'hours' | 'days'; count: number }
  | { kind: 'on'; iso: string };

export function agoOf(iso: string, now = Date.now()): Ago {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return { kind: 'justNow' };
  if (minutes < 60) return { kind: 'minutes', count: minutes };
  if (minutes < 24 * 60) return { kind: 'hours', count: Math.floor(minutes / 60) };
  if (minutes < 7 * 24 * 60) return { kind: 'days', count: Math.floor(minutes / (24 * 60)) };
  return { kind: 'on', iso };
}

/**
 * The draft a new one deletes, which the person is asked about first: with
 * `MAX_DRAFTS` already, the one changed longest ago, last in the list,
 * which the server lists most recently changed first. None below the limit.
 */
export const draftToReplace = (drafts: readonly DraftSummary[]): DraftSummary | undefined =>
  drafts.length >= pluginDraftRoutes.MAX_DRAFTS ? drafts.at(-1) : undefined;

/**
 * What a new draft starts from: nothing, a library version (`from`),
 * `files` and `binary`, or a proposal for one of the person's plugins.
 */
export type DraftStart =
  | Omit<z.input<typeof pluginDraftRoutes.createDraft.body>, 'replaces'>
  | { proposal: string };

/** Make a draft from `from`, deleting `replaces` with it when named. The draft made. */
export async function startDraft(
  api: ApiClient,
  from: DraftStart,
  replaces?: string,
): Promise<DraftSummary> {
  const { draft } =
    'proposal' in from
      ? await api.call(pluginProposalRoutes.openProposal, {
          params: { proposalId: from.proposal },
          body: replaces ? { replaces } : {},
        })
      : await api.call(pluginDraftRoutes.createDraft, {
          body: replaces ? { ...from, replaces } : from,
        });
  return draft;
}

/**
 * Whether `failure`, starting a draft from `from`, is a server from
 * before fonts and images in drafts, which refuses `binary` as a field it
 * doesn't know, or one from before #363, a kind it doesn't know.
 */
export const oldServerStart = (failure: unknown, from: DraftStart): boolean =>
  failure instanceof ApiError &&
  failure.code === 'invalid-request' &&
  'binary' in from &&
  !!from.binary;

/**
 * Whom a draft could be proposed to, as **Propose to *owner*…** offers it:
 * only on a copy of another account's plugin, open in the workshop, that
 * is the person's own (only its owner proposes a shared draft), where the
 * server names the plugin's owner. `answer` is `getDraftProposal`'s, or
 * null on a server without proposals.
 */
export function proposeOffer(
  draft: {
    copy: { from: string; id: string } | null;
    sharedBy: string | null;
    phase: string;
  },
  answer: z.output<typeof pluginProposalRoutes.getDraftProposal.response> | null | undefined,
): { from: string; to: string; sent: pluginProposalRoutes.ProposalSummary | null } | null {
  if (!draft.copy || draft.sharedBy !== null || draft.phase !== 'ready' || !answer?.to) return null;
  return { from: draft.copy.from, to: answer.to.name, sent: answer.sent };
}

/** The file a library version carries its source in, which a copy to change starts from. */
const SOURCE_MANIFEST = 'source/wikistow-plugin.json';

/**
 * What **Change with the assistant** starts a draft from: the newest
 * version of a library plugin, where the server has AI and the version
 * carries its source (`source/`), or null where it can't be offered.
 */
export const copyStart = (
  pluginId: string,
  newest: { hash: string; files: readonly string[] },
  aiEnabled: boolean,
): DraftStart | null =>
  aiEnabled && newest.files.includes(SOURCE_MANIFEST)
    ? { from: { pluginId, hash: newest.hash } }
    : null;

/** Whether `error` is a server without shared drafts or proposals: it has no route for them. */
export const notOnServer = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 404;
