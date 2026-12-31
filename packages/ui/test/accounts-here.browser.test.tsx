// The desktop app's list of accounts (#1883): switching leaves as a lock
// does, a page that isn't saved stays, and adding one or giving up changes
// nothing of the others.
import type { AccountOpening, DesktopAccount } from '@wikistow/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';

// The app reads its bridge as it loads.
const bridge = vi.hoisted(() => {
  const given: Record<string, unknown> = {};
  window.wikistowDesktop = given as never;
  return given;
});
const { AccountDialogs, addAnAccount, OtherAccounts, SignedOutHere } =
  await import('../src/account/accounts-here.tsx');
const { whileSigningOut } = await import('../src/auth/signing-out.ts');
const { vaultStore } = await import('../src/vault/store.ts');

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.restoreAllMocks();
});

const account = (fields: Partial<DesktopAccount>): DesktopAccount => ({
  slot: 'wikistow',
  open: false,
  state: 'signed-in',
  server: 'https://home.example.com',
  name: 'Sam',
  email: 'sam@example.com',
  notSent: 0,
  ...fields,
});
const SAM = account({ open: true });
const KIM = account({
  slot: 'a1',
  name: 'Kim',
  email: 'kim@example.com',
  server: 'https://work.example.com',
  notSent: 2,
});

async function mount(
  accounts: DesktopAccount[],
  answers: AccountOpening[] = ['opened'],
  signedOut = false,
) {
  const calls = {
    openAccount: vi.fn(async (_slot: string, _anyway: boolean) => answers.shift() ?? 'opened'),
    addAccount: vi.fn((_server: string): Promise<DesktopAccount> => new Promise(() => {})),
    cancelSignIn: vi.fn(async () => {}),
    removeAccount: vi.fn(async (_slot: string) => true),
    forgetVault: vi.fn(async () => {}),
  };
  Object.assign(bridge, { accounts: async () => accounts, ...calls });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        {signedOut && <SignedOutHere />}
        <OtherAccounts />
        <AccountDialogs />
      </QueryClientProvider>,
    ),
  );
  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  return { ...calls, container };
}

const button = (name: RegExp) => {
  const found = [...document.querySelectorAll('button')].find((each) =>
    name.test(each.getAttribute('aria-label') ?? each.textContent ?? ''),
  );
  if (!found) throw new Error(`No button ${name}`);
  return found;
};
/** Press the button named so, once it shows. */
async function press(name: RegExp) {
  await expect.poll(() => button(name).disabled).toBe(false);
  await act(async () => button(name).click());
}
const shown = () => document.body.textContent ?? '';

it('lists the others with their server and what waits in them, and none with one account', async () => {
  const { container } = await mount([SAM, KIM]);
  await expect.poll(() => container.textContent).toContain('Kim');
  expect(button(/Kim/).getAttribute('aria-label')).toBe(
    'Switch to Kim, kim@example.com, work.example.com, Changes not sent: 2',
  );
  expect(container.textContent).not.toContain('sam@example.com');
  cleanups.pop()!();

  const alone = await mount([SAM]);
  expect(alone.container.textContent).not.toContain('Other accounts');
});

it('saves before it leaves, again for what is typed meanwhile, and keeps the remembered unlock', async () => {
  const { openAccount, forgetVault } = await mount([SAM, KIM]);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  const order: string[] = [];
  let typed = true;
  openAccount.mockImplementation(async () => {
    order.push('left');
    // As the page's own `beforeunload` answers.
    return typed ? 'held' : 'opened';
  });
  // An editor, typed in once more after its first save.
  cleanups.push(
    vaultStore.guardLock(
      async () => {
        typed = order.length === 0;
        order.push('saved');
        return true;
      },
      () => typed,
    ),
  );
  const open = vaultStore.epoch();
  await press(/Switch to Kim/);
  await expect.poll(() => order).toEqual(['saved', 'left', 'saved', 'left']);
  expect(openAccount).toHaveBeenLastCalledWith('a1', false);
  // Nobody is asked to lose what one more save keeps.
  expect(confirm).not.toHaveBeenCalled();
  // The window leaves with the vault open; these pages, still here in a test, never locked it.
  expect(vaultStore.epoch()).toBe(open);
  expect(forgetVault).not.toHaveBeenCalled();
});

it('stays where it was when the person says no, or it still isn’t saved', async () => {
  const { openAccount } = await mount([SAM, KIM], ['held', 'held', 'held']);
  const refuse = vaultStore.guardLock(async (ask) => ask('Lose it?'));
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  const open = vaultStore.epoch();
  await press(/Switch to Kim/);
  await expect.poll(() => confirm.mock.calls).toEqual([['Lose it?']]);
  refuse();
  expect(openAccount).not.toHaveBeenCalled();

  await expect.poll(() => button(/Kim/).disabled).toBe(false);
  await press(/Switch to Kim/);
  await expect.poll(shown).toContain('isn’t saved yet, so WikiStow stayed on this account');
  expect(openAccount).toHaveBeenCalledTimes(3);
  expect(vaultStore.epoch()).toBe(open);
  await press(/^Close$/);
});

it('leaves over what a person chose to lose, asked once', async () => {
  const { openAccount } = await mount([SAM, KIM]);
  cleanups.push(vaultStore.guardLock(async (ask) => ask('Lose it?')));
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  await press(/Switch to Kim/);
  // The page still holds what isn't saved, so the window is told to leave anyway.
  await expect.poll(() => openAccount.mock.calls).toEqual([['a1', true]]);
  expect(confirm.mock.calls).toEqual([['Lose it?']]);
});

it('asks about what a lock lets go of without a word', async () => {
  const { openAccount } = await mount([SAM, KIM]);
  // As a comment typed and not sent: its guard lets the lock go on.
  cleanups.push(
    vaultStore.guardLock(
      async () => true,
      () => true,
      { silent: true },
    ),
  );
  // Asked whatever was answered to another question before.
  cleanups.push(vaultStore.guardLock(async (ask) => ask('Leave the file out?')));
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(true).mockReturnValue(false);
  await press(/Switch to Kim/);
  await expect.poll(() => confirm.mock.calls.length).toBe(2);
  expect(confirm.mock.calls[1]?.[0]).toContain('such as a comment');
  expect(openAccount).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);
  await press(/Switch to Kim/);
  await expect.poll(() => openAccount.mock.calls).toEqual([['a1', true]]);
});

it('waits for a sign-out to be over, whose end needs these pages', async () => {
  const { openAccount } = await mount([SAM, KIM]);
  let over = () => {};
  const signingOut = whileSigningOut(async ({ begin }) => {
    await begin();
    await new Promise<void>((resolve) => (over = resolve));
  });
  await press(/Switch to Kim/);
  await expect.poll(shown).toContain('WikiStow is signing out');
  expect(openAccount).not.toHaveBeenCalled();
  await press(/^Close$/);
  over();
  await signingOut;
  await press(/Switch to Kim/);
  await expect.poll(() => openAccount.mock.calls.length).toBe(1);
});

it('says why an account can’t be read, and removes it only when told to', async () => {
  const unread = account({ slot: 'a2', state: 'unread', name: 'Kim', notSent: null });
  const { openAccount, removeAccount } = await mount([SAM, unread]);
  await press(/^Kim, .*Can’t be read right now/);
  expect(shown()).toContain('Nothing was deleted');
  expect(openAccount).not.toHaveBeenCalled();
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  await press(/Remove from this computer/);
  expect(confirm.mock.calls[0]?.[0]).toContain('may not have been saved yet');
  expect(removeAccount).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);
  await press(/Remove from this computer/);
  expect(removeAccount).toHaveBeenCalledWith('a2');
});

it('adds an account and switches to it, and gives up with nothing changed', async () => {
  const { addAccount, cancelSignIn, openAccount } = await mount([SAM, KIM]);
  await act(async () => addAnAccount());
  const type = (value: string) =>
    act(async () => {
      const field = document.querySelector<HTMLInputElement>('#server')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  await type('https://home.example.com/');
  expect(shown()).toContain('may still be signed in there as Sam');
  await press(/Sign in with your browser/);
  await expect.poll(() => addAccount.mock.calls).toEqual([['https://home.example.com/']]);
  // Closed while the browser has it: given up, not left waiting unseen.
  await press(/^Close$/);
  expect(cancelSignIn).toHaveBeenCalledOnce();
  expect(openAccount).not.toHaveBeenCalled();

  addAccount.mockResolvedValueOnce(SAM).mockResolvedValueOnce({ ...KIM, slot: 'a9' });
  await act(async () => addAnAccount());
  await type('https://home.example.com');
  await press(/Sign in with your browser/);
  await expect.poll(shown).toContain('Sam is already on this computer');
  expect(openAccount).not.toHaveBeenCalled();
  await press(/^Close$/);

  await act(async () => addAnAccount());
  await type('https://work.example.com');
  await press(/Sign in with your browser/);
  await expect.poll(() => openAccount.mock.calls).toEqual([['a9', false]]);
});

it('says on its own sign-in page what a signed-out account still has here', async () => {
  const { container } = await mount([{ ...SAM, state: 'signed-out', notSent: 1 }, KIM], [], true);
  await expect.poll(() => container.textContent).toContain('Sam is signed out here');
  expect(container.textContent).toContain('Changes not sent: 1');
});
