import { CryptoError } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { i18n } from '../i18n';
import { sharingMessage } from '../sharing/messages';

// Where agent steps differ from sharing ones. The rest are the same words.
// Each code's text is in the `settings` catalog, under `agents.refused` and
// `agents.stopped`.
const REFUSED = new Set<ApiError['code']>([
  'not-found',
  'rate-limited',
  'enrollment-state',
  'duplicate',
  'forbidden',
  'binding-mismatch',
]);

const STOPPED = new Set<CryptoError['code']>([
  'binding-mismatch',
  'fingerprint-mismatch',
  'wrong-recipient',
  'region-mismatch',
]);

/** A short message for a failed agent action, in this app's own words, in the language shown. */
export function agentMessage(error: unknown): string {
  if (error instanceof PartlyDone || error instanceof RecordAhead) return error.message;
  // The keys are made from codes, which the catalog's types can't follow.
  if (error instanceof ApiError && REFUSED.has(error.code))
    return i18n.t(`agents.refused.${error.code}` as 'agents.refused.not-found');
  if (error instanceof CryptoError && STOPPED.has(error.code))
    return i18n.t(`agents.stopped.${error.code}` as 'agents.stopped.binding-mismatch');
  return sharingMessage(error);
}

/**
 * The agent was approved, but some picks in the owner region weren't made:
 * what went wrong, in this app's words, and which picks to add again.
 */
export class PartlyDone extends Error {
  readonly agentId: string;
  readonly failed: readonly string[];

  constructor(agentId: string, failed: readonly string[], cause: unknown) {
    super(i18n.t('agents.partlyDone', { count: failed.length, error: agentMessage(cause) }));
    this.name = 'PartlyDone';
    this.agentId = agentId;
    this.failed = failed;
  }
}

/**
 * A change to what an agent may reach went into the person's own record,
 * but the server call after it failed: the record is ahead of the server.
 * `repair` says the folder's row offers to bring the server in line.
 */
export class RecordAhead extends Error {
  constructor(repair: boolean, cause: unknown) {
    super(repair ? i18n.t('agents.recordAheadRepair') : i18n.t('agents.recordAhead'), { cause });
    this.name = 'RecordAhead';
  }
}
