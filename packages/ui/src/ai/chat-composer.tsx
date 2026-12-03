import type { AiMessage } from '@wikistow/client';
import { Square } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { ErrorLine } from '@/components/use-action';
import { cn } from '@/lib/utils';
import { toolActivity } from './chat-model';
import { Working } from './working';

type ToolCall = Extract<AiMessage, { role: 'assistant' }>['toolCalls'][number];

/** A line for a tool the model ran: what it did, and whether it worked or is still running. */
export function ToolCallLine({
  call,
  result,
}: {
  call: ToolCall;
  /** Its result (`toolResults`), or none while it runs. */
  result: { output: string; isError: boolean } | undefined;
}) {
  return (
    <p className="flex items-baseline gap-1.5 text-xs text-muted-foreground">
      <span aria-hidden>{result ? (result.isError ? '✕' : '✓') : '…'}</span>
      <span className={cn(result?.isError && 'text-destructive')}>
        {toolActivity(call.name, call.input)}
        {result?.isError && `: ${result.output}`}
      </span>
    </p>
  );
}

/**
 * A conversation's message box, for the assistant's panel and the workshop:
 * what goes with the next message (`offer`), why the last one didn't go
 * (`error`), whether the model is working, and Send, or Stop while it
 * runs. Enter sends, unless it ends an IME's composition; Shift+Enter
 * starts a new line.
 */
export function ChatComposer({
  text,
  onText,
  placeholder,
  offer,
  error,
  working,
  running,
  disabled = false,
  canSend,
  onSend,
  onStop,
}: {
  text: string;
  onText: (text: string) => void;
  placeholder: string;
  /** Above the box: what the page on screen can do with the next message. */
  offer?: ReactNode;
  error: string | null;
  /** Shows the model at work. */
  working: boolean;
  /** The model is replying: Stop shows in place of Send. */
  running: boolean;
  /** The box takes no typing. */
  disabled?: boolean;
  /** Send is offered: something is typed, and nothing holds it back. */
  canSend: boolean;
  onSend: () => void;
  onStop: () => void;
}) {
  return (
    <form
      className="grid gap-2 border-t p-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSend();
      }}
    >
      {offer}
      <ErrorLine error={error} className="text-xs" />
      <Working working={working} />
      <div className="flex items-end gap-2">
        {/* 16px on phones: iOS zooms in on a smaller field when it's focused. */}
        <Textarea
          aria-label="Message"
          value={text}
          rows={2}
          disabled={disabled}
          onChange={(event) => onText(event.target.value)}
          onEnter={(event) => {
            if (event.shiftKey) return;
            event.preventDefault();
            onSend();
          }}
          placeholder={placeholder}
          className="max-h-40 min-h-10 flex-1 resize-none rounded-control border border-input bg-background px-3 py-2 text-base outline-ring focus-visible:outline-2 md:text-sm"
        />
        {running ? (
          <Button type="button" variant="secondary" onClick={onStop}>
            <Square strokeWidth={1.75} /> Stop
          </Button>
        ) : (
          <Button type="submit" disabled={!canSend}>
            Send
          </Button>
        )}
      </div>
    </form>
  );
}
