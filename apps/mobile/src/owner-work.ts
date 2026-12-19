// Owner work on the phone (#1262), as the web's sharing dialogs decide it
// (`packages/ui/src/sharing`): Give access, Add again, Rotate keys, renewing
// keys after a transfer, finishing a rotation, and confirming who added you.
// The rules are the client's (`ownerWorkOperations.pendingOwnerWork`,
// `rotatedShareOperations`, `ownerOperations`); this says them in the
// phone's words. Types only from the client library: its calls come from
// `library.owner`, loaded once libsodium is ready (`device.ts`).
import type {
  FollowedEntry,
  followOperations,
  groupOperations,
  ownerOperations,
  ownerWorkOperations,
  rotatedShareOperations,
  sharingOperations,
} from '@wikistow/client';
import { followKey } from '@wikistow/client/sharing-model';
import type { Tree } from './pages';
import { named, shareNameById } from './sharing';
import { filled, type Words } from './words';

type OwnerWords = Words['ownerWork'];

/** The client library's owner calls, once libsodium is ready (`device.ts`). */
export type OwnerLibrary = {
  pendingOwnerWork: typeof ownerWorkOperations.pendingOwnerWork;
  loadWaiting: typeof groupOperations.loadWaiting;
  planGiveAccess: typeof groupOperations.planGiveAccess;
  replacedKeys: typeof rotatedShareOperations.replacedKeys;
  planRekey: typeof rotatedShareOperations.planRekey;
  applyRekey: typeof rotatedShareOperations.applyRekey;
  planFinishing: typeof rotatedShareOperations.planFinishing;
  applyWithTicks: typeof rotatedShareOperations.applyWithTicks;
  removalPending: typeof ownerOperations.removalPending;
  transferPending: typeof ownerOperations.transferPending;
  planTransferRenewal: typeof ownerOperations.planTransferRenewal;
  finishTransfer: typeof ownerOperations.finishTransfer;
  confirmOwner: typeof ownerOperations.confirmOwner;
  followsOf: typeof followOperations.followsOf;
};

/** One kind of work a space waits on (`ownerWorkOperations.Work`), in the phone's words. */
export const workWords = (words: OwnerWords, work: ownerWorkOperations.Work): string =>
  ({
    'confirm-owner': words.workConfirmOwner,
    'finish-removal': words.workFinishRemoval,
    'renew-keys': words.workRenewKeys,
    'rotate-for-agents': words.workRotateForAgents,
    'give-access': words.workGiveAccess,
    'add-again': words.workAddAgain,
  })[work];

/** What a space waits on, as the web's note lists it after its name: ": a, b." */
export const workList = (words: OwnerWords, work: readonly ownerWorkOperations.Work[]) =>
  filled(words.workList, { work: work.map((w) => workWords(words, w)).join(words.separator) });

/**
 * One share someone waits in, as Give access lists it: the folder and the
 * access they get, saying where they hold only a reader's keys so far.
 */
export function waitingShareLine(
  words: Words,
  tree: Tree | undefined,
  share: groupOperations.Waiting['shares'][number],
  access: string,
): string {
  const folder = named(shareNameById(words.sharing, tree, share.shareId));
  return filled(
    share.holds?.role === 'reader' && share.role === 'editor'
      ? words.ownerWork.shareReaderKeys
      : words.ownerWork.share,
    { folder, access },
  );
}

/**
 * A finishing plan named by its space and folder, as the web's `labelled`:
 * a label, which is isolated as a whole where it is shown (`named`).
 */
export const finishingLabel = (words: OwnerWords, space: string, folder: string) =>
  filled(words.where, { space, folder });

/** The rotations a finish sends, in turn, with the members ticked in each. */
export type FinishingPlans = readonly rotatedShareOperations.Finishing[];

/** Every rotation of a finish, across its spaces, in the order they're sent. */
export const finishingRotations = (
  finishing: FinishingPlans,
): sharingOperations.PlannedRotation[] => finishing.flatMap(({ rotations }) => rotations);

/**
 * Which follow the notice shows next: one asked for again, else the first
 * nobody has seen that wasn't put away in this session.
 */
export const nextFollow = (
  follows: readonly FollowedEntry[] | undefined,
  again: string | null,
  closed: ReadonlySet<string>,
): FollowedEntry | null =>
  follows?.find((entry) => entry.from.identity.id === again) ??
  follows?.find((entry) => !entry.seen && !closed.has(followKey(entry))) ??
  null;

/** A name set apart in a sentence (`isolated`), cut to `max` characters inside its marks. */
export function shortName(name: string, max = 40): string {
  const chars = Array.from(name);
  const isolated = chars[0] === '\u2068' && chars.at(-1) === '\u2069';
  const inner = isolated ? chars.slice(1, -1) : chars;
  if (inner.length <= max) return name;
  const cut = `${inner.slice(0, max).join('')}…`;
  return isolated ? `\u2068${cut}\u2069` : cut;
}
