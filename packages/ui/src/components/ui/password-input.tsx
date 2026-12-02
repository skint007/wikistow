import { Eye, EyeOff } from 'lucide-react';
import * as React from 'react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

/**
 * A password or passphrase field with an eye button at its end that shows and
 * hides what is typed (#819). It starts hidden each time it is drawn, and goes
 * back to hidden when its form is sent. Each field has its own button, so a
 * "type it again" field still checks what was typed.
 *
 * Shown, it stays a credential field: the same `autoComplete`, and none of the
 * hints that keep password managers away from plain text fields.
 *
 * The button's name stays "Show password" and `aria-pressed` says whether it
 * is shown, as a toggle button should; the hint says what a click will do.
 * Clicking it leaves the focus in the field, so typing carries on.
 */
function PasswordInput({
  className,
  what = 'password',
  ref,
  ...props
}: Omit<React.ComponentProps<typeof Input>, 'type'> & {
  /** What the field holds, for the button's name: "Show passphrase". */
  what?: string;
}) {
  const [shown, setShown] = React.useState(false);
  const input = React.useRef<HTMLInputElement | null>(null);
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
    const form = input.current?.form;
    if (!form) return;
    const hide = () => setShown(false);
    form.addEventListener('submit', hide);
    form.addEventListener('reset', hide);
    return () => {
      form.removeEventListener('submit', hide);
      form.removeEventListener('reset', hide);
    };
  }, []);

  const setRefs = React.useCallback(
    (element: HTMLInputElement | null) => {
      input.current = element;
      if (typeof ref === 'function') return ref(element);
      if (ref) ref.current = element;
    },
    [ref],
  );

  const name = `Show ${what}`;
  return (
    <div data-slot="password-input" className="relative w-full min-w-0">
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
        // Edge draws its own eye on password fields; this one replaces it.
        className={cn('pe-10 [&::-ms-reveal]:hidden', className)}
      />
      <button
        type="button"
        aria-label={name}
        aria-pressed={shown}
        aria-controls={id}
        data-hint={shown ? `Hide ${what}` : name}
        disabled={props.disabled}
        // A click leaves the focus, and the caret, in the field.
        onMouseDown={(event) => {
          if (document.activeElement === input.current) event.preventDefault();
        }}
        onClick={() => {
          const element = input.current;
          if (element) selection.current = [element.selectionStart, element.selectionEnd];
          setShown((was) => !was);
        }}
        className="absolute inset-y-0 end-0 grid w-9 place-items-center rounded-e-md text-muted-foreground outline-offset-[-2px] hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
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
