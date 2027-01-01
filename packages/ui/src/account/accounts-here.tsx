// The accounts in the desktop app (#1883), as the account menu, the unlock
// page and the sign-in page list them, switching between them, and adding
// one. The app's main process keeps them (`DesktopBridge.accounts`); a
// browser has one account for each address, and draws none of this.
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AccountOpening, DesktopAccount } from '@wikistow/contracts';
import { UserPlus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Avatar } from '@/components/avatar';
import { FormMessage } from '@/components/layout/auth-card';
import { plainText } from '@/components/name';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { meQuery } from '../api';
import { signOutMarked } from '../auth/signing-out';
import { desktop } from '../desktop';
import { useT } from '../i18n';
import { formatLocale } from '../i18n/format';
import { shellText } from '../lib/shell-text';
import { createStore } from '../lib/store';
import { vaultStore } from '../vault/store';
import { ServerSignIn } from './server-sign-in';

/** Every account in the desktop app, and how many changes wait in each; none in a browser. */
export const accountsHereQuery = queryOptions({
  queryKey: ['desktop-accounts'],
  queryFn: () => desktop?.accounts() ?? [],
  enabled: desktop !== null,
  // Read again as each list shows: what waits in them changes.
  staleTime: 0,
});

/** The accounts these pages aren't, for a list of them. */
const useOthers = () => (useQuery(accountsHereQuery).data ?? []).filter(({ open }) => !open);

/** A server's address as short as it can be said. */
function hostOf(server: string): string {
  try {
    return new URL(server).host;
  } catch {
    return server;
  }
}

const accountName = ({ name, server }: Pick<DesktopAccount, 'name' | 'server'>) =>
  name ? plainText(name) : server ? hostOf(server) : shellText('accounts.unnamed');

// ---- Switching ----

type Said =
  /** **Add an account**. */
  | { kind: 'add' }
  /** One that can't be read for now, and what can be done with it. */
  | { kind: 'unread'; account: DesktopAccount }
  | { kind: 'said'; title: string; text?: string };

const dialog = createStore<Said | null>(null);
/** The account being switched to, until its pages show, or these stay. */
const switching = createStore<DesktopAccount | null>(null);

export const addAnAccount = () => dialog.set({ kind: 'add' });

/** How often a page that was typed in as it was left saves again before the person is told. */
const TRIES = 3;

/** Whether these pages are being left for another account's, which nothing else may end meanwhile. */
export const switchingAccounts = (): boolean => switching.get() !== null;

/** How leaving went, for pages that are still here: `signing-out` where a sign-out needs them. */
type Left = 'stayed' | 'signing-out' | AccountOpening;

/**
 * Leave for `slot`'s pages as a lock does: once what is being sent has
 * been, every editor has saved, or its question is answered. What a lock
 * lets go of without a word, as an unsent comment, is asked about too: a
 * switch is less plainly the end of it. The vault stays open until the
 * window has left, so a page that keeps it is as it was. The remembered
 * unlock stays too: it is how this account opens again.
 */
async function leaveFor(slot: string): Promise<Left> {
  // Loaded for a switch alone: it reaches much of the app.
  const { leftToFinish, lostByLeaving } = await import('../shell/new-version');
  for (let tries = 0; tries < TRIES; tries++) {
    const finished = await leftToFinish();
    // Told to go on over what would be lost: the window then leaves whatever its page says.
    let anyway = false;
    const ask = (question: string) => {
      const yes = window.confirm(question);
      anyway ||= yes;
      return yes;
    };
    const asked: { answer: Left } = { answer: 'stayed' };
    await vaultStore.requestLock(ask, {
      goOn: async () => {
        // Whatever was answered before, which was asked of something else.
        const loses = !finished || (await lostByLeaving());
        if (loses && !ask(shellText('accounts.unfinished'))) return false;
        // Its end deletes what these pages keep, so they stay for it.
        if (signOutMarked()) {
          asked.answer = 'signing-out';
          return false;
        }
        asked.answer = (await desktop?.openAccount(slot, anyway)) ?? 'unread';
        return false;
      },
    });
    // Typed in since it saved: that is saved too, then it leaves.
    if (asked.answer !== 'held') return asked.answer;
  }
  return 'held';
}

/** Switch to `account`. What it answers says whether these pages stayed as the person chose. */
export async function switchTo(account: DesktopAccount): Promise<'stayed' | 'left'> {
  if (switching.get()) return 'left';
  if (account.state === 'unread') {
    dialog.set({ kind: 'unread', account });
    return 'left';
  }
  switching.set(account);
  // The keys are wiped as the window leaves, not only let go of with its memory.
  const wipe = () => vaultStore.lock({ forget: false });
  window.addEventListener('pagehide', wipe);
  try {
    const answer = await leaveFor(account.slot);
    if (answer === 'stayed') return 'stayed';
    if (answer !== 'opened') {
      const said = { held: 'held', 'signing-out': 'leaving', unread: 'cantOpen' } as const;
      const text = shellText(`accounts.${said[answer]}`);
      dialog.set({ kind: 'said', title: accountName(account), text });
    }
    return 'left';
  } catch {
    dialog.set({
      kind: 'said',
      title: accountName(account),
      text: shellText('accounts.cantOpen'),
    });
    return 'left';
  } finally {
    window.removeEventListener('pagehide', wipe);
    switching.set(null);
  }
}

// ---- Lists ----

/** An account's lines under its name: who and where, and what is to know of it. */
function linesOf(account: DesktopAccount): { where: string[]; said: string[] } {
  const { state, email, server, notSent } = account;
  const waiting =
    notSent === null
      ? shellText('accounts.waitingUnknown')
      : notSent > 0
        ? shellText('accounts.waiting', { number: notSent.toLocaleString(formatLocale()) })
        : null;
  return {
    where: [email && plainText(email), server && hostOf(server)].filter(
      (line) => !!line,
    ) as string[],
    said:
      state === 'unread'
        ? [shellText('accounts.unread')]
        : [state === 'signed-out' ? shellText('accounts.signedOut') : null, waiting].filter(
            (line) => line !== null,
          ),
  };
}

/** What a row says to a screen reader, which reads no layout. */
const labelOf = (account: DesktopAccount) => {
  const { where, said } = linesOf(account);
  const name = accountName(account);
  const first = account.state === 'unread' ? name : shellText('accounts.switchTo', { name });
  return [first, ...where, ...said].join(', ');
};

function AccountRow({ account }: { account: DesktopAccount }) {
  const { where, said } = linesOf(account);
  return (
    <>
      {/* Initials: its picture is its own server's, which these pages can't ask. */}
      <Avatar name={account.name ?? ''} avatar={null} className="size-8 text-xs" />
      <span className="grid min-w-0 text-left">
        <span className="truncate font-bold">{accountName(account)}</span>
        {where.map((line) => (
          <span key={line} className="truncate text-xs font-normal text-muted-foreground">
            {line}
          </span>
        ))}
        {said.map((line) => (
          <span key={line} className="text-xs font-normal">
            {line}
          </span>
        ))}
      </span>
    </>
  );
}

/** The account menu's rows: the other accounts, and **Add an account**. */
export function AccountItems() {
  const { t } = useT('shell');
  const others = useOthers();
  if (!desktop) return null;
  return (
    <>
      <DropdownMenuSeparator />
      {others.length > 0 && (
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          {t('accounts.others')}
        </DropdownMenuLabel>
      )}
      {others.map((account) => (
        <DropdownMenuItem
          key={account.slot}
          aria-label={labelOf(account)}
          className="max-w-72"
          onSelect={() => void switchTo(account)}
        >
          <AccountRow account={account} />
        </DropdownMenuItem>
      ))}
      <DropdownMenuItem onSelect={addAnAccount}>
        <UserPlus strokeWidth={1.75} /> {t('accounts.add')}
      </DropdownMenuItem>
    </>
  );
}

/** The server of the account in use, in the account menu, once there are several to tell apart. */
export function OpenServer() {
  const { data = [] } = useQuery(accountsHereQuery);
  const server = data.find(({ open }) => open)?.server;
  if (data.length < 2 || !server) return null;
  return <span className="block text-xs font-normal text-muted-foreground">{hostOf(server)}</span>;
}

/** The other accounts under a page that has none open, as the unlock and sign-in pages. Nothing without any. */
export function OtherAccounts() {
  const { t } = useT('shell');
  const others = useOthers();
  const going = switching.use();
  if (others.length === 0) return null;
  return (
    <section aria-labelledby="other-accounts" className="mt-6 grid gap-1 border-t pt-4">
      <h2 id="other-accounts" className="text-sm font-bold text-muted-foreground">
        {t('accounts.others')}
      </h2>
      <ul className="-mx-2 grid">
        {others.map((account) => (
          <li key={account.slot}>
            <Button
              type="button"
              variant="ghost"
              aria-label={labelOf(account)}
              disabled={going !== null}
              onClick={() => void switchTo(account)}
              className="h-auto w-full justify-start gap-3 px-2 py-2 text-sm"
            >
              <AccountRow account={account} />
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * On the sign-in page of an account that is signed out but still here:
 * whose it is and what waits in it, and **Remove from this computer**.
 */
export function SignedOutHere() {
  const { t } = useT('shell');
  const { data = [] } = useQuery(accountsHereQuery);
  const account = data.find(({ open }) => open);
  if (!account?.name || account.state !== 'signed-out') return null;
  const waiting = linesOf({ ...account, state: 'signed-in' }).said;
  return (
    <div className="grid gap-2 text-sm">
      <p>{t('accounts.signedOutText', { name: accountName(account) })}</p>
      {waiting.map((line) => (
        <p key={line} className="font-bold">
          {line}
        </p>
      ))}
      <RemoveAccount account={account} />
    </div>
  );
}

function RemoveAccount({ account, onDone }: { account: DesktopAccount; onDone?: () => void }) {
  const { t } = useT('shell');
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  async function remove() {
    const text = [
      t('accounts.removeText', { name: accountName(account) }),
      ...(account.notSent === 0 ? [] : [t('accounts.removeWaiting')]),
    ].join('\n\n');
    if (!window.confirm(text)) return;
    setBusy(true);
    const gone = await desktop?.removeAccount(account.slot).catch(() => false);
    setBusy(false);
    onDone?.();
    void queryClient.invalidateQueries({ queryKey: accountsHereQuery.queryKey });
    if (!gone)
      dialog.set({
        kind: 'said',
        title: accountName(account),
        text: shellText('accounts.removeFailed'),
      });
  }
  return (
    <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void remove()}>
      {t('accounts.remove')}
    </Button>
  );
}

// ---- What is said over any page ----

/** Mounted once, over every page: **Add an account**, and what switching has to say. */
export function AccountDialogs() {
  return desktop ? <Dialogs /> : null;
}

function Dialogs() {
  const { t } = useT('shell');
  const shown = dialog.use();
  const close = () => dialog.set(null);
  return (
    <>
      <Switching />
      <Dialog open={shown !== null} onOpenChange={(open) => !open && close()}>
        {shown && (
          // A click back into the app from the browser isn't giving up.
          <DialogContent closesOnBackdrop={shown.kind !== 'add'}>
            {shown.kind === 'add' ? (
              <AddAccount onDone={close} />
            ) : (
              <>
                <DialogHeader>
                  <DialogTitle>
                    {shown.kind === 'unread' ? accountName(shown.account) : shown.title}
                  </DialogTitle>
                  <DialogDescription>
                    {shown.kind === 'unread' ? t('accounts.unreadText') : shown.text}
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  {shown.kind === 'unread' && (
                    <RemoveAccount account={shown.account} onDone={close} />
                  )}
                  <Button type="button" onClick={close}>
                    {t('dialog.close')}
                  </Button>
                </DialogFooter>
              </>
            )}
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}

/** How long a switch may take before the app says it is on it: most are done by then. */
const SAY_AFTER_MS = 400;

function Switching() {
  const { t } = useT('shell');
  const going = switching.use();
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!going) return setLate(false);
    const timer = setTimeout(() => setLate(true), SAY_AFTER_MS);
    return () => clearTimeout(timer);
  }, [going]);
  return (
    <p
      role="status"
      className="pointer-events-none fixed inset-x-0 bottom-6 z-50 mx-auto w-fit max-w-[90vw]"
    >
      {going && late && (
        <span className="block rounded-md border bg-popover px-4 py-2 text-sm text-popover-foreground shadow-md">
          {t('accounts.switching', { name: accountName(going) })}
        </span>
      )}
    </p>
  );
}

const sameServer = (typed: string, server: string | null) => {
  try {
    return server !== null && new URL(typed.trim()).origin === server;
  } catch {
    return false;
  }
};

/**
 * **Add an account**: over the pages open, which stay as they are, so
 * giving up costs nothing. Signed in, the app switches to it.
 */
function AddAccount({ onDone }: { onDone: () => void }) {
  const { t } = useT('shell');
  const queryClient = useQueryClient();
  const { data: accounts = [] } = useQuery(accountsHereQuery);

  async function added(account: DesktopAccount) {
    onDone();
    void queryClient.invalidateQueries({ queryKey: accountsHereQuery.queryKey });
    const name = accountName(account);
    // The browser was signed in as the one open: said, as nothing else shows it.
    if (account.open) {
      // Its session had ended meanwhile, and these pages with it: they start afresh.
      if (queryClient.getQueryData(meQuery.queryKey) === null) return location.assign('/');
      dialog.set({
        kind: 'said',
        title: t('accounts.already', { name }),
        text: t('accounts.alreadyHow', { button: t('accounts.useAnother') }),
      });
    } else if ((await switchTo(account)) === 'stayed') {
      dialog.set({ kind: 'said', title: name, text: shellText('accounts.added', { name }) });
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('accounts.add')}</DialogTitle>
        <DialogDescription>{t('accounts.addHint')}</DialogDescription>
      </DialogHeader>
      <div className="pt-4">
        <ServerSignIn
          server=""
          signIn={(server) => desktop!.addAccount(server)}
          onDone={added}
          hint={(typed) => {
            const there = accounts.find(({ server }) => sameServer(typed, server));
            return (
              there && (
                <FormMessage tone="notice">
                  {t('accounts.sameServer', {
                    name: accountName(there),
                    button: t('accounts.useAnother'),
                  })}
                </FormMessage>
              )
            );
          }}
        />
      </div>
    </>
  );
}
