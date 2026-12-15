import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import {
  autoLockChoice,
  closeBrowser,
  kept,
  keyStores,
  onLink,
  onReturn,
  openedBy,
  openInBrowser,
  owedDeclines,
  pagesLibrary,
  phoneCheck,
  phoneLanguage,
  send,
  sessionSecret,
  sha256,
  signingOutNote,
  signInTools,
  vaultLibrary,
} from './src/device';
import { AccountScreen } from './src/screens/AccountScreen';
import { forgetShares } from './src/shares-in';
import { RecoveryScreen } from './src/screens/RecoveryScreen';
import { ChecksScreen } from './src/screens/ChecksScreen';
import { SignInScreen } from './src/screens/SignInScreen';
import { signOutSession } from '@wikistow/client/app-sign-in';
import {
  endSession,
  noteSigningOut,
  finishLeftOver,
  keepSession,
  type Leaving,
  SERVER_WAIT_MS,
  startingSession,
  storeTurns,
  type Session,
} from './src/session';
import { isReturnLink } from './src/sign-in';
import { type VaultTools } from './src/screens/VaultPanel';
import { ready } from './src/sodium';
import { forget } from './src/unlock';
import { colors } from './src/theme';
import { wordsFor } from './src/words';

/** The link that opens the checks in place of the app (docs/mobile.md). */
const CHECKS_LINK = 'wikistow://checks';

type Showing =
  | { screen: 'starting' }
  /** `run` counts the times the checks' link was opened: each runs them afresh. */
  | { screen: 'checks'; run: number }
  /** `notice` says why the person is asked to sign in, when there is a reason. */
  | { screen: 'sign-in'; notice?: 'signedOut' | 'expired'; keptFor?: string; notSent?: boolean }
  /** `id` names the screen: a session whose cookie the server replaced is still the same one. */
  | { screen: 'account'; session: Session; id: number };

export default function App() {
  const [showing, setShowing] = useState<Showing>({ screen: 'starting' });
  const screens = useRef(0);
  const words = useMemo(() => wordsFor(phoneLanguage()), []);
  const vault = useMemo<VaultTools>(
    () => ({
      send,
      library: vaultLibrary,
      stores: keyStores(words.unlock.prompt),
      check: phoneCheck,
      openInBrowser,
      autoLock: autoLockChoice,
      declined: owedDeclines,
    }),
    [words],
  );

  // Says a sign-out was begun, outside the secure store, until it is done.
  const note = useMemo(() => signingOutNote(), []);
  const leaving = useMemo<Leaving>(
    () => ({
      // The remembered key goes with the session: the next sign-in asks for the passphrase.
      forgetKey: () => forget(vault.stores),
      // Signing out deletes everything kept (ADR 0009, decision 10). The
      // server ending the session keeps the pages, sealed, for the same
      // account's next sign-in: only what opens them offline goes.
      forgetKept: (byServer) => {
        // What other apps shared and the phone hasn't saved goes too (#1046).
        forgetShares();
        return byServer ? kept.forgetMe() : kept.forgetAll();
      },
      tellServer: (session) =>
        void signOutSession(
          session.server,
          session.cookie,
          AbortSignal.timeout(SERVER_WAIT_MS),
          send,
        ).catch(() => {}),
    }),
    [vault],
  );

  useEffect(() => {
    void (async () => {
      const opened = await openedBy();
      if (opened?.startsWith(CHECKS_LINK)) {
        setShowing({ screen: 'checks', run: 0 });
        return;
      }
      // libsodium makes the sign-in's random bytes, so it is loaded first.
      await ready;
      // What startup finds goes on screen only if nothing else did meanwhile, as the checks.
      const show = (next: Showing) => setShowing((now) => (now.screen === 'starting' ? next : now));
      // A sign-out's delete of what was kept that didn't finish, first.
      await kept.finishClearing();
      const session = await startingSession(sessionSecret, note, sha256, leaving);
      if (session) return show({ screen: 'account', session, id: ++screens.current });
      const keptFor = (await kept.whose())?.name;
      // Changes made offline among them, which signing in as someone else
      // deletes too (ADR 0009, decision 10): one that can't be counted warns.
      const notSent = keptFor ? (await kept.changesNotSent()) !== 0 : false;
      const whose = { ...(keptFor && { keptFor }), ...(notSent && { notSent }) };
      // Opened by a sign-in link, with no sign-in here to take it.
      if (opened && isReturnLink(opened)) {
        show({ screen: 'sign-in', notice: 'expired', ...whose });
      } else show({ screen: 'sign-in', ...whose });
    })();
    // The checks' link, while the app is running.
    return onLink((link) => {
      if (link.startsWith(CHECKS_LINK)) {
        setShowing((now) => ({ screen: 'checks', run: now.screen === 'checks' ? now.run + 1 : 0 }));
      }
    });
    // Both are made once, so this runs once.
  }, [note, leaving]);

  const keep = useCallback(
    async (session: Session) => {
      // What an earlier sign-out left undone, before a new session is kept:
      // failing, the sign-in isn't kept, and the person is asked to start again.
      if (!(await finishLeftOver(note, leaving))) throw new Error('A sign-out isn’t finished');
      await keepSession(sessionSecret, session);
      // From the sign-in screen only: the checks may have been opened meanwhile.
      setShowing((now) =>
        now.screen === 'sign-in' ? { screen: 'account', session, id: ++screens.current } : now,
      );
    },
    [note, leaving],
  );

  // The secure store's session, written and cleared one at a time (#1264).
  const turns = useMemo(
    () => storeTurns(sessionSecret, (session) => leaving.tellServer(session)),
    [leaving],
  );

  /** The account screen's session is over: forgets it, then asks to sign in. */
  const signedOut = useCallback(
    async (session: Session, byServer: boolean) => {
      // Forgotten before the screen changes, so the person isn't shown as
      // signed out while the phone still has the session, with the
      // remembered vault key. Noted first, where nothing waits: on iOS the
      // clearing can wait behind an open Face ID prompt, and an app closed
      // meanwhile, or a store that wouldn't clear, finishes the sign-out at
      // the next start (`endSession`, `startingSession`).
      // Noted at once, before the turn, which can wait on a store write.
      // From now on no new cookie for it is kept, and its clearing waits
      // for one being kept now, which it then clears.
      noteSigningOut(note, session, sha256, byServer);
      await turns.leave(session, () =>
        endSession(sessionSecret, note, session, sha256, leaving, byServer),
      );
      const keptFor = (await kept.whose())?.name;
      const notSent = keptFor ? (await kept.changesNotSent()) !== 0 : false;
      setShowing((now) =>
        now.screen === 'account' && now.session === session
          ? {
              screen: 'sign-in',
              ...(byServer && { notice: 'signedOut' as const }),
              ...(keptFor && { keptFor }),
              ...(notSent && { notSent }),
            }
          : now,
      );
    },
    [note, leaving, turns],
  );

  return (
    <SafeAreaProvider style={styles.app}>
      {showing.screen === 'starting' && (
        <View style={styles.starting}>
          <ActivityIndicator color={colors.primary} />
        </View>
      )}
      {showing.screen === 'checks' && <ChecksScreen key={showing.run} />}
      {showing.screen === 'sign-in' && (
        <SignInScreen
          words={words}
          tools={signInTools}
          keep={keep}
          closeBrowser={closeBrowser}
          onLink={onLink}
          openInBrowser={openInBrowser}
          {...(showing.notice && { notice: { why: showing.notice } })}
          {...(showing.keptFor && { keptFor: showing.keptFor })}
          {...(showing.notSent && { notSent: true })}
        />
      )}
      {showing.screen === 'account' && (
        <AccountScreen
          // A new session is a new screen: nothing of the last one's carries over.
          key={showing.id}
          words={words}
          session={showing.session}
          send={send}
          signedOut={(byServer) => void signedOut(showing.session, byServer)}
          noteSignedOut={() => void noteSigningOut(note, showing.session, sha256, true)}
          onReturn={onReturn}
          vault={vault}
          pagesLibrary={pagesLibrary}
          kept={kept}
          keepSwapped={turns.keep}
        />
      )}
      {/* Over everything: what couldn't be saved, until copied or discarded. */}
      <RecoveryScreen words={words} />
      <StatusBar style="dark" />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  app: { flex: 1, backgroundColor: colors.background },
  starting: { flex: 1, justifyContent: 'center' },
});
