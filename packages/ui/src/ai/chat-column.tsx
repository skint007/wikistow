import type { PageId, SpaceId } from '@wikistow/client';
import { useQuery } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { i18n, useT } from '../i18n';
import { chatStore, useChatStore } from './chat';
import { ChatMerges, useMergeOpen } from './chat-merge';
import { ChatPanel } from './chat-panel';
import { aiStatusQuery } from './session';
import { useNeedsConnection } from '../shell/availability';
import { useMedia } from '../lib/use-media';

/** Wide enough for the chat beside the page, rather than over it. */
const WIDE = '(min-width: 1200px)';

/** Whether the screen is wide enough for the chat beside the page. */
export const useWide = () => useMedia(WIDE);

/** Whether the chat takes a column beside the page now. */
export function useChatColumn(): boolean {
  const { open } = useChatStore();
  return useWide() && open;
}

/**
 * The chat while it's open: a column beside the page on wide screens, else
 * a sheet over it. Its Merge… stays put while the chat closes or moves.
 */
export function ChatColumn() {
  const { open } = useChatStore();
  const wide = useWide();
  const merging = useMergeOpen();
  // A sheet, a modal too, would open over Merge…: one not up yet waits for it to close.
  const [sheetUp, setSheetUp] = useState(false);
  const sheet = open && !wide && (!merging || sheetUp);
  if (sheet !== sheetUp) setSheetUp(sheet);
  return (
    <>
      <ChatShown open={open && (wide || sheet)} wide={wide} />
      <ChatMerges />
    </>
  );
}

function ChatShown({ open, wide }: { open: boolean; wide: boolean }) {
  const { t } = useT('settings');
  if (!open) return null;
  const close = () => chatStore.setOpen(false);
  if (wide) return <ChatPanel onClose={close} />;
  return (
    <Dialog open onOpenChange={(next) => !next && close()}>
      <DialogContent side="right" className="h-full p-0" showCloseButton={false}>
        <DialogTitle className="sr-only">{t('chat.title')}</DialogTitle>
        <ChatPanel onClose={close} />
      </DialogContent>
    </Dialog>
  );
}

/** Opens and closes the chat, when the server has AI. */
export function AssistantButton() {
  const { t } = useT('settings');
  const { data } = useQuery(aiStatusQuery);
  const { open } = useChatStore();
  const needs = useNeedsConnection();
  if (!data?.enabled) return null;
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-pressed={open}
      // Offline it still closes.
      {...(open
        ? { onClick: () => chatStore.setOpen(false) }
        : needs.click(() => chatStore.setOpen(true)))}
    >
      <Sparkles strokeWidth={1.75} /> <span className="max-[899px]:sr-only">{t('chat.title')}</span>
    </Button>
  );
}

/** Offer the page on screen to the chat while it's shown. It goes only if the person includes it. */
export function useChatPage(spaceId: SpaceId, pageId: PageId, title: string | null) {
  useEffect(() => {
    chatStore.setPage({ spaceId, pageId, title: title ?? i18n.t('chat.untitled') });
    return () => {
      if (chatStore.get().page?.pageId === pageId) chatStore.setPage(null);
    };
  }, [spaceId, pageId, title]);
}
