// Agents on the phone (#1266), as the web's Agents page decides it
// (`packages/ui/src/agents`): what a refusal says, how long ago an agent
// wrote, what an approval is doing, and how places are named. The rules
// themselves are the client's (`@wikistow/client/agent-model`,
// `agentOperations`); this says them in the phone's words. Pure, so it
// runs in Node's tests.
import type { agentOperations, ClientContext, CryptoError } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { GROUP_ORDINALS } from '@wikistow/client/agent-model';
import type { Access } from '@wikistow/client/sharing-model';
import { openedName, shown, type PagesLibrary } from './pages';
import { sharingMessage, type Refusals } from './sharing';
import { filled, type Words } from './words';

type AgentWords = Words['agents'];

/** The client library's agent calls, once libsodium is ready (`device.ts`). */
export type AgentsLibrary = {
  listAgents: typeof agentOperations.listAgents;
  listAgentGroups: typeof agentOperations.listAgentGroups;
  claimEnrollment: typeof agentOperations.claimEnrollment;
  enrollmentState: typeof agentOperations.enrollmentState;
  rejectEnrollment: typeof agentOperations.rejectEnrollment;
  approveWithPicks: typeof agentOperations.approveWithPicks;
  pickForAgent: typeof agentOperations.pickForAgent;
  removeAgentPick: typeof agentOperations.removeAgentPick;
  confirmAgentGroup: typeof agentOperations.confirmAgentGroup;
  leaveAgentGroup: typeof agentOperations.leaveAgentGroup;
  revokeAgent: typeof agentOperations.revokeAgent;
  agentWork: typeof agentOperations.agentWork;
  /** Take back the assistants this phone left unfinished as it locked or closed (#1419). */
  removeUnfinishedAgents: (ctx: ClientContext) => Promise<readonly string[]>;
  CryptoError: typeof CryptoError;
};

export type ListedAgent = Awaited<ReturnType<typeof agentOperations.listAgents>>[number];
export type AgentGroup = agentOperations.AgentGroupListing;
export type Claim = agentOperations.Claim;
export type ApprovalStep = agentOperations.ApprovalStep;

/** Where an agent steps differ from sharing ones; the rest are the same words. */
const REFUSED: Record<string, keyof AgentWords> = {
  'not-found': 'refusedNotFound',
  'rate-limited': 'refusedRateLimited',
  'enrollment-state': 'refusedEnrollmentState',
  duplicate: 'refusedDuplicate',
  forbidden: 'refusedForbidden',
  'binding-mismatch': 'refusedBindingMismatch',
};

const STOPPED: Record<string, keyof AgentWords> = {
  'binding-mismatch': 'stoppedBindingMismatch',
  'fingerprint-mismatch': 'stoppedFingerprintMismatch',
  'wrong-recipient': 'stoppedWrongRecipient',
  'region-mismatch': 'stoppedRegionMismatch',
};

/**
 * The agent was approved, but some picks in the owner region weren't
 * made: what went wrong, in the phone's words, and which picks to add again.
 */
export class PartlyDone extends Error {
  readonly agentId: string;
  readonly failed: readonly string[];
  constructor(message: string, agentId: string, failed: readonly string[]) {
    super(message);
    this.name = 'PartlyDone';
    this.agentId = agentId;
    this.failed = failed;
  }
}

/**
 * A change to what an agent may reach went into the person's own record,
 * but the server call after it failed: the record is ahead of the server.
 */
export class RecordAhead extends Error {
  constructor(message: string, cause: unknown) {
    super(message, { cause });
    this.name = 'RecordAhead';
  }
}

/** A short message for a failed agent action, in the phone's words, as the web's `agentMessage`. */
export function agentMessage(words: Words, error: unknown, refusals: Refusals): string {
  const w = words.agents;
  if (error instanceof PartlyDone || error instanceof RecordAhead) return error.message;
  if (error instanceof ApiError && error.code in REFUSED) return w[REFUSED[error.code]!];
  if (error instanceof refusals.CryptoError && error.code in STOPPED)
    return w[STOPPED[error.code]!];
  return sharingMessage(words.sharing, error, refusals);
}

/**
 * The unlock's agent work (`agentOperations.agentWork`), as the web's
 * owner-work note keeps it: what it counted, or how it failed, and whether
 * that was `early`, after the owner work had failed. `unfinished` names the
 * assistants taken back first, as the app locked or closed while adding them.
 */
export type AgentWork = ({ failed: unknown; early?: boolean } | agentOperations.AgentWork) & {
  unfinished?: readonly string[];
};

/**
 * Whether the unlock's agent work may start, as the web's `useAgentWork`:
 * once the owner work `work` has settled, whether it succeeded or not
 * (#1390), and not while it is worked out again after failing. Only when
 * `online`, as a connection that dropped fails the owner work, and would
 * fail this one for the rest of the unlock.
 */
export const agentWorkStarts = (
  online: boolean,
  work: { isFetched: boolean; isFetching: boolean },
) => online && work.isFetched && !work.isFetching;

/**
 * Whether the agent work is to run once more in this unlock, as on the web:
 * it failed after the owner work had, and that has succeeded since, as when
 * a server error that failed them both has passed.
 */
export const agentWorkAgain = (done: AgentWork | undefined, ownerWorkSucceeded: boolean) =>
  ownerWorkSucceeded && done !== undefined && 'failed' in done && done.early === true;

/**
 * What the owner-work card says of the person's agents after the unlock's
 * work, as the web's note: a failure first, then picks off the record, then
 * groups to confirm; nothing when there is nothing to say.
 */
export function agentWorkNote(words: Words, work: AgentWork | undefined, refusals: Refusals) {
  const w = words.agentWork;
  if (work === undefined) return null;
  if ('failed' in work) {
    return filled(w.failed, { message: agentMessage(words, work.failed, refusals) });
  }
  if (work.offRecord > 0) return w.offRecord;
  if (work.toConfirm > 0) return w.toConfirm;
  return null;
}

/** What `PartlyDone` says, with what went wrong first. */
export const partlyDoneText = (words: Words, cause: unknown, refusals: Refusals) =>
  filled(words.agents.partlyDone, { error: agentMessage(words, cause, refusals) });

/** What `RecordAhead` says: `repair` when the folder's row offers to bring the server in line. */
export const recordAheadText = (w: AgentWords, repair: boolean) =>
  repair ? w.recordAheadRepair : w.recordAhead;

/**
 * How long ago `iso` was, as the web's status pills say it: "just now",
 * "5 min", "3 h", "2 d", then the date (`day`).
 */
export function ago(w: AgentWords, iso: string, now: Date, day: (iso: string) => string): string {
  const minutes = Math.floor((now.getTime() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return w.agoNow;
  if (minutes < 60) return filled(w.agoMinutes, { count: String(minutes) });
  if (minutes < 24 * 60) return filled(w.agoHours, { count: String(Math.floor(minutes / 60)) });
  if (minutes < 7 * 24 * 60)
    return filled(w.agoDays, { count: String(Math.floor(minutes / (24 * 60))) });
  return day(iso);
}

const ACCESS_WORDS: Record<Access, keyof AgentWords> = {
  reader: 'accessReader',
  editor: 'accessEditor',
  publisher: 'accessPublisher',
};

/** An access, as the agents screens name it ("Editor + publish"). */
export const agentAccessLabel = (w: AgentWords, access: Access) => w[ACCESS_WORDS[access]];

/** "Space › Folder", or everything shared there for the whole space, for a pick in a sentence or list. */
export const pickPath = (w: AgentWords, pick: { path: readonly string[] }) =>
  pick.path.length === 0 ? w.addEverything : pick.path.join(' › ');

/** A place as the pick form offers it: its path, the whole space marked, and one not shared yet. */
export function placeLabel(
  w: AgentWords,
  place: { folderId: string | null; path: readonly string[]; newShare: boolean },
): string {
  const label = place.path.length === 0 ? w.pickEverything : place.path.join(' › ');
  const named = place.folderId === null ? filled(w.pickWholeSpace, { label }) : label;
  return place.newShare ? filled(w.pickNotShared, { label: named }) : named;
}

/** "the third", for the fingerprint group the person is asked to type. */
export const groupOrdinal = (w: AgentWords, index: number) => {
  const which = GROUP_ORDINALS[index] ?? 'first';
  return w[
    `compareOrdinals${which.charAt(0).toUpperCase()}${which.slice(1)}` as 'compareOrdinalsFirst'
  ];
};

/** What an enrollment that ended says, by its state, or null while it goes on. */
export function endedNote(w: AgentWords, state: string | undefined): string | null {
  if (state === 'expired') return w.compareEndedExpired;
  if (state === 'cancelled') return w.compareEndedCancelled;
  if (state === 'rejected') return w.compareEndedRejected;
  return null;
}

/** What an approval is doing now, for the person to wait for. */
export function approvalStepText(
  w: AgentWords,
  step: ApprovalStep | null,
  picks: readonly { spaceId: string; folderId: string | null; path: readonly string[] }[],
): string | null {
  if (!step) return null;
  const doing =
    step.kind === 'approving'
      ? w.addApproving
      : filled(w.addMakingShare, {
          label: pickPath(
            w,
            picks.find((p) => p.spaceId === step.spaceId && p.folderId === step.folderId) ?? {
              path: [],
            },
          ),
        });
  return filled(w.addKeepOpen, { step: doing });
}

/** The command that starts an enrollment against this server, as the CLI wants it. */
export const enrollCommand = (origin: string) => `wikistow agent enroll --server ${origin}`;

/**
 * The spaces a person can pick in, each named so two can be told apart, as
 * the web's `useSpaceNames`: the ones they own or hold whole by their name,
 * then each space they hold only folders of, by who shared them and those
 * folders' names. Each group goes by name, then ID, as the server lists
 * spaces in no set order and the first is the pick form's default.
 */
export function spaceChoices(
  w: AgentWords,
  separator: string,
  spaces: readonly { id: string; name: string | null }[],
  shared: readonly {
    spaceId: string;
    shareId: string;
    root: string | null;
    by: string | null;
  }[],
): { spaceId: string; name: string }[] {
  const listed = spaces.map((space) => ({
    spaceId: space.id,
    name: space.name ?? w.pickUnreadableSpace,
  }));
  const known = new Set(listed.map((s) => s.spaceId));
  const folders = new Map<string, { by: string | null; roots: string[] }>();
  // By share, so who a space's name says shared it doesn't follow the server's order.
  for (const item of [...shared].sort((a, b) => a.shareId.localeCompare(b.shareId))) {
    if (known.has(item.spaceId)) continue;
    const entry = folders.get(item.spaceId) ?? { by: item.by, roots: [] };
    entry.roots.push(item.root ?? w.pickUnreadableFolder);
    folders.set(item.spaceId, entry);
  }
  const byName = (a: { spaceId: string; name: string }, b: { spaceId: string; name: string }) =>
    a.name.localeCompare(b.name) || a.spaceId.localeCompare(b.spaceId);
  const others = [...folders].map(([spaceId, { by, roots }]) => ({
    spaceId,
    name: filled(w.pickSharedBy, {
      by: by ?? w.pickAnOwner,
      folders: roots.sort((a, b) => a.localeCompare(b)).join(separator),
    }),
  }));
  return [...listed.sort(byName), ...others.sort(byName)];
}

/** `spaceChoices` from the lists as loaded, or as the phone kept them, each name as it shows. */
export const namedSpaces = (
  words: Words,
  spaces: Awaited<ReturnType<PagesLibrary['loadSpaces']>>,
  shared: Awaited<ReturnType<PagesLibrary['sharedWithMe']>>,
): { spaceId: string; name: string }[] =>
  spaceChoices(
    words.agents,
    words.sharing.listSeparator,
    spaces.map((space) => ({ id: space.id, name: openedName(space.metadata) })),
    shared.map((item) => ({
      spaceId: item.share.spaceId,
      shareId: item.share.shareId,
      root: openedName(item.root),
      by: item.sharedBy?.label ?? null,
    })),
  ).map((option) => ({ ...option, name: shown(option.name) }));
