import { XIcon } from 'lucide-react';
import * as React from 'react';
import { cn } from '@/lib/utils';
import { HoldOpen, useHoldOpen } from '../hold-open';
import { useT } from '../../i18n';
import { PortalContainer } from './portal-container';

/*
 * Dialogs on the native <dialog> element. Radix's Dialog locks scrolling by
 * injecting a <style> element, which the strict CSP forbids; showModal()
 * gives the same focus trapping, Escape handling, and inert background
 * without it. The API matches the shadcn components it replaces.
 */

type DialogState = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  titleId: string;
  descriptionId: string;
};
const DialogContext = React.createContext<DialogState | null>(null);

function useDialog(): DialogState {
  const state = React.use(DialogContext);
  if (!state) throw new Error('Dialog parts must be inside <Dialog>');
  return state;
}

function Dialog({
  open,
  onOpenChange,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
}) {
  const titleId = React.useId();
  const descriptionId = React.useId();
  return (
    <DialogContext value={{ open, onOpenChange, titleId, descriptionId }}>{children}</DialogContext>
  );
}

/** The modal itself. `side` makes it a sheet along that edge instead of a centered box. */
function DialogContent({
  className,
  children,
  side,
  showCloseButton = true,
  dialogClassName,
  labelledBy,
  describedBy,
  locked: lockedHere = false,
  closesOnBackdrop = true,
  closesOnEscape = true,
  onDismiss,
}: {
  className?: string;
  /** Classes for the dialog box itself, such as its width; `className` styles its padded body. */
  dialogClassName?: string;
  children: React.ReactNode;
  side?: 'right' | 'left';
  showCloseButton?: boolean;
  /** What names and describes the dialog instead of its title and description, while it shows something else. */
  labelledBy?: string | undefined;
  describedBy?: string | undefined;
  /**
   * While work in it runs: Escape, the backdrop and the close button don't
   * close it. It also holds itself while any `useAction` in it runs.
   */
  locked?: boolean;
  /** False when a click outside it, easily made by mistake, shouldn't close it. */
  closesOnBackdrop?: boolean;
  /** False when only the close button closes it, as a flow with many steps. */
  closesOnEscape?: boolean;
  /**
   * Set while closing needs asking first: Escape, the close button and the
   * backdrop call this instead of closing it.
   */
  onDismiss?: (() => void) | undefined;
}) {
  const { t } = useT('shell');
  const { open, onOpenChange, titleId, descriptionId } = useDialog();
  const held = useHoldOpen();
  const locked = lockedHere || held.locked;
  const [dialog, setDialog] = React.useState<HTMLDialogElement | null>(null);
  // Where the focus was inside it, given back if a browser closes it past
  // a refused Escape and it opens again: opening would focus its first control.
  const lastFocus = React.useRef<HTMLElement | null>(null);
  const dismiss = () => {
    if (locked) return;
    if (onDismiss) onDismiss();
    else onOpenChange(false);
  };

  // Before its children's effects, so what they draw, such as a plugin's
  // view, measures the box shown rather than a hidden one.
  React.useLayoutEffect(() => {
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open, dialog]);

  return (
    <dialog
      ref={setDialog}
      data-slot="dialog-content"
      aria-labelledby={labelledBy ?? titleId}
      aria-describedby={describedBy ?? descriptionId}
      onCancel={(event) => {
        // React passes up the cancel of a file picker or a dialog inside it.
        if (event.target !== event.currentTarget) return;
        if (!closesOnEscape) return event.preventDefault();
        // Escape closes it natively at once, but its close event comes a
        // task later, after any key pressed meanwhile: one that opens it
        // again would find it open still, and then be undone. So React
        // hears of it now, once it is closed here: closing gives the focus
        // back, which a dialog unmounted first never does.
        if (!locked && !onDismiss) {
          event.currentTarget.close();
          onOpenChange(false);
          return;
        }
        event.preventDefault();
        dismiss();
      }}
      // Escape and form[method=dialog] close it natively; keep React in step.
      // A browser may close it past a refused Escape, so a locked one reopens,
      // and so does one that asks first.
      // The event comes a task after close(), so it's stale if the dialog has
      // opened again since, as when New page follows Create folder at once.
      onClose={(event) => {
        if (event.currentTarget.open) return;
        if ((locked || onDismiss || !closesOnEscape) && open) {
          // Read first: opening focuses its first control, which updates it.
          const was = lastFocus.current;
          event.currentTarget.showModal();
          if (was?.isConnected && event.currentTarget.contains(was)) was.focus();
          if (!locked && closesOnEscape) onDismiss?.();
        } else onOpenChange(false);
      }}
      onFocus={(event) => {
        lastFocus.current = event.target;
      }}
      // A click on the backdrop lands on the <dialog> itself.
      onClick={(event) => {
        if (event.target === event.currentTarget && closesOnBackdrop) dismiss();
      }}
      className={cn(
        // Its body scrolls, not the box: a menu in it, positioned against the
        // box, would be cut off at its edge.
        'overflow-visible bg-card text-card-foreground border shadow-card backdrop:bg-(--backdrop)',
        side
          ? cn('m-0 h-dvh max-h-dvh w-full max-w-md', side === 'right' ? 'ml-auto' : 'mr-auto')
          : 'm-auto w-full max-w-[calc(100%-2rem)] rounded-card sm:max-w-lg',
        dialogClassName,
      )}
    >
      {/* Padding lives here, so only a click outside this box closes the dialog. */}
      {/* Only once there is a box to show, which the effect above shows first. */}
      {open && dialog && (
        <PortalContainer value={dialog}>
          <div
            className={cn(
              'h-full overflow-y-auto rounded-[inherit] p-6',
              !side && 'max-h-[calc(100dvh-2em-8px)]',
              className,
            )}
          >
            <HoldOpen value={held.hold}>{children}</HoldOpen>
          </div>
        </PortalContainer>
      )}
      {open && showCloseButton && !locked && (
        <button
          type="button"
          onClick={dismiss}
          className="absolute top-2.5 right-2.5 grid size-7 place-items-center rounded-control text-muted-foreground hover:tint hover:text-foreground active:tint-strong [&_svg]:size-4"
        >
          <XIcon />
          <span className="sr-only">{t('dialog.close')}</span>
        </button>
      )}
    </dialog>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-header"
      className={cn('flex flex-col gap-2 text-center sm:text-left', className)}
      {...props}
    />
  );
}

function DialogFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)}
      {...props}
    />
  );
}

function DialogTitle({ className, ...props }: React.ComponentProps<'h2'>) {
  const { titleId } = useDialog();
  return (
    <h2
      id={titleId}
      data-slot="dialog-title"
      // Clear of the close button: both sides on phones, where it's centred.
      className={cn('px-6 text-lg leading-none font-extrabold sm:pl-0', className)}
      {...props}
    />
  );
}

function DialogDescription({ className, ...props }: React.ComponentProps<'p'>) {
  const { descriptionId } = useDialog();
  return (
    <p
      id={descriptionId}
      data-slot="dialog-description"
      className={cn('text-sm text-muted-foreground', className)}
      {...props}
    />
  );
}

export { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle };
