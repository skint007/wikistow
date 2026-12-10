import * as Linking from 'expo-linking';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { closeBrowser, phoneLanguage, send, sessionSecret, signInTools } from './src/device';
import { AccountScreen } from './src/screens/AccountScreen';
import { ChecksScreen } from './src/screens/ChecksScreen';
import { SignInScreen } from './src/screens/SignInScreen';
import { keepSession, keptSession, type Session } from './src/session';
import { ready } from './src/sodium';
import { colors } from './src/theme';
import { wordsFor } from './src/words';

/** The link that opens the checks in place of the app (docs/mobile.md). */
const CHECKS_LINK = 'wikistow://checks';

type Showing =
  | { screen: 'starting' }
  | { screen: 'checks' }
  /** `signedOut` when the server ended the session the phone had kept. */
  | { screen: 'sign-in'; signedOut: boolean }
  | { screen: 'account'; session: Session };

export default function App() {
  const [showing, setShowing] = useState<Showing>({ screen: 'starting' });
  const words = useMemo(() => wordsFor(phoneLanguage()), []);

  useEffect(() => {
    void (async () => {
      const opened = await Linking.getInitialURL();
      if (opened?.startsWith(CHECKS_LINK)) {
        setShowing({ screen: 'checks' });
        return;
      }
      // libsodium makes the sign-in's random bytes, so it is loaded first.
      await ready;
      const session = await keptSession(sessionSecret).catch(() => null);
      setShowing(
        session ? { screen: 'account', session } : { screen: 'sign-in', signedOut: false },
      );
    })();
  }, []);

  const keep = useCallback(async (session: Session) => {
    await keepSession(sessionSecret, session);
    setShowing({ screen: 'account', session });
  }, []);

  const signedOut = useCallback((byServer: boolean) => {
    void sessionSecret.clear().catch(() => {});
    setShowing({ screen: 'sign-in', signedOut: byServer });
  }, []);

  return (
    <View style={styles.app}>
      {showing.screen === 'starting' && (
        <View style={styles.starting}>
          <ActivityIndicator color={colors.primary} />
        </View>
      )}
      {showing.screen === 'checks' && <ChecksScreen />}
      {showing.screen === 'sign-in' && (
        <SignInScreen
          words={words}
          tools={signInTools}
          keep={keep}
          giveUp={closeBrowser}
          {...(showing.signedOut && { notice: { why: 'signedOut' } as const })}
        />
      )}
      {showing.screen === 'account' && (
        <AccountScreen words={words} session={showing.session} send={send} signedOut={signedOut} />
      )}
      <StatusBar style="dark" />
    </View>
  );
}

const styles = StyleSheet.create({
  app: { flex: 1, backgroundColor: colors.background },
  starting: { flex: 1, justifyContent: 'center' },
});
