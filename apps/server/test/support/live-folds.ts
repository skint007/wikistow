// What the live-folds tests join a session and save beside it with.
import { pageOperations as pages } from '@wikistow/client';
import {
  changeText,
  joinLive,
  type LiveParticipant,
  participantPorts,
  type ParticipantPorts,
} from '@wikistow/client/live';
import { draftOf } from './content.ts';
import { losingLeave } from './live.ts';
import { open, type Page } from './live-server.ts';
import type { Person } from './sharing.ts';

/** Saves held back until `release`, so a save from outside lands first. */
export function gate() {
  let release = () => {};
  const open = new Promise<void>((resolve) => (release = resolve));
  return { open, release };
}

export async function join(
  person: Person,
  page: Page,
  {
    held,
    landed,
    ctx = person.ctx,
    leaves = false,
    ports: change = () => {},
  }: {
    held?: Promise<void>;
    landed?: () => void;
    ctx?: Person['ctx'];
    /** Whether its leave reaches the server. */
    leaves?: boolean;
    /** A change to its ports, made before it joins. */
    ports?: (ports: ParticipantPorts) => void;
  } = {},
) {
  const draft = await draftOf(person.ctx, page);
  const send = person.browser.fetch;
  const ports = participantPorts(ctx, page, () => draft.region, {
    live: { fetch: leaves ? send : losingLeave(send) },
  });
  if (held || landed) {
    const save = ports.saveDraft.bind(ports);
    ports.saveDraft = async (input) => {
      await held;
      const result = await save(input);
      landed?.();
      return result;
    };
  }
  change(ports);
  const joined = await joinLive(ports, draft);
  if (!('start' in joined)) throw new Error(`not joined: ${JSON.stringify(joined)}`);
  joined.start();
  open.push(joined);
  return joined;
}

/**
 * Join as the page does where its editor shows the draft head, `waiting` to
 * be bound (`lacks`), as an editor that can be bound or, with typing of its
 * own, can't. `heard` has each time it was asked and each save, in order:
 * what it was bound to, and the draft head as it was then.
 */
export async function joinWaiting(
  person: Person,
  page: Page,
  {
    typed = false,
    puts,
    ctx = person.ctx,
    ports: change = () => {},
  }: {
    typed?: boolean;
    /** What the editor puts into the document as it is bound, as a change waiting on the device. */
    puts?: (joined: LiveParticipant) => void;
    ctx?: Person['ctx'];
    /** A change to its ports, made before it joins. */
    ports?: (ports: ParticipantPorts) => void;
  } = {},
) {
  const shown = await draftOf(person.ctx, page);
  const heard: {
    kind: 'bind' | 'save';
    last?: boolean;
    body: string;
    head: string;
    /** What the save holds. */
    saved?: string;
  }[] = [];
  const ports = participantPorts(ctx, page, () => shown.region, {
    live: { fetch: person.browser.fetch },
  });
  const save = ports.saveDraft.bind(ports);
  let joined: LiveParticipant;
  const now = () => ({ body: body(joined), head: joined.status().head ?? '' });
  ports.saveDraft = async (input) => {
    heard.push({ kind: 'save', ...now(), saved: input.payload.markdown });
    return save(input);
  };
  change(ports);
  const made = await joinLive(ports, shown);
  if (!('start' in made)) throw new Error(`not joined: ${JSON.stringify(made)}`);
  joined = made;
  open.push(joined);
  const lacks = joined.lacks(shown);
  joined.start(
    lacks
      ? {
          draft: shown.revisionId,
          bind(last) {
            heard.push({ kind: 'bind', last, ...now() });
            if (!typed) {
              puts?.(joined);
              return true;
            }
            if (last) joined.close();
            return false;
          },
        }
      : undefined,
  );
  return { joined, shown, lacks, heard };
}

export const body = (participant: LiveParticipant) => participant.document.text('body').toJSON();

/** A payload's size as a version's limit counts it: its JSON, in UTF-8 bytes. */
export const size = (payload: object) => new TextEncoder().encode(JSON.stringify(payload)).length;

export const setBody = (participant: LiveParticipant, text: string) =>
  participant.edit((document) => changeText(document.text('body'), text));

/** A save from outside the session, as the CLI or an agent makes one: on the head, as it is. */
export async function saveOutside(person: Person, page: Page, markdown: (now: string) => string) {
  const head = await draftOf(person.ctx, page);
  const written = await pages.saveDraft(person.ctx, {
    page,
    basedOn: head.revisionId,
    payload: { ...head.payload, markdown: markdown(head.payload.markdown) },
  });
  return written.revisionId;
}
