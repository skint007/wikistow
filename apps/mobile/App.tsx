import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import {
  closeBrowser,
  keyStores,
  onLink,
  onReturn,
  openedBy,
  openInBrowser,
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
import { ChecksScreen } from './src/screens/ChecksScreen';
import { SignInScreen } from './src/screens/SignInScreen';
import { signOutSession } from '@wikistow/client/app-sign-in';
import {
  clearSigningOut,
  forgetSession,
  keepSession,
  keptSession,
  noteSigningOut,
  SERVER_WAIT_MS,
  signingOut,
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
  | { screen: 'sign-in'; notice?: 'signedOut' | 'expired' }
  | { screen: 'account'; session: Session };

export default function App() {
  const [showing, setShowing] = useState<Showing>({ screen: 'starting' });
  const words = useMemo(() => wordsFor(phoneLanguage()), []);
  const vault = useMemo<VaultTools>(
    () => ({
      send,
      library: vaultLibrary,
      stores: keyStores(words.unlock.prompt),
      check: phoneCheck,
      openInBrowser,
    }),
    [words],
  );

  // Says a sign-out was begun, outside the secure store, until it is done.
  const note = useMemo(() => signingOutNote(), []);

  useEffect(() => {
    void (async () => {
      const opened = await openedBy();
      if (opened?.startsWith(CHECKS_LINK)) {
        setShowing({ screen: 'checks', run: 0 });
        return;
      }
      // libsodium makes the sign-in's random bytes, so it is loaded first.
      await ready;
      const session = await keptSession(sessionSecret).catch(() => null);
      if (session && signingOut(note, session, sha256)) {
        // Closed while signing out: that sign-out is finished first, the
        // server told again in case it never heard, and no one is signed in.
        void signOutSession(
          session.server,
          session.cookie,
          AbortSignal.timeout(SERVER_WAIT_MS),
          send,
        ).catch(() => {});
        await forget(vault.stores).catch(() => {});
        await forgetSession(sessionSecret, session).catch(() => {});
        clearSigningOut(note);
        setShowing({ screen: 'sign-in' });
        return;
      }
      clearSigningOut(note);
      if (session) setShowing({ screen: 'account', session });
      // Opened by a sign-in link, with no sign-in here to take it.
      else if (opened && isReturnLink(opened)) {
        setShowing({ screen: 'sign-in', notice: 'expired' });
      } else setShowing({ screen: 'sign-in' });
    })();
    // The checks' link, while the app is running.
    return onLink((link) => {
      if (link.startsWith(CHECKS_LINK)) {
        setShowing((now) => ({ screen: 'checks', run: now.screen === 'checks' ? now.run + 1 : 0 }));
      }
    });
    // Both are made once, so this runs once.
  }, [vault, note]);

  const keep = useCallback(async (session: Session) => {
    await keepSession(sessionSecret, session);
    // From the sign-in screen only: the checks may have been opened meanwhile.
    setShowing((now) => (now.screen === 'sign-in' ? { screen: 'account', session } : now));
  }, []);

  /** The account screen's session is over: forgets it, then asks to sign in. */
  const signedOut = useCallback(
    async (session: Session, byServer: boolean) => {
      // Forgotten before the screen changes, so the person isn't shown as
      // signed out while the phone still has the session. The remembered
      // vault key goes with it: the next sign-in asks for the passphrase.
      // A store that won't forget it doesn't keep anyone signed in: without
      // the session nothing reads it, and the next unlock checks the
      // version before it asks for a finger.
      // Noted first, where nothing waits: on iOS the clearing below can wait
      // behind an open Face ID prompt, and an app closed meanwhile finishes
      // the sign-out at its next start.
      noteSigningOut(note, session, sha256);
      await forget(vault.stores).catch(() => {});
      await forgetSession(sessionSecret, session);
      clearSigningOut(note);
      setShowing((now) =>
        now.screen === 'account' && now.session === session
          ? { screen: 'sign-in', ...(byServer && { notice: 'signedOut' as const }) }
          : now,
      );
    },
    [vault, note],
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
          {...(showing.notice && { notice: { why: showing.notice } })}
        />
      )}
      {showing.screen === 'account' && (
        <AccountScreen
          // A new session is a new screen: nothing of the last one's carries over.
          key={showing.session.cookie}
          words={words}
          session={showing.session}
          send={send}
          signedOut={(byServer) => void signedOut(showing.session, byServer)}
          onReturn={onReturn}
          vault={vault}
          pagesLibrary={pagesLibrary}
        />
      )}
      <StatusBar style="dark" />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  app: { flex: 1, backgroundColor: colors.background },
  starting: { flex: 1, justifyContent: 'center' },
});
