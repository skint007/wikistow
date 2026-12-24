// What the live-participant tests join a session and read it with.
import { pageOperations as pages } from '@wikistow/client';
import {
  changeText,
  joinLive,
  LIVE_NAMESPACE,
  type LiveParticipant,
  participantPorts,
  type ParticipantPorts,
} from '@wikistow/client/live';
import { liveRoutes, type PageId, type RevisionId } from '@wikistow/contracts';
import { draftOf } from './content.ts';
import { open, type Page } from './live-server.ts';
import type { Person } from './sharing.ts';

export function portsOf(person: Person, page: Page, draft: Awaited<ReturnType<typeof draftOf>>) {
  return participantPorts(person.ctx, page, () => draft.region, {
    live: { fetch: person.browser.fetch },
  });
}

export async function join(
  person: Person,
  page: Page,
  change: (ports: ParticipantPorts) => void = () => {},
) {
  const draft = await draftOf(person.ctx, page);
  const ports = portsOf(person, page, draft);
  change(ports);
  const joined = await joinLive(ports, draft);
  if (!('start' in joined)) throw new Error(`not joined: ${JSON.stringify(joined)}`);
  joined.start();
  open.push(joined);
  return joined;
}

export const body = (participant: LiveParticipant) => participant.document.text('body').toJSON();

export const type = (participant: LiveParticipant, text: string) =>
  participant.edit((document) => {
    const now = document.text('body').toJSON();
    changeText(document.text('body'), now + text);
  });

/** Who the draft head's `wikistow.live` says edited it. */
export async function withOf(person: Person, page: Page) {
  const head = await draftOf(person.ctx, page);
  const live = head.payload.extensions[LIVE_NAMESPACE] as { with?: string[] } | undefined;
  return [...(live?.with ?? [])].sort();
}

/** Publish `draftHead` as `person`, only while it is the draft head. */
export const publishAs = (person: Person, page: Page) => async (draftHead: RevisionId) => {
  const { heads } = await pages.loadPage(person.ctx, page.pageId);
  return pages.publishPage(person.ctx, page, {
    expected: { draftHead, publishedHead: heads.publishedHead },
  });
};

export const liveOf = (person: Person, pageId: PageId) =>
  person.ctx.api.call(liveRoutes.getLive, { params: { pageId } });
