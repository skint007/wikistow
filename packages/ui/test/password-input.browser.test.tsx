import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { userEvent } from 'vite-plus/test/browser/context';
import { afterEach, expect, it } from 'vite-plus/test';
import { Field } from '../src/components/form/field.tsx';
import { PasswordInput } from '../src/components/ui/password-input.tsx';

// Password and passphrase fields show what is typed on request (#819).

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let unmount = () => {};
afterEach(() => unmount());

async function mount(node: React.ReactNode) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(node));
  unmount = () => {
    act(() => root.unmount());
    container.remove();
  };
}

const field = (id: string) => document.getElementById(id) as HTMLInputElement;
const eye = (id: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-controls="${id}"]`)!;

function TwoFields({ onSent }: { onSent: (form: FormData) => void }) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSent(new FormData(event.currentTarget));
      }}
    >
      <Field
        id="passphrase"
        name="passphrase"
        label="Vault passphrase"
        type="password"
        autoComplete="new-password"
      />
      <Field
        id="repeat"
        name="repeat"
        label="Repeat passphrase"
        type="password"
        autoComplete="new-password"
      />
      <Field id="after" name="after" label="After" />
      <button type="submit">Send</button>
    </form>
  );
}

it('shows one field at a time and stays a credential field', async () => {
  await mount(<TwoFields onSent={() => {}} />);
  const button = eye('passphrase');
  expect(field('passphrase').type).toBe('password');
  expect(button.getAttribute('aria-label')).toBe('Show passphrase');
  expect(button.getAttribute('aria-pressed')).toBe('false');
  expect(button.type).toBe('button');

  await act(() => userEvent.click(button));
  expect(field('passphrase').type).toBe('text');
  expect(button.getAttribute('aria-pressed')).toBe('true');
  // The name stays; the pressed state and the hint say what it does now.
  expect(button.getAttribute('aria-label')).toBe('Show passphrase');
  expect(button.dataset.hint).toBe('Hide passphrase');
  // The repeat field still hides what is typed in it.
  expect(field('repeat').type).toBe('password');
  // Password managers see the same field.
  expect(field('passphrase').autocomplete).toBe('new-password');
  expect(field('passphrase').hasAttribute('data-1p-ignore')).toBe(false);
  expect(field('passphrase').hasAttribute('data-lpignore')).toBe(false);

  await act(() => userEvent.click(button));
  expect(field('passphrase').type).toBe('password');
});

it('keeps the focus in the field when clicked, and Tab goes on to the next field', async () => {
  await mount(<TwoFields onSent={() => {}} />);
  await act(() => userEvent.click(field('passphrase')));
  await act(() => userEvent.keyboard('secret words'));
  await act(() => userEvent.click(eye('passphrase')));
  expect(document.activeElement).toBe(field('passphrase'));
  await act(() => userEvent.keyboard(' more'));
  expect(field('passphrase').value).toBe('secret words more');

  // From the keyboard: Tab goes straight on, so a passphrase typed again
  // lands in the repeat field and no space presses the eye.
  await act(() => userEvent.tab());
  expect(document.activeElement).toBe(field('repeat'));
  await act(() => userEvent.keyboard('secret words more'));
  expect(field('repeat').value).toBe('secret words more');
  expect(field('repeat').type).toBe('password');

  // Ctrl+Shift+Space in the field shows and hides it, the caret where it was.
  expect(field('repeat').getAttribute('aria-keyshortcuts')).toBe('Control+Shift+Space Alt+F8');
  await act(() => userEvent.keyboard('{Control>}{Shift>}{Space}{/Shift}{/Control}'));
  expect(field('repeat').type).toBe('text');
  expect(eye('repeat').getAttribute('aria-pressed')).toBe('true');
  await act(() => userEvent.keyboard('!'));
  expect(field('repeat').value).toBe('secret words more!');
  // Alt+F8 too, as Edge's own eye, where the desktop leaves it to the page.
  await act(() => userEvent.keyboard('{Alt>}{F8}{/Alt}'));
  expect(field('repeat').type).toBe('password');
  // A space alone types a space.
  await act(() => userEvent.keyboard(' '));
  expect(field('repeat').value).toBe('secret words more! ');
  expect(field('repeat').type).toBe('password');

  // A click on another field's eye moves the focus there, not onto the button.
  await act(() => userEvent.click(eye('passphrase')));
  expect(document.activeElement).toBe(field('passphrase'));
  expect(eye('repeat').tabIndex).toBe(-1);
});

it('sends with Enter in the field, and hides again when sent', async () => {
  const sent: FormData[] = [];
  await mount(<TwoFields onSent={(form) => sent.push(form)} />);
  await act(() => userEvent.click(eye('repeat')));
  await act(() => userEvent.click(field('passphrase')));
  await act(() => userEvent.keyboard('one two three'));
  await act(() => userEvent.click(eye('passphrase')));
  expect(field('passphrase').type).toBe('text');
  await act(() => userEvent.keyboard('{Enter}'));
  expect(sent).toHaveLength(1);
  expect(sent[0]?.get('passphrase')).toBe('one two three');
  expect(field('passphrase').type).toBe('password');
  expect(field('repeat').type).toBe('password');
  expect(eye('passphrase').getAttribute('aria-pressed')).toBe('false');
});

it('starts hidden each time it is shown', async () => {
  function Toggle() {
    const [open, setOpen] = useState(true);
    return (
      <>
        <button type="button" onClick={() => setOpen(!open)}>
          Toggle
        </button>
        {open && <PasswordInput id="pw" aria-label="Password" autoComplete="current-password" />}
      </>
    );
  }
  await mount(<Toggle />);
  await act(() => userEvent.click(eye('pw')));
  expect(field('pw').type).toBe('text');
  const toggle = document.querySelector<HTMLButtonElement>('button:not([aria-controls])')!;
  await act(() => userEvent.click(toggle));
  await act(() => userEvent.click(toggle));
  expect(field('pw').type).toBe('password');
  expect(eye('pw').getAttribute('aria-label')).toBe('Show password');
});

it('passes its ref on, and is disabled with its field', async () => {
  let held: HTMLInputElement | null = null;
  await mount(
    <PasswordInput
      id="pw"
      aria-label="Password"
      disabled
      ref={(element: HTMLInputElement | null) => {
        held = element;
      }}
    />,
  );
  expect(held).toBe(field('pw'));
  expect(eye('pw').disabled).toBe(true);
});

it('hides again when another button sends it, in a form or a `data-sends` group', async () => {
  await mount(
    <>
      <form onSubmit={(event) => event.preventDefault()}>
        <PasswordInput id="secret" aria-label="Secret" what="secret" />
        <PasswordInput id="other" aria-label="Other" />
        <button type="button">Send test email</button>
      </form>
      <div data-sends>
        <PasswordInput id="two-factor" aria-label="Password" autoComplete="current-password" />
        <button type="button">New backup codes</button>
      </div>
    </>,
  );
  const button = (name: string) =>
    [...document.querySelectorAll('button')].find((b) => b.textContent === name)!;

  await act(() => userEvent.click(eye('secret')));
  // Another field's eye leaves it shown.
  await act(() => userEvent.click(eye('other')));
  expect(field('secret').type).toBe('text');
  await act(() => userEvent.click(button('Send test email')));
  expect(field('secret').type).toBe('password');
  expect(field('other').type).toBe('password');

  await act(() => userEvent.click(eye('two-factor')));
  expect(field('two-factor').type).toBe('text');
  await act(() => userEvent.click(button('New backup codes')));
  expect(field('two-factor').type).toBe('password');
});

it('keeps the eye outside the field, where a password manager puts its icon', async () => {
  await mount(<PasswordInput id="pw" aria-label="Password" autoComplete="current-password" />);
  const box = field('pw').getBoundingClientRect();
  const button = eye('pw').getBoundingClientRect();
  expect(button.left).toBeGreaterThanOrEqual(box.right - 0.5);
});

it('stays shown when the browser refuses to send the form', async () => {
  const sent: FormData[] = [];
  await mount(
    <form
      onSubmit={(event) => {
        event.preventDefault();
        sent.push(new FormData(event.currentTarget));
      }}
    >
      <PasswordInput id="first" aria-label="Vault passphrase" what="passphrase" />
      <PasswordInput id="again" aria-label="Repeat passphrase" what="passphrase" required />
      <button type="submit">Create vault</button>
    </form>,
  );
  await act(() => userEvent.click(eye('first')));
  const create = [...document.querySelectorAll('button')].find(
    (b) => b.textContent === 'Create vault',
  )!;
  await act(() => userEvent.click(create));
  expect(sent).toHaveLength(0);
  expect(field('first').type).toBe('text');
});
