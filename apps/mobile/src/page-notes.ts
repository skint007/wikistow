// What a page says above its body, as the web's page says it (`$pageId.tsx`):
// its pills, Published and Draft, the switch between them; who edited its
// draft, when an agent did; that it moved; and that a change of this
// person's waits on this phone. Pure, so Node's tests run it.
import type { ClientContext, queueOperations } from '@wikistow/client';
import {
  pageView,
  type PageHeads,
  type PillOf,
  type PillWord,
  type View,
  type Viewer,
} from '@wikistow/client/page-view';
import { publishFailedText } from './publishing';
import { filled, type Words } from './words';

export type Pill = PillOf<string>;

export type PageNotes = {
  /** The page's pills, as the web's: the current version's, and the other one's to switch to. */
  pills: Pill[];
  /** The view shown. */
  view: View;
  /** "Draft edited by …", said only of an agent's edit, which only the server says. */
  agent: { text: string; at: string } | null;
  /** "This page moved to …", once opened at an address a move took it from. */
  moved: string | null;
  /** "Changed on this device", where the publication shows while a change of this person's waits on this phone. */
  changedHere: string | null;
  /**
   * "Publish waits to be sent", with Cancel, while a Publish waits on this
   * phone; "What you ticked waits to be sent" for one ticks queued, which
   * the publication offers no Cancel for (#1251, #1385).
   */
  publishWaits: string | null;
  /**
   * That a change of this phone's to the page stopped and waits for the
   * person to choose, and why, with the way to the choice (#1728).
   */
  needsChoice: { said: string; why: string } | null;
  /** Why a Publish of this phone's stopped, with Discard, until the person dismisses it. */
  publishFailed: string | null;
};

/** A pill's words in the phone's (`pageView.*`), `publishedV` with its number. */
export const pillWords =
  (words: Words) =>
  (word: PillWord, n: number): string =>
    filled(words.pageView[word], { n: String(n) });

/**
 * What the page says. `view` is the one opened; `agentEdit` the server's
 * claim that an agent saved the draft since the latest publication, which
 * nothing signed backs: so the agent is named only by this person's own
 * name for it (their contacts record, which the server can't change), and
 * any other as "an agent", as the web's pill names it (`AgentName`, `told`).
 */
export function pageNotes({
  ctx,
  agentLabelName,
  words,
  viewer,
  heads,
  view,
  lastPublished,
  agentEdit,
  waiting,
  publishWaiting = false,
  tickedWaiting = false,
  publishFailed = null,
  stopped = null,
  moved,
  name,
}: {
  ctx: Pick<ClientContext, 'contacts'>;
  /** This person's own name for one of their agents (`agentLabelName`), or null. */
  agentLabelName: (
    agentId: string,
    agents: ClientContext['contacts']['book']['payloads']['shared']['agents'],
  ) => string | null;
  words: Words;
  viewer: Viewer;
  heads: PageHeads;
  view: View;
  lastPublished: string | null;
  agentEdit: { agentId: string; at: string } | null;
  /** A change of this person's waits on this phone. */
  waiting: boolean;
  /** A Publish of this person's waits on this phone, not failed. */
  publishWaiting?: boolean;
  /** That Publish is one the person's ticks queued, with their draft (`ticksOnly`, #1251). */
  tickedWaiting?: boolean;
  /** Why a Publish of this person's on this phone stopped, if one did. */
  publishFailed?: queueOperations.QueueFailure | null;
  /** Why another change of this person's to the page stopped (`changeRows`), if one did. */
  stopped?: string | null;
  /** Opened where a move took it (`moved`), in the space named so, or null if it has no name to say. */
  moved: { space: string | null } | null;
  /** A name as the page shows it: control characters shown, and isolated in the sentence. */
  name: (text: string) => string;
}): PageNotes {
  const model = pageView({
    viewer,
    heads,
    requested: { view },
    lastPublished,
    say: pillWords(words),
  });
  const pills = model.found ? model.pills : [];
  const editor = viewer.role !== 'reader';
  const own = agentEdit
    ? agentLabelName(agentEdit.agentId, ctx.contacts.book.payloads.shared.agents)
    : null;
  return {
    pills,
    view: model.found ? model.view : view,
    // Editors only: the server tells readers of no draft.
    agent:
      editor && agentEdit
        ? {
            text: filled(words.pageView.draftEditedBy, {
              agent: own !== null ? name(own) : words.pageView.anAgent,
            }),
            at: agentEdit.at,
          }
        : null,
    moved: moved
      ? moved.space
        ? filled(words.pageView.movedTo, { name: name(moved.space) })
        : words.pageView.movedToOther
      : null,
    changedHere:
      editor && waiting && stopped === null && model.found && model.view === 'published'
        ? words.pageView.changedHere
        : null,
    publishWaits:
      editor && publishWaiting
        ? tickedWaiting
          ? words.reading.tickedWaits
          : words.pagePublish.publishWaits
        : null,
    needsChoice: editor && stopped !== null ? { said: words.edit.needsChoice, why: stopped } : null,
    publishFailed: editor && publishFailed ? publishFailedText(words, publishFailed) : null,
  };
}
