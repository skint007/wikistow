// Merge… on its own, with no editor (#1274): the web's merge view for an
// assistant's approved edit that overlaps the draft saved since, as the
// web's chat opens it (`packages/ui/src/ai/chat-merge.tsx`). The app saves
// what the person settles as the assistant's, and closes the page.
import { useT } from '@/i18n/i18n';
import { MergeView } from '@/page/merge/merge-view';
import { pageMerge } from '@wikistow/client';
import { useEffect, useState } from 'react';
import { imageUrl, send, type ToEditor } from './bridge';

/** How often typing is said to the app: often enough for any idle lock it has. */
const ACTIVITY_EVERY_MS = 10_000;

export type MergeOnlyMessage = Extract<ToEditor, { type: 'mergeOnly' }>;

export function MergeOnly({ message }: { message: MergeOnlyMessage }) {
  const { t } = useT('editor');
  // Made once, from the three versions the app read: none of it changes here.
  const [merge] = useState<pageMerge.Merge | null>(() => {
    try {
      return pageMerge.mergePayloads(message.base, message.yours, message.theirs);
    } catch {
      return null;
    }
  });
  useEffect(() => {
    if (!merge) send({ type: 'mergeCancelled', why: 'failed' });
  }, [merge]);
  // Typing in an Edit… box is someone using the app, which locks when idle: said now and then.
  useEffect(() => {
    let last = 0;
    const typed = () => {
      const now = Date.now();
      if (now - last < ACTIVITY_EVERY_MS) return;
      last = now;
      send({ type: 'activity' });
    };
    document.addEventListener('input', typed, true);
    document.addEventListener('keydown', typed, true);
    return () => {
      document.removeEventListener('input', typed, true);
      document.removeEventListener('keydown', typed, true);
    };
  }, []);
  if (!merge) return null;
  return (
    <main aria-label={t('draft.merge')} className="bg-background p-4 text-foreground">
      <MergeView
        merge={merge}
        theirs={message.who}
        yours={{ kind: 'assistant', name: message.assistant }}
        pictures={{ url: (ref) => imageUrl(ref.id), attachments: message.attachments }}
        onCancel={() => send({ type: 'mergeCancelled', why: null })}
        onSave={(payload) => {
          // Both versions' files together may be more than one may list,
          // and the merge view can't take a file out: it can't be saved here.
          if (payload.attachments.length > message.maxFiles) {
            send({ type: 'mergeRefused', why: 'tooMany' });
            return;
          }
          send({ type: 'merged', payload });
        }}
      />
    </main>
  );
}
