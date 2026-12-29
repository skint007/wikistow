import type { AiMessage } from '@wikistow/client';
import { Link, useLocation } from '@tanstack/react-router';
import { Copy, Puzzle } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Trans } from 'react-i18next';
import { Name } from '@/components/name';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { chatStore, useChatStore } from '../ai/chat';
import { useWide } from '../ai/chat-column';
import { toolResults } from '../ai/chat-model';
import { aiFailureOf } from '../ai/failure';
import { StatusFailed, useProviderShown } from '../ai/provider-shown';
import { ChatComposer, ToolCallLine } from '../ai/chat-composer';
import { NO_LINKS, ReplyText } from '../ai/reply-text';
import { errorMessage } from '../errors';
import { useT } from '../i18n';
import { openWorkshop } from './drafts';
import type { WorkshopChat } from './workshop-chat';
import { ErrorLine } from '@/components/use-action';

/** Where a workshop's conversation goes. */
function WorkshopWhere({ host }: { host: string }) {
  const { t } = useT('plugins');
  return (
    <p className="text-sm wrap-anywhere text-muted-foreground">
      <Trans
        t={t}
        i18nKey="workshop.disclosure"
        components={{ 1: <strong className="text-foreground">{host}</strong> }}
      />
    </p>
  );
}

/** Where a workshop's conversation goes, and what is kept of it, for anyone about to send one. */
export function WorkshopDisclosure({ host }: { host: string }) {
  const { t } = useT('plugins');
  return (
    <div className="grid gap-1.5 text-sm text-muted-foreground">
      <WorkshopWhere host={host} />
      <p>{t('workshop.disclosureKept')}</p>
    </div>
  );
}

/**
 * The workshop's conversation, in the assistant's panel: the model's words
 * and what its tools did. The page on screen can be copied into the
 * preview, and only that copy is shared.
 */
export function WorkshopConversation({
  chat,
  provider,
}: {
  chat: WorkshopChat;
  provider: { host: string; model: string };
}) {
  const { t } = useT('plugins');
  const { t: settings } = useT('settings');
  const { session } = chat;
  const subscribe = useCallback((listener: () => void) => session.subscribe(listener), [session]);
  const ai = useSyncExternalStore(subscribe, session.state);
  const turns = useSyncExternalStore(chat.subscribe, chat.turns);
  const keeping = useSyncExternalStore(chat.subscribe, chat.keeping);
  const [clearing, setClearing] = useState(false);
  const { copy } = useSyncExternalStore(chat.workshop.subscribe, chat.workshop.state);
  const onWorkshop = useLocation({ select: (location) => location.pathname === '/workshop' });
  // Below the column's width the conversation is a sheet over the preview: this closes it.
  const sheet = !useWide();
  const end = useRef<HTMLDivElement>(null);
  const { held, changed } = useProviderShown(ai.failure, provider.host);
  // Braces: Chromium's scrollIntoView now answers a promise, which isn't a cleanup.
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [ai.messages]);
  const results = toolResults(ai.messages);
  let turn = 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-2.5 text-xs text-muted-foreground">
        <span>
          <Puzzle className="mr-1 inline size-3.5" strokeWidth={1.75} />
          <strong className="text-foreground">{t('workshop.title')}</strong>
        </span>
        <span className="wrap-anywhere">
          {t('workshop.provider', { model: provider.model, host: provider.host })}
        </span>
        <span className="ml-auto flex gap-3">
          {(!onWorkshop || sheet) && (
            <Link
              to="/workshop"
              onClick={() => sheet && chatStore.setOpen(false)}
              className="font-bold text-primary hover:underline"
            >
              {t('workshop.openPreview')}
            </Link>
          )}
          {(ai.messages.length > 0 ||
            keeping.status === 'unreadable' ||
            keeping.status === 'stale') && (
            <button
              type="button"
              onClick={() => setClearing(true)}
              className="font-bold text-primary hover:underline"
            >
              {t('workshop.clear')}
            </button>
          )}
          <button
            type="button"
            onClick={() => chatStore.end()}
            className="font-bold text-primary hover:underline"
          >
            {t('workshop.end')}
          </button>
        </span>
      </div>
      <ClearConversation chat={chat} open={clearing} onClose={() => setClearing(false)} />
      <div className="grid min-h-0 flex-1 content-start gap-3 overflow-y-auto px-4 py-3">
        {copy && (
          <p role="note" className="rounded-control border p-3 text-sm">
            <Trans
              t={t}
              i18nKey={chat.workshop.sharedBy === null ? 'workshop.copyOwn' : 'workshop.copy'}
              components={{
                1: <strong>{copy.from}</strong>,
                2: <strong>{copy.id}</strong>,
                3: <>{copy.from}</>,
              }}
            />
          </p>
        )}
        {ai.messages.length === 0 && <WorkshopDisclosure host={provider.host} />}
        {keeping.status === 'old-server' && (
          <p role="note" className="text-xs text-muted-foreground">
            {t('workshop.oldServer')}
          </p>
        )}
        {keeping.status === 'unread' && (
          <p role="note" className="text-xs text-muted-foreground">
            {t('workshop.unread')}
          </p>
        )}
        {keeping.status === 'unreadable' && (
          <p role="note" className="text-xs text-muted-foreground">
            {t('workshop.unreadable')}
          </p>
        )}
        {ai.messages.map((message, index) => {
          if (message.role === 'user') {
            const sent = turns[turn++];
            return (
              <div key={index} className="grid justify-items-end gap-1">
                {sent?.copied && (
                  <span className="text-xs text-muted-foreground">
                    {sent.copied.title === null ? (
                      t('workshop.copiedOne')
                    ) : (
                      <Trans
                        t={t}
                        i18nKey="workshop.copied"
                        components={{ 1: <Name>{sent.copied.title}</Name> }}
                      />
                    )}
                  </span>
                )}
                <p className="max-w-[90%] rounded-card bg-primary px-3 py-2 text-sm whitespace-pre-wrap text-primary-foreground">
                  {sent?.text ?? message.text}
                </p>
              </div>
            );
          }
          if (message.role === 'assistant') {
            return (
              <Reply
                key={index}
                message={message}
                streaming={ai.status === 'running' && index === ai.messages.length - 1}
                results={results}
              />
            );
          }
          return null;
        })}
        {ai.finish === 'stopped' && (
          <p role="status" className="text-xs text-muted-foreground">
            {t('workshop.stopped')}
          </p>
        )}
        <ErrorLine error={ai.failure && aiFailureOf(settings, ai.failure)} />
        {keeping.status === 'stale' && (
          <p role="alert" className="text-xs text-destructive">
            {t('workshop.stale')}
          </p>
        )}
        <ErrorLine error={keeping.problem} className="text-xs" />
        <div ref={end} />
      </div>
      <Composer
        chat={chat}
        host={provider.host}
        running={ai.status === 'running'}
        held={held}
        changed={changed}
      />
    </div>
  );
}

/**
 * **Clear conversation**, once the person confirms: what the draft keeps
 * of the workshop is forgotten, and the draft opens afresh, its files as
 * they are.
 */
function ClearConversation({
  chat,
  open,
  onClose,
}: {
  chat: WorkshopChat;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useT('plugins');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const clear = async () => {
    setBusy(true);
    setError(null);
    try {
      await chat.clear();
      // Another conversation may have started meanwhile, or this one ended: it stays so.
      if (chatStore.get().chat !== chat) return;
      openWorkshop(chat.workshop.draftId, chat.workshop.sharedBy);
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('workshop.clearTitle')}</DialogTitle>
          <DialogDescription>{t('workshop.clearNote')}</DialogDescription>
        </DialogHeader>
        <ErrorLine error={error} />
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {t('workshop.cancel')}
          </Button>
          <Button variant="destructive" disabled={busy} onClick={() => void clear()}>
            {t('workshop.clear')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The model's words, as Markdown read as the page chat's are, and a line
 * for each tool it ran. Its wikilinks stay text: the workshop works on a
 * plugin and its sample pages, in no space of the person's.
 */
function Reply({
  message,
  streaming,
  results,
}: {
  message: Extract<AiMessage, { role: 'assistant' }>;
  /** Its words are still arriving. */
  streaming: boolean;
  results: ReturnType<typeof toolResults>;
}) {
  return (
    <div className="grid gap-1.5">
      {message.text.trim() && (
        <ReplyText text={message.text} streaming={streaming} links={NO_LINKS} />
      )}
      {message.toolCalls.map((call) => {
        const result = results.get(call.id);
        return <ToolCallLine key={call.id} call={call} result={result} />;
      })}
    </div>
  );
}

/** The message box, offering to copy the page on screen into the preview. */
function Composer({
  chat,
  host,
  running,
  held,
  changed,
}: {
  chat: WorkshopChat;
  /** The AI provider's, as shown: a message goes nowhere else. */
  host: string;
  running: boolean;
  /** Nothing goes until the server's AI status is read again (`useProviderShown`). */
  held: boolean;
  /** The provider isn't the one a message was refused for: where messages go is said again. */
  changed: boolean;
}) {
  const { t } = useT('plugins');
  const { page } = useChatStore();
  const [text, setText] = useState('');
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const send = async () => {
    const message = text.trim();
    if (!message || running || held) return;
    setError(null);
    setText('');
    setCopied(null);
    try {
      await chat.send(message, host);
    } catch (caught) {
      setText(message);
      setError(caught instanceof Error ? caught.message : t('workshop.notSent'));
    }
  };
  const copy = async () => {
    if (!page) return;
    setError(null);
    try {
      await chat.copyPage(page);
      setCopied(page.pageId);
    } catch {
      setError(t('workshop.notCopied'));
    }
  };
  return (
    <ChatComposer
      text={text}
      onText={setText}
      placeholder={t('workshop.placeholder')}
      offer={
        <>
          <StatusFailed />
          {changed && <WorkshopWhere host={host} />}
          {page && (
            <button
              type="button"
              disabled={copied === page.pageId}
              onClick={() => void copy()}
              className={cn(
                'flex w-fit max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs',
                copied === page.pageId
                  ? 'border-primary bg-primary/10 font-bold text-primary'
                  : 'text-muted-foreground hover:bg-accent active:tint-strong',
              )}
            >
              <Copy className="size-3.5 shrink-0" strokeWidth={1.75} />
              <span className="truncate">
                <Trans
                  t={t}
                  i18nKey={copied === page.pageId ? 'workshop.offerCopied' : 'workshop.offer'}
                  components={{ 1: <Name>{page.title}</Name> }}
                />
              </span>
            </button>
          )}
        </>
      }
      error={error}
      working={running}
      running={running}
      canSend={!held && text.trim() !== ''}
      onSend={() => void send()}
      onStop={() => chat.stop()}
    />
  );
}
