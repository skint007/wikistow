/** What the agents pages offer, from the person's access and record. The rules are the client's (`agent-model`), which the phone shares; this adds what says them in the language shown. */
import { pinLabel, type ContactsPayloads } from '@wikistow/client';
import type { AgentPerson } from '@wikistow/client/agent-model';
import { day } from '../lib/format';
import { i18n } from '../i18n';

export {
  accessIn,
  accessUpTo,
  ancestorsOf,
  checkAgentName,
  checkGroup,
  enrollmentPoll,
  fingerprintGroups,
  GROUP_ORDINALS,
  lesserAccess,
  listedAgents,
  lookupCodeInput,
  MAX_AGENT_NAME,
  picksOffRecord,
  placesIn,
  recordedAccess,
  recordedShares,
  sharesItHeld,
  withPick,
  type AgentPerson,
  type NameCheck,
  type OffRecord,
  type Place,
  type Unpickable,
} from '@wikistow/client/agent-model';

/**
 * How long ago `iso` was, as the status pills say it: "just now", "5 min",
 * "3 h", "2 d", then the date, in the language shown.
 */
export function ago(iso: string, now: Date): string {
  const minutes = Math.floor((now.getTime() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return i18n.t('agents.ago.now', { ns: 'settings' });
  if (minutes < 60) return i18n.t('agents.ago.minutes', { ns: 'settings', count: minutes });
  if (minutes < 24 * 60)
    return i18n.t('agents.ago.hours', { ns: 'settings', count: Math.floor(minutes / 60) });
  if (minutes < 7 * 24 * 60)
    return i18n.t('agents.ago.days', { ns: 'settings', count: Math.floor(minutes / (24 * 60)) });
  return day(iso);
}

/**
 * Whom an agent the server names works for, as this app names them
 * (protocol section 9.5): the label this person pinned for `personId`,
 * which the server can't change, where there is one; otherwise the
 * server's own name for them (`serverName`), marked `served`, or null.
 */
export function agentPersonName(
  ctx: { contacts: { book: { payloads: ContactsPayloads } } },
  personId: string | null,
  serverName: string | null,
): AgentPerson | null {
  const { shared, private: own } = ctx.contacts.book.payloads;
  const pin = personId === null ? null : shared.contacts.find((c) => c.identity.id === personId);
  const label = pin && pinLabel(pin, own.labels)?.name;
  if (label) return { name: label, served: false };
  return serverName === null ? null : { name: serverName, served: true };
}
