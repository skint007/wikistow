import type { AiMessage } from '@wikistow/client';
import { Square } from 'lucide-react';
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { ErrorLine } from '@/components/use-action';
import { cn } from '@/lib/utils';
import { useT } from '../i18n';
import { deviceStore } from '../shell/device-store';
import { vaultStore } from '../vault/store';
import { chatStore, MAX_PENDING, refusalKey } from './chat';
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
  const { t } = useT('settings');
  const activity = toolActivity(t, call.name, call.input);
  // What a tool answered is the model's, in English, but for the refusals this chat writes itself.
  const refusal = result?.isError ? refusalKey(result.output) : null;
  const output = refusal ? t(refusal, { number: MAX_PENDING }) : result?.output;
  return (
    <p className="flex items-baseline gap-1.5 text-xs text-muted-foreground">
      <span aria-hidden>{result ? (result.isError ? '✕' : '✓') : '…'}</span>
      <span className={cn(result?.isError && 'text-destructive')}>
        {result?.isError ? t('chat.toolFailed', { activity, output }) : activity}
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
/** How far a press moves before it's a drag, not a tap. */
const MOVED = 4;
/** The tallest a box with no conversation above it may be. */
const UNBOUNDED = 4000;

type Drag = {
  pointer: number;
  from: { x: number; y: number };
  start: number;
  height: number;
  /** It went far enough to be no tap. */
  moved?: boolean;
  /** It went far enough up or down to change the height. */
  sized?: boolean;
};

/** Whether a press has gone far enough, any way, to be a drag rather than a tap. */
const movedFrom = (from: Drag['from'], event: { clientX: number; clientY: number }) =>
  Math.hypot(event.clientX - from.x, event.clientY - from.y) >= MOVED;
/** Whether it has gone far enough up or down to change the height. */
const sizedFrom = (from: Drag['from'], event: { clientY: number }) =>
  Math.abs(event.clientY - from.y) >= MOVED;

type Held = readonly [number | null, (height: number | null) => void];
const HeldHeight = createContext<Held | null>(null);

// The height chosen in the assistant's panel, while it's open: across the
// conversations started and cleared in it, and the pages and preview it
// stays open over, whose routes each mount it anew. Closing it, or a new
// session (a lock, or another account), lets go.
let panelHeld: number | null = null;
const panelListeners = new Set<() => void>();
const holdInPanel = (height: number | null) => {
  panelHeld = height;
  for (const listener of panelListeners) listener();
};
const subscribePanel = (listener: () => void) => {
  panelListeners.add(listener);
  return () => {
    panelListeners.delete(listener);
  };
};
chatStore.subscribe(() => {
  if (!chatStore.get().open && panelHeld !== null) holdInPanel(null);
});
const sessionOf = () => {
  const now = vaultStore.get();
  return now.status === 'unlocked' ? now.ctx : null;
};
let heldSession: unknown = sessionOf();
vaultStore.subscribe(() => {
  const session = sessionOf();
  if (session === heldSession) return;
  heldSession = session;
  if (panelHeld !== null) holdInPanel(null);
});

/** Message boxes in here keep the height chosen in the assistant's panel while it's open. */
export function KeepsComposerHeight({ children }: { children: ReactNode }) {
  const height = useSyncExternalStore(subscribePanel, () => panelHeld);
  const held = useMemo(() => [height, holdInPanel] as const, [height]);
  return <HeldHeight.Provider value={held}>{children}</HeldHeight.Provider>;
}

/** The height the person gave the box, kept on the device for the account. */
const useKeptLimit = deviceStore(
  'wikistow.composer-height.',
  z.number().int().positive().max(100_000),
  FIRST_LIMIT,
);

const BOX =
  'block w-full min-h-10 resize-none rounded-control border border-input bg-background px-3 py-2 text-base md:text-sm';

/** What a box of the caller's own (`box`) is given, to stand in the text area's place. */
export type OwnBox = {
  /** The box itself, which scrolls. */
  box: RefObject<HTMLElement | null>;
  /** Its text, whose lines are its children: how tall they are is how tall the box may grow. */
  content: RefObject<HTMLElement | null>;
  label: string;
  placeholder: string;
  disabled: boolean;
  onSend: () => void;
  style: CSSProperties | undefined;
  className: string;
};

/**
 * A conversation's message box, for the assistant's panel and the workshop:
 * what goes with the next message (`offer`), why the last one didn't go
 * (`error`), whether the model is working, and Send, or Stop while it
 * runs. Enter sends, unless it ends an IME's composition; Shift+Enter
 * starts a new line.
 *
 * The box grows with its text up to a height the person picks by dragging
 * its top edge, kept on the device. A tap there (or Enter) makes it as tall
 * as it goes, or two rows again; the arrow keys, Home and End step it. A
 * height chosen here stays while the panel is open, empty or not. It
 * never grows into the last `CONVERSATION_ROOM` pixels of the conversation,
 * which is the element just before it.
 *
 * `box` draws a box of the caller's own in the text area's place, as the
 * page chat's, which holds badges: `text` is then only what it says.
 */
export function ChatComposer({
  text,
  onText,
  box: own,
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
  box?: ((given: OwnBox) => ReactNode) | undefined;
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
  const { t } = useT('settings');
  const box = useRef<HTMLElement | null>(null);
  const content = useRef<HTMLElement | null>(null);
  const owned = own !== undefined;
  // A lock lets a message not sent go, as it does an unsent comment, but
  // what asks what would be lost (`vaultStore.unsaved`) is told of it.
  const typed = useRef(text);
  typed.current = text;
  useEffect(
    () =>
      vaultStore.guardLock(
        async () => true,
        () => typed.current.trim() !== '',
        { silent: true },
      ),
    [],
  );
  const mirror = useRef<HTMLTextAreaElement>(null);
  const [limit, setLimit] = useKeptLimit(null);
  // The box's height for two rows, and for all its text: read from a hidden copy.
  const [fit, setFit] = useState<{ least: number; text: number } | null>(null);
  // The most the box may be for the conversation to keep its room; null when there's no conversation above.
  const [room, setRoom] = useState<number | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  // The height chosen here, which the box keeps while the panel stays open.
  const here = useState<number | null>(null);
  const [held, setHeld] = useContext(HeldHeight) ?? here;

  // Read the copy after each render, and when the box's width or font changes its size.
  const measureFit = () => {
    const copy = mirror.current;
    if (!copy) return;
    const style = getComputedStyle(copy);
    const borders = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
    const least = copy.offsetHeight;
    const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    const lines = owned ? content.current : null;
    const [first, last] = [lines?.firstElementChild, lines?.lastElementChild];
    const own =
      first && last ? last.getBoundingClientRect().bottom - first.getBoundingClientRect().top : 0;
    const next = {
      least,
      text: Math.max(least, copy.scrollHeight + borders, Math.ceil(own + padding + borders)),
    };
    setFit((fit) => (fit?.least === next.least && fit.text === next.text ? fit : next));
  };
  useLayoutEffect(measureFit);
  // Once for each kind of box: it reads only refs and a setter.
  useLayoutEffect(() => {
    if (!mirror.current) return;
    const observer = new ResizeObserver(measureFit);
    observer.observe(mirror.current);
    if (owned && content.current) observer.observe(content.current);
    return () => observer.disconnect();
  }, [owned]);

  useLayoutEffect(() => {
    const field = box.current;
    const form = field?.closest('form');
    const above = form?.previousElementSibling;
    const column = form?.parentElement;
    if (!field || !form || !column || !(above instanceof HTMLElement)) return;
    // A conversation read to its end stays at its end as the box grows into it.
    const atEnd = () => above.scrollTop + above.clientHeight >= above.scrollHeight - 2;
    let wasAtEnd = atEnd();
    // Where it was scrolled to when last read. A scroll is reported a frame after it's made,
    // and by then the conversation can have shrunk again: one that moved nothing since leaves
    // the end as it was.
    let top = above.scrollTop;
    const scrolled = () => {
      if (above.scrollTop !== top) wasAtEnd = atEnd();
      top = above.scrollTop;
    };
    above.addEventListener('scroll', scrolled, { passive: true });
    // What's in it can shrink to fit whole with nothing scrolled. Only scrolling away leaves the end.
    const changed = new MutationObserver(() => {
      if (atEnd()) wasAtEnd = true;
    });
    changed.observe(above, { childList: true, subtree: true, characterData: true });
    const measure = () => {
      if (wasAtEnd && !atEnd()) above.scrollTop = above.scrollHeight;
      // A conversation that now fits whole is at its end too.
      wasAtEnd = atEnd();
      top = above.scrollTop;
      // The box grows into the conversation, so their heights' sum is what the
      // two have, less whatever the column can't fit below its bottom.
      const style = getComputedStyle(column);
      const bottom =
        column.getBoundingClientRect().bottom -
        parseFloat(style.paddingBottom) -
        parseFloat(style.borderBottomWidth);
      const over = Math.max(0, form.getBoundingClientRect().bottom - bottom);
      setRoom(Math.floor(field.offsetHeight + above.clientHeight - over - CONVERSATION_ROOM));
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of [above, field, column]) observer.observe(element);
    return () => {
      observer.disconnect();
      changed.disconnect();
      above.removeEventListener('scroll', scrolled);
    };
  }, [owned]);

  const least = fit?.least ?? 0;
  // The tallest it can be made now, and the tallest it is let grow with its text.
  const tallest = Math.max(least, room ?? UNBOUNDED);
  const most = Math.min(limit, tallest);
  const within = (height: number) => Math.round(Math.max(least, Math.min(height, tallest)));
  // Where it rests, when no drag moves it.
  const resting = within(Math.max(held ?? 0, Math.min(fit?.text ?? 0, most)));
  const height = !fit ? undefined : drag ? within(drag.height) : resting;
  const choose = (next: number) => {
    // With no room to grow, there's nothing to choose.
    if (tallest - least < 1) return;
    const chosen = within(next);
    // One the panel holds back to the height shown changes nothing, so a taller one kept stays.
    if (chosen !== Math.round(next) && chosen === resting) return;
    setLimit(() => chosen);
    setHeld(chosen);
  };
  // A tap or Enter on the edge: as tall as it goes, or back to two rows from there.
  const toggle = (from: number) => choose(from >= tallest ? least : tallest);
  const ended = (event: ReactPointerEvent) => {
    if (drag?.pointer === event.pointerId) setDrag(null);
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
            aria-label={t('chat.composer.height')}
            aria-valuemin={fit ? least : undefined}
            aria-valuemax={fit ? Math.round(tallest) : undefined}
            aria-valuenow={height}
            tabIndex={0}
            onPointerDown={(event) => {
              if (event.button !== 0 || drag || !box.current) return;
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              const start = box.current.offsetHeight;
              setDrag({
                pointer: event.pointerId,
                from: { x: event.clientX, y: event.clientY },
                start,
                height: start,
              });
            }}
            onPointerMove={(event) => {
              if (drag?.pointer !== event.pointerId) return;
              const moved = drag.moved || movedFrom(drag.from, event);
              const sized = drag.sized || sizedFrom(drag.from, event);
              // Until it has gone far enough up or down, the box holds still.
              const height = sized ? drag.start + drag.from.y - event.clientY : drag.start;
              setDrag({ ...drag, moved, sized, height });
            }}
            onPointerUp={(event) => {
              if (drag?.pointer !== event.pointerId) return;
              const by = drag.from.y - event.clientY;
              // A drag sideways, or back to where it started, changes nothing.
              if (drag.sized || sizedFrom(drag.from, event)) {
                if (Math.round(by) !== 0) choose(drag.start + by);
              } else if (!drag.moved && !movedFrom(drag.from, event)) toggle(drag.start);
              setDrag(null);
            }}
            onPointerCancel={ended}
            onLostPointerCapture={ended}
            onKeyDown={(event) => {
              const now = box.current?.offsetHeight ?? most;
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                toggle(now);
                return;
              }
              const next =
                event.key === 'ArrowUp'
                  ? now + STEP
                  : event.key === 'ArrowDown'
                    ? now - STEP
                    : event.key === 'Home'
                      ? least
                      : event.key === 'End'
                        ? tallest
                        : null;
              if (next === null) return;
              event.preventDefault();
              choose(next);
            }}
            className="group absolute inset-x-0 -top-2 z-10 grid h-4 cursor-ns-resize touch-none place-items-center rounded-full outline-ring focus-visible:outline-2"
          >
            <span className="h-1 w-8 rounded-full bg-muted-foreground group-hover:bg-foreground group-active:bg-foreground" />
          </div>
          {/* Its text in a box of the same width, unseen, for how tall the text is; for a box of
              the caller's own, which says that itself, only how tall two rows are. */}
          <textarea
            ref={mirror}
            aria-hidden
            tabIndex={-1}
            readOnly
            value={owned ? '' : text}
            placeholder={placeholder}
            rows={2}
            className={cn(
              BOX,
              'pointer-events-none invisible absolute inset-x-0 top-0 h-auto overflow-hidden',
            )}
          />
          {/* 16px on phones: iOS zooms in on a smaller field when it's focused. */}
          {own ? (
            own({
              box,
              content,
              label: t('chat.composer.message'),
              placeholder,
              disabled,
              onSend,
              style: height === undefined ? undefined : { height },
              className: cn(BOX, 'outline-ring focus-within:outline-2'),
            })
          ) : (
            <Textarea
              ref={(field) => {
                box.current = field;
              }}
              aria-label={t('chat.composer.message')}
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
          )}
        </div>
        {running ? (
          <Button type="button" variant="secondary" onClick={onStop}>
            <Square strokeWidth={1.75} /> {t('chat.composer.stop')}
          </Button>
        ) : (
          <Button type="submit" disabled={!canSend}>
            {t('chat.composer.send')}
          </Button>
        )}
      </div>
    </form>
  );
}
