// Notes of a live session (ADR 0015 decision 8): a draft saved from
// outside while people edited was folded in, and the parts of it that
// overlapped theirs wait for Review. Names come from the pinned labels and
// the agent directory, never from anything sent in the session.
import {
  commentOperations,
  isAgentId,
  type ClientContext,
  type IdentityId,
  type pageMerge,
} from '@wikistow/client';
import type { LiveNote, OpenedNote } from '@wikistow/client/live';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { agentPersonName } from '../../agents/model';
import { peopleQuery } from '../../sharing/people';
import { PLAIN } from '../../vault/store';
import type { DraftSession } from '../draft-session';
import type { Theirs } from '../merge/merge-model';
import type { TFunction } from 'i18next';
import { useT } from '../../i18n';

/**
 * Who wrote a note's draft: the person, their agent, someone named (a
 * person, or a person's agent), an agent nobody here can name, or someone.
 */
export type NoteBy =
  | { kind: 'you' }
  | { kind: 'yourAgent' }
  | { kind: 'person'; name: string }
  | { kind: 'agentOf'; name: string }
  | { kind: 'agent' }
  | { kind: 'someone' };

/** `by` as a note names it. */
export const whoText = (t: TFunction<'editor'>, by: NoteBy) =>
  by.kind === 'person'
    ? by.name
    : by.kind === 'agentOf'
      ? t('live.who.agentOf', { name: by.name })
      : t(`live.who.${by.kind}`);

/** How a note names who wrote its draft: a person, or a person's agent. */
export function useNoteNames(
  ctx: ClientContext,
  notes: readonly LiveNote[],
): (note: LiveNote) => NoteBy {
  const ids = [...new Set(notes.flatMap((note) => (note.by ? [note.by] : [])))];
  const agentIds = ids.filter(isAgentId);
  const { data: agents } = useQuery({
    queryKey: [PLAIN, 'live-note-agents', ...agentIds],
    queryFn: () => commentOperations.agentAuthors(ctx, agentIds),
    enabled: agentIds.length > 0,
  });
  const personIds = [
    ...ids.filter((id) => !isAgentId(id)),
    ...[...(agents?.values() ?? [])].flatMap((agent) => (agent.personId ? [agent.personId] : [])),
  ];
  const { data: people } = useQuery({
    ...peopleQuery(ctx, personIds),
    enabled: personIds.length > 0,
  });
  const personName = (id: IdentityId) => {
    const person = people?.get(id);
    return person && !person.nameless ? person.name : null;
  };
  return (note) => {
    if (!note.by) return { kind: 'someone' };
    if (!isAgentId(note.by)) {
      if (note.by === ctx.identity.public.id) return { kind: 'you' };
      const name = personName(note.by);
      return name === null ? { kind: 'someone' } : { kind: 'person', name };
    }
    const agent = agents?.get(note.by);
    const owner = agent?.personId ?? null;
    if (owner === ctx.identity.public.id) return { kind: 'yourAgent' };
    const person = agentPersonName(ctx, owner, owner ? personName(owner) : null);
    return person ? { kind: 'agentOf', name: person.name } : { kind: 'agent' };
  };
}

/** What a note says, in this app's words. */
export function noteText(t: TFunction<'editor'>, note: LiveNote, by: NoteBy): string {
  const count = note.parts.length;
  const who = whoText(t, by);
  if (note.carried) {
    return by.kind === 'you'
      ? t('live.notes.carriedYou', { count })
      : t('live.notes.carried', { count, who });
  }
  return t('live.notes.outside', { count, who });
}

/** The notes waiting for review, each with **Review** and **Dismiss**. */
export function LiveNotes({
  ctx,
  notes,
  busy,
  onReview,
  onDismiss,
}: {
  ctx: ClientContext;
  notes: readonly LiveNote[];
  /** The note whose Review is opening, if any. */
  busy: string | null;
  onReview: (note: LiveNote, by: NoteBy) => void;
  onDismiss: (note: LiveNote) => void;
}) {
  const { t } = useT('editor');
  const nameOf = useNoteNames(ctx, notes);
  if (notes.length === 0) return null;
  return (
    <ul aria-label={t('live.notes.label')} className="grid gap-2">
      {notes.map((note) => (
        <li
          key={note.revision}
          role="note"
          className="flex flex-wrap items-center gap-2 rounded-control bg-muted px-3 py-2 text-sm"
        >
          <p className="min-w-0 flex-1">{noteText(t, note, nameOf(note))}</p>
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={busy === note.revision}
              onClick={() => onReview(note, nameOf(note))}
            >
              {t('live.notes.review')}
            </Button>
            <Button size="sm" variant="outline" onClick={() => onDismiss(note)}>
              {t('live.notes.dismiss')}
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}

type Reviewing =
  | { status: 'opening'; revision: string }
  | { status: 'ready'; opened: OpenedNote; merge: pageMerge.Merge; theirs: Theirs }
  | { status: 'message'; text: ReviewMessage };

/** What Review can say instead of opening: `live.notes.*` keys. */
export type ReviewMessage = 'cantReview' | 'noOverlap' | 'cantOpen' | 'changedMeanwhile';

/**
 * Review of a note, from **Review** to the merge view and back (ADR 0015
 * decision 8): opened afresh each time, so it shows the document as it is
 * now; what the fold took, or someone settled since, isn't offered.
 */
export function useReviewing(session: DraftSession) {
  const { t } = useT('editor');
  const [state, setState] = useState<Reviewing | null>(null);
  const opening = useRef(0);
  const start = useCallback(
    (note: LiveNote, by: NoteBy) => {
      const mine = ++opening.current;
      setState({ status: 'opening', revision: note.revision });
      void session.openNote(note.revision).then(
        (opened) => {
          if (opening.current !== mine) return;
          const merge = opened && session.reviewMerge(opened);
          if (!opened || !merge) {
            return setState({ status: 'message', text: 'cantReview' });
          }
          if (merge.overlaps.length === 0) {
            // Nothing of it overlaps the page any more: the note has done its job.
            session.dismissNote(note.revision);
            return setState({
              status: 'message',
              text: 'noOverlap',
            });
          }
          // "Your agent" reads mid-sentence as "your agent's changes".
          const name = by.kind === 'yourAgent' ? t('live.who.yourAgentInline') : whoText(t, by);
          // A note names who wrote its draft only when it isn't carried: one
          // carried names who kept it, so the draft's own signer is unnamed here.
          const theirs: Theirs =
            note.carried && opened.by !== note.by
              ? { kind: 'unknown' }
              : by.kind === 'you'
                ? { kind: 'self' }
                : { kind: 'person', name };
          setState({ status: 'ready', opened, merge, theirs });
        },
        () => {
          if (opening.current === mine) {
            setState({ status: 'message', text: 'cantOpen' });
          }
        },
      );
    },
    [session, t],
  );
  const cancel = useCallback(() => {
    opening.current++;
    setState(null);
  }, []);
  const apply = useCallback(
    (merge: pageMerge.Merge, choices: Readonly<Record<string, pageMerge.Choice>>) => {
      if (state?.status !== 'ready') return;
      opening.current++;
      setState(
        session.applyReview(state.opened, merge, choices)
          ? null
          : { status: 'message', text: 'changedMeanwhile' },
      );
    },
    [session, state],
  );
  return { state, start, cancel, apply };
}
