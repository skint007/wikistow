import { mentionKey, shownName, type Mention } from '@wikistow/client/assistant';
import { autoUpdate, flip, offset, size, useFloating } from '@floating-ui/react-dom';
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Name, plainText } from '@/components/name';
import { cn } from '@/lib/utils';
import { useT } from '../i18n';
import { MentionIcon } from './mention-badge';

/** The tallest the list may be, where the window has the room. */
const TALLEST = 288;

export const optionId = (listId: string, index: number) => `${listId}-${index}`;

/**
 * The pages and folders an `@` offers, over the message box and as wide as
 * it, or under it where there is more room. The box keeps the focus and
 * moves through the list; a click or tap takes one. With none to show,
 * `status` says why.
 */
export function MentionList({
  id,
  anchor,
  options,
  active,
  status,
  onActive,
  onPick,
}: {
  id: string;
  /** The message box. */
  anchor: HTMLElement;
  options: readonly Mention[];
  active: number;
  /** In place of options: loading, failed, or nothing matches. */
  status: string | null;
  onActive: (index: number) => void;
  onPick: (mention: Mention) => void;
}) {
  const { t } = useT('settings');
  const list = useRef<HTMLUListElement>(null);
  const { refs, floatingStyles } = useFloating({
    elements: { reference: anchor },
    placement: 'top-start',
    strategy: 'fixed',
    transform: false,
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(4),
      flip({ padding: 8 }),
      size({
        padding: 8,
        apply: ({ rects, availableHeight, elements }) => {
          elements.floating.style.width = `${rects.reference.width}px`;
          elements.floating.style.maxHeight = `${Math.max(0, Math.min(TALLEST, availableHeight))}px`;
        },
      }),
    ],
  });
  // Only the list scrolls to the option reached, never the page behind it.
  useEffect(() => {
    const box = list.current;
    const option = box?.children[active];
    if (!box || !option) return;
    const [outer, inner] = [box.getBoundingClientRect(), option.getBoundingClientRect()];
    if (inner.top < outer.top) box.scrollTop -= outer.top - inner.top;
    else if (inner.bottom > outer.bottom) box.scrollTop += inner.bottom - outer.bottom;
  }, [active, options]);
  return createPortal(
    <div
      ref={refs.setFloating}
      style={floatingStyles}
      // The box keeps the focus, so the list stays until a click on an option lands.
      onMouseDown={(event) => event.preventDefault()}
      className="z-50 flex flex-col overflow-hidden rounded-control border bg-popover p-1 text-sm text-popover-foreground shadow-md"
    >
      {status !== null && (
        <p role="status" className="px-2 py-1.5 text-xs wrap-anywhere text-muted-foreground">
          {status}
        </p>
      )}
      {options.length > 0 && (
        <ul
          ref={list}
          id={id}
          role="listbox"
          aria-label={t('chat.mention.list')}
          tabIndex={-1}
          className="min-h-0 overflow-y-auto overscroll-contain"
        >
          {options.map((mention, index) => (
            <li
              key={mentionKey(mention)}
              id={optionId(id, index)}
              role="option"
              aria-selected={index === active}
              onMouseMove={() => onActive(index)}
              onClick={() => onPick(mention)}
              className={cn(
                'flex cursor-pointer items-center gap-2 rounded-row px-2 py-1.5',
                index === active && 'bg-primary-soft text-primary-ink',
              )}
            >
              <span className="grid size-5 shrink-0 place-items-center">
                <MentionIcon mention={mention} />
              </span>
              <span className="grid min-w-0">
                <span className="truncate font-bold">
                  <Name>{shownName(mention, t('chat.untitled'))}</Name>
                </span>{' '}
                <span
                  className={cn(
                    'text-xs wrap-anywhere',
                    index === active ? 'opacity-80' : 'text-muted-foreground',
                  )}
                >
                  {[...mention.above, ...mention.path].map(plainText).join(' / ')}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>,
    // A modal dialog, as the chat's sheet, makes the page outside it inert.
    anchor.closest('dialog') ?? document.body,
  );
}
