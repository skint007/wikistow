import { useQuery, type QueryClient } from '@tanstack/react-query';
import { createFileRoute, Outlet, redirect, useNavigate, useRouter } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { meQuery } from '../api';
import { ReauthProvider } from '../auth/reauth';
import { keptFor } from '../data/kept-store';
import { desktop } from '../desktop';
import { AppShell } from '../shell/app-shell';
import { takeHeldSearch, withoutSearchHash } from '../shell/search-link';
import { SessionError } from '../shell/session-error';
import { idleTooLong, useIdleLock } from '../vault/idle-lock';
import { restoreInTab } from '../vault/open';
import { forgetKeptUnlock, vaultStore } from '../vault/store';

// Whose answers each cache holds.
const cachedFor = new WeakMap<QueryClient, string>();

/** Everything behind sign-in. A session that ends (sign-out, suspension) returns here to sign-in. */
export const Route = createFileRoute('/_app')({
  beforeLoad: async ({ context, location }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (!me) {
      // The session ended while nobody was here (revoked from another
      // device, say): the kept unlock goes with it.
      await forgetKeptUnlock();
      // A search the address asks for isn't kept for whoever signs in.
      throw redirect({
        to: '/sign-in',
        search: { redirect: withoutSearchHash(location.href, { hold: false }) },
      });
    }
    // Someone else's answers go before anything of this account's is shown (#1709).
    const before = cachedFor.get(context.queryClient);
    if (before !== undefined && before !== me.account.id) {
      context.queryClient.removeQueries({
        type: 'inactive',
        predicate: ({ queryKey }) => queryKey[0] !== meQuery.queryKey[0],
      });
      // So does a search a link asked them for.
      takeHeldSearch();
    }
    cachedFor.set(context.queryClient, me.account.id);
    // What's kept for offline is this account's, or goes, before any session reads it.
    await keptFor(me.account);
    // After a refresh, a browser tab opens the vault it kept, whichever page
    // it is on, unless it was left idle past the lock delay. The desktop app
    // opens a remembered one on the unlock page.
    if (!desktop && me.identity && vaultStore.get().status === 'locked') {
      if (idleTooLong()) await forgetKeptUnlock();
      else await restoreInTab(me.account.id);
    }
  },
  component: AppLayout,
  // The session check got no answer, or not WikiStow's, or the server failed (#257).
  errorComponent: SessionError,
});

function AppLayout() {
  // Always re-checked when the tab comes back into view, and every minute, so a
  // session ended elsewhere (sign-out, suspension) is noticed promptly.
  const { data: me, isError } = useQuery({ ...meQuery, staleTime: 0, refetchInterval: 60_000 });
  const navigate = useNavigate();
  const router = useRouter();
  const accountId = me?.account.id;
  // Whose pages these are. Once someone else is signed in, or that is being
  // asked again as another tab signed out or in (`AppShell`), none is shown,
  // and what a page held goes with it, such as a recovery key (#1709).
  const [whose, setWhose] = useState(accountId);

  // Only losing the session triggers this: the page that was open is read
  // once, not tracked, so the redirect never nests itself.
  useEffect(() => {
    if (me !== null) return;
    vaultStore.lock();
    void navigate({
      to: '/sign-in',
      search: { redirect: withoutSearchHash(router.state.location.href, { hold: false }) },
    });
  }, [me, navigate, router]);
  // Someone else signed in elsewhere in the browser: start over as theirs, on
  // their own home. The vault is locked by now (`signedInAs`).
  useEffect(() => {
    if (accountId === undefined || accountId === whose) return;
    void navigate({ to: '/', replace: true }).finally(() => setWhose(accountId));
  }, [accountId, whose, navigate]);
  // Asked again with no answer, nor one kept: the page that says so, and tries
  // again. On home, as whoever it turns out to be starts there.
  const unanswered = me === undefined && isError;
  useEffect(() => {
    if (unanswered) void navigate({ to: '/', replace: true });
  }, [unanswered, navigate]);
  // Locks after the delay chosen in Settings with nobody using the app.
  useIdleLock();
  if (!me || accountId !== whose) return null;

  return (
    <ReauthProvider>
      <AppShell>
        <Outlet />
      </AppShell>
    </ReauthProvider>
  );
}
