import type { AiMessage } from '@wikistow/client';
import { Square } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { ErrorLine } from '@/components/use-action';
import { cn } from '@/lib/utils';
import { deviceStore } from '../shell/device-store';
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

/** How tall the box may grow with its text until the person picks a height: as it was. */
const FIRST_LIMIT = 160;
/** What the conversation above keeps, however tall the box is made. */
const CONVERSATION_ROOM = 128;
/** One arrow key's change to the height. */
const STEP = 24;

/** The height the person gave the box, kept on the device for the account. */
const useKeptLimit = deviceStore(
  'wikistow.composer-height.',
  z.number().int().positive().max(100_000),
  FIRST_LIMIT,
);

const BOX =
  'block w-full min-h-10 resize-none rounded-control border border-input bg-background px-3 py-2 text-base md:text-sm';

/**
 * A conversation's message box, for the assistant's panel and the workshop:
 * what goes with the next message (`offer`), why the last one didn't go
 * (`error`), whether the model is working, and Send, or Stop while it
 * runs. Enter sends, unless it ends an IME's composition; Shift+Enter
 * starts a new line.
 *
 * The box grows with its text up to a height the person picks by dragging
 * its top edge (or with the arrow keys there), kept on the device. A box
 * just made taller stays that tall until it's emptied, as by sending. It
 * never grows into the last `CONVERSATION_ROOM` pixels of the conversation,
 * which is the element just before it.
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
  const box = useRef<HTMLTextAreaElement>(null);
  const mirror = useRef<HTMLTextAreaElement>(null);
  const [limit, setLimit] = useKeptLimit(null);
  // The box's height for two rows, and for all its text: read from a hidden copy.
  const [fit, setFit] = useState<{ least: number; text: number } | null>(null);
  // The most the box may be for the conversation to keep its room; null when there's no conversation above.
  const [room, setRoom] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ from: number; start: number; height: number } | null>(null);
  const [held, setHeld] = useState(false);
  const [shownText, setShownText] = useState(text);
  if (shownText !== text) {
    setShownText(text);
    if (text === '' && held) setHeld(false);
  }

  useLayoutEffect(() => {
    const copy = mirror.current;
    if (!copy) return;
    const style = getComputedStyle(copy);
    const borders = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
    const least = copy.offsetHeight;
    const next = { least, text: Math.max(least, copy.scrollHeight + borders) };
    setFit((fit) => (fit?.least === next.least && fit.text === next.text ? fit : next));
  });

  useLayoutEffect(() => {
    const field = box.current;
    const above = field?.closest('form')?.previousElementSibling;
    if (!field || !(above instanceof HTMLElement)) return;
    // The box grows into the conversation, so their heights' sum stays as it is.
    const measure = () =>
      setRoom(Math.floor(field.offsetHeight + above.clientHeight - CONVERSATION_ROOM));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(above);
    observer.observe(field);
    return () => observer.disconnect();
  }, []);

  const least = fit?.least ?? 0;
  // The tallest it can be made now, and the tallest it is let grow.
  const tallest = Math.max(least, room ?? Infinity);
  const most = Math.min(limit, tallest);
  const within = (height: number) => Math.round(Math.max(least, Math.min(height, tallest)));
  const height = !fit
    ? undefined
    : Math.round(drag?.height ?? (held ? most : Math.max(least, Math.min(fit.text, most))));
  const choose = (next: number) => {
    setLimit(() => within(next));
    setHeld(true);
  };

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
        <div className="relative min-w-0 flex-1">
          {/* The top edge: drag it up to make the box taller. */}
          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label="Text box height"
            aria-valuemin={least || undefined}
            aria-valuemax={fit ? Math.max(least, room ?? limit) : undefined}
            aria-valuenow={height}
            tabIndex={0}
            onPointerDown={(event) => {
              if (event.button !== 0 || !box.current) return;
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              const start = box.current.offsetHeight;
              setDrag({ from: event.clientY, start, height: start });
            }}
            onPointerMove={(event) => {
              if (!drag) return;
              setDrag({ ...drag, height: within(drag.start + drag.from - event.clientY) });
            }}
            onPointerUp={() => {
              if (!drag) return;
              choose(drag.height);
              setDrag(null);
            }}
            onPointerCancel={() => setDrag(null)}
            onKeyDown={(event) => {
              const now = box.current?.offsetHeight ?? most;
              const next =
                event.key === 'ArrowUp'
                  ? now + STEP
                  : event.key === 'ArrowDown'
                    ? now - STEP
                    : event.key === 'Home'
                      ? least
                      : event.key === 'End'
                        ? (room ?? limit)
                        : null;
              if (next === null) return;
              event.preventDefault();
              choose(next);
            }}
            className="group absolute inset-x-0 -top-2 z-10 grid h-4 cursor-ns-resize touch-none place-items-center rounded-full outline-ring focus-visible:outline-2"
          >
            <span className="h-1 w-8 rounded-full bg-border group-hover:bg-muted-foreground group-active:bg-muted-foreground" />
          </div>
          {/* Its text in a box of the same width, unseen, for how tall the text is. */}
          <textarea
            ref={mirror}
            aria-hidden
            tabIndex={-1}
            readOnly
            value={text}
            placeholder={placeholder}
            rows={2}
            className={cn(BOX, 'pointer-events-none invisible absolute inset-x-0 top-0 h-auto')}
          />
          {/* 16px on phones: iOS zooms in on a smaller field when it's focused. */}
          <Textarea
            ref={box}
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
            style={height === undefined ? undefined : { height }}
            className={cn(BOX, 'outline-ring focus-visible:outline-2')}
          />
        </div>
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
