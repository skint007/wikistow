import { Eye, EyeOff } from 'lucide-react';
import * as React from 'react';
import { Input } from '@/components/ui/input';
import { useT } from '../../i18n';
import { cn } from '@/lib/utils';

/**
 * A password or passphrase field with an eye button at its end that shows and
 * hides what is typed (#819). It starts hidden each time it is drawn. Each
 * field has its own button, so a "type it again" field still checks what was
 * typed.
 *
 * It hides again once what it holds is sent: when its form is sent or reset,
 * or when any other button in its form is pressed, such as Send test email.
 * A field outside a form looks for the closest `data-sends` element instead,
 * whose buttons send it.
 *
 * Shown, it stays a credential field: the same `autoComplete`, and none of the
 * hints that keep password managers away from plain text fields.
 *
 * The button's name stays "Show password" and `aria-pressed` says whether it
 * is shown, as a toggle button should; the hint says what a click will do.
 * Clicking it leaves the focus in the field, so typing carries on. It is out
 * of the Tab order, so Tab goes from one field to the next as it always did,
 * and a passphrase typed again after a Tab can't press it with its spaces:
 * from the keyboard, Ctrl+Shift+Space in the field shows and hides it, and
 * screen readers hear of it (`aria-keyshortcuts`). Alt+F8, Edge's key for its
 * own eye, does too where the window manager leaves it to the page (GNOME and
 * KDE resize the window with it).
 *
 * The box is drawn around the field and the button, and the button sits
 * outside the field itself, so a password manager's icon, which goes at the
 * field's end, lands beside the eye rather than over it.
 */
/** The keys that show and hide the text, as `aria-keyshortcuts` names them. */
const SHORTCUTS = 'Control+Shift+Space Alt+F8';

/** Ctrl+Shift+Space, which no browser or desktop takes; or Alt+F8, as Edge's own eye. */
const isToggleKey = (event: React.KeyboardEvent) =>
  (event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey && event.code === 'Space') ||
  (event.altKey && !event.ctrlKey && !event.metaKey && event.key === 'F8');

const KEY_LABEL = 'Ctrl+Shift+Space';

/** What a password field holds, for its button's name: "Show passphrase". */
export type PasswordWhat = 'password' | 'passphrase' | 'secret';

function PasswordInput({
  className,
  what = 'password',
  ref,
  ...props
}: Omit<React.ComponentProps<typeof Input>, 'type'> & {
  what?: PasswordWhat;
}) {
  const { t } = useT('shell');
  const [shown, setShown] = React.useState(false);
  const input = React.useRef<HTMLInputElement | null>(null);
  const eye = React.useRef<HTMLButtonElement | null>(null);
  const generatedId = React.useId();
  const id = props.id ?? generatedId;
  // A change of type puts the caret at the start; it goes back where it was.
  const selection = React.useRef<[number | null, number | null] | null>(null);

  React.useLayoutEffect(() => {
    const kept = selection.current;
    selection.current = null;
    const element = input.current;
    if (!kept || !element || document.activeElement !== element) return;
    // Chromium resets it when it lays the field out again, so that goes first.
    void element.offsetWidth;
    element.setSelectionRange(kept[0], kept[1]);
  }, [shown]);

  React.useEffect(() => {
    const element = input.current;
    const scope = element?.form ?? element?.closest<HTMLElement>('[data-sends]');
    if (!scope) return;
    const hide = () => setShown(false);
    const pressed = (event: Event) => {
      const button = event.target instanceof Element ? event.target.closest('button') : null;
      if (!button || button === eye.current || button.dataset['slot'] === 'password-reveal') return;
      // A submit button sends the form, or doesn't when what is typed is
      // refused: that is `submit`'s to say.
      if (button.type === 'submit' && button.form) return;
      hide();
    };
    scope.addEventListener('submit', hide);
    scope.addEventListener('reset', hide);
    scope.addEventListener('click', pressed);
    return () => {
      scope.removeEventListener('submit', hide);
      scope.removeEventListener('reset', hide);
      scope.removeEventListener('click', pressed);
    };
  }, []);

  const toggle = () => {
    const element = input.current;
    if (element) selection.current = [element.selectionStart, element.selectionEnd];
    setShown((was) => !was);
  };

  const setRefs = React.useCallback(
    (element: HTMLInputElement | null) => {
      input.current = element;
      if (typeof ref === 'function') return ref(element);
      if (ref) ref.current = element;
    },
    [ref],
  );

  const name = t(`passwordInput.show.${what}`);
  return (
    <div
      data-slot="password-input"
      className={cn(
        'flex h-9 w-full min-w-0 items-stretch rounded-md border border-input shadow-xs transition-[color,box-shadow] dark:bg-input/30',
        'has-[input:focus-visible]:border-ring has-[input:focus-visible]:ring-[3px] has-[input:focus-visible]:ring-ring/50',
        'has-[input[aria-invalid=true]]:border-destructive has-[input[aria-invalid=true]]:ring-destructive/20 dark:has-[input[aria-invalid=true]]:ring-destructive/40',
        'has-[input:disabled]:cursor-not-allowed has-[input:disabled]:opacity-50',
      )}
    >
      <Input
        {...props}
        id={id}
        ref={setRefs}
        type={shown ? 'text' : 'password'}
        credential
        // Shown text isn't checked for spelling or sent to a spelling service.
        spellCheck={false}
        autoCapitalize="none"
        autoCorrect="off"
        aria-keyshortcuts={SHORTCUTS}
        onKeyDown={(event) => {
          props.onKeyDown?.(event);
          if (event.defaultPrevented || !isToggleKey(event)) return;
          event.preventDefault();
          // Held down, it toggles once, not on every repeat.
          if (event.repeat) return;
          toggle();
        }}
        // The box is the wrapper's. Edge draws its own eye on password fields;
        // this one replaces it.
        className={cn(
          'h-full rounded-e-none border-0 bg-transparent shadow-none focus-visible:ring-0 aria-invalid:ring-0 disabled:opacity-100 dark:bg-transparent [&::-ms-reveal]:hidden',
          className,
        )}
      />
      <button
        ref={eye}
        type="button"
        tabIndex={-1}
        data-slot="password-reveal"
        aria-label={name}
        aria-pressed={shown}
        aria-controls={id}
        data-hint={shown ? t(`passwordInput.hide.${what}`) : name}
        data-hint-keys={KEY_LABEL}
        aria-keyshortcuts={SHORTCUTS}
        disabled={props.disabled}
        // A click puts the focus in this field, or leaves it there with the
        // caret, never on the button: Enter then still sends the form.
        onMouseDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          if (document.activeElement !== input.current) input.current?.focus();
        }}
        onClick={toggle}
        className="grid w-9 shrink-0 place-items-center rounded-e-md text-muted-foreground outline-offset-[-2px] hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none"
      >
        {shown ? (
          <EyeOff aria-hidden className="size-4" strokeWidth={1.75} />
        ) : (
          <Eye aria-hidden className="size-4" strokeWidth={1.75} />
        )}
      </button>
    </div>
  );
}

export { PasswordInput };
