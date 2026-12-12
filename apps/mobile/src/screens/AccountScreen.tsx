import { signOutSession } from '@wikistow/client/app-sign-in';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { PagesLibrary } from '../pages';
import { SERVER_WAIT_MS, type Session, whoAmI, type WhoAmI } from '../session';
import { colors, space } from '../theme';
import { filled, type Words } from '../words';
import { Button, Centered, Problem, Wordmark } from './parts';
import { SignedInTabs } from './SignedInTabs';
import { VaultPanel, type VaultTools } from './VaultPanel';

/**
 * Signed in: whose account this is, on which server, its vault, and a way
 * out; once the vault is open, the tabs, with all of that under You.
 */
export function AccountScreen({
  words,
  session,
  send,
  signedOut,
  onReturn,
  vault,
  pagesLibrary,
}: {
  words: Words;
  session: Session;
  /** `fetch` with none of the phone's cookies. */
  send: typeof fetch;
  /** Forgets this session. `byServer` when it was the server that ended it. */
  signedOut: (byServer: boolean) => void;
  /** Calls its listener each time the person comes back to the app. Answers how to stop. */
  onReturn: (listener: () => void) => () => void;
  vault: VaultTools;
  /** The client library's calls the Pages tab makes. */
  pagesLibrary: () => Promise<PagesLibrary>;
}) {
  const [who, setWho] = useState<WhoAmI | null>(null);
  const [library, setLibrary] = useState<PagesLibrary | null>(null);
  useEffect(() => {
    let gone = false;
    void pagesLibrary().then((loaded) => {
      if (!gone) setLibrary(loaded);
    });
    return () => {
      gone = true;
    };
  }, [pagesLibrary]);
  const [leaving, setLeaving] = useState(false);
  // Set once this screen has said the session is over, or has gone: an
  // answer that comes in after that is about a session no longer shown, and
  // must not end whichever one is.
  const over = useRef(false);
  useEffect(
    () => () => {
      over.current = true;
    },
    [],
  );

  const leave = useCallback(
    (byServer: boolean) => {
      if (over.current) return;
      over.current = true;
      setLeaving(true);
      signedOut(byServer);
    },
    [signedOut],
  );

  // Counts the questions put to the server, so that only the newest one's
  // answer is shown: an older one can come in later, as when it timed out.
  const asked = useRef(0);

  /** Asks the server who this is. `quietly` keeps what is shown until it answers. */
  const ask = useCallback(
    async (quietly: boolean) => {
      asked.current += 1;
      const mine = asked.current;
      if (!quietly) setWho(null);
      const found = await whoAmI(session, send);
      if (over.current || mine !== asked.current) return;
      if (found.state === 'signed-out') leave(true);
      // A check made on coming back that didn't get through leaves what is
      // shown, if anything is: with nothing shown yet, it is the answer.
      else setWho((shown) => (quietly && found.state === 'unreachable' && shown ? shown : found));
    },
    [session, send, leave],
  );

  useEffect(() => {
    void ask(false);
    // The session may have been ended from another device since the app was
    // last looked at.
    return onReturn(() => void ask(true));
  }, [ask, onReturn]);

  const signOut = () => {
    setLeaving(true);
    over.current = true;
    // The server is told, and given a while to hear it, but nothing waits
    // for its answer: the person asked to be signed out of this phone, and
    // closing the app meanwhile must not leave them signed in.
    void signOutSession(session.server, session.cookie, AbortSignal.timeout(SERVER_WAIT_MS), send);
    signedOut(false);
  };

  const accountCard = who?.state === 'signed-in' && (
    <View style={styles.card}>
      <Text testID="account-name" style={styles.name}>
        {who.account.name}
      </Text>
      <Text testID="account-email" style={styles.detail}>
        {who.account.email}
      </Text>
    </View>
  );
  const serverCard = (
    <View style={styles.card}>
      <Text style={styles.label}>{words.account.server}</Text>
      <Text testID="account-server" style={styles.detail}>
        {session.server}
      </Text>
    </View>
  );
  const signOutButton = (
    <Button
      testID="sign-out"
      quiet
      busy={leaving}
      label={leaving ? words.account.signingOut : words.account.signOut}
      onPress={signOut}
    />
  );
  /** The screen before the vault is open, with `vaultCard` in it once there is an account. */
  const lockedScreen = (vaultCard: ReactNode) => (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <Centered>
        <Wordmark />
        {who === null && (
          <View accessibilityLabel={words.account.loading} accessibilityRole="progressbar">
            <ActivityIndicator color={colors.primary} />
          </View>
        )}
        {accountCard}
        {vaultCard}
        {who?.state === 'unreachable' && (
          <>
            <Problem>{filled(words.account.offline, { server: session.server })}</Problem>
            <Button
              testID="retry"
              quiet
              label={words.account.retry}
              onPress={() => void ask(false)}
            />
          </>
        )}
        {serverCard}
        {signOutButton}
      </Centered>
    </KeyboardAvoidingView>
  );

  // Leaving, the vault goes at once, locked with the tabs and all they
  // loaded, while the phone forgets the session.
  if (leaving || who?.state !== 'signed-in') return lockedScreen(null);
  return (
    <VaultPanel
      // Another account is another vault: nothing of this one's carries over.
      key={who.account.id}
      words={words}
      session={session}
      accountId={who.account.id}
      tools={vault}
      signedOut={() => leave(true)}
      leaving={() => over.current}
      frame={{
        locked: lockedScreen,
        open: (ctx, vaultCard) =>
          library ? (
            <SignedInTabs
              pages={{
                ctx,
                library,
                words,
                server: session.server,
                openInBrowser: vault.openInBrowser,
                signedOut: () => leave(true),
              }}
              you={
                <>
                  {accountCard}
                  {vaultCard}
                  {serverCard}
                  {signOutButton}
                </>
              }
            />
          ) : (
            lockedScreen(null)
          ),
      }}
    />
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  card: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.medium,
    gap: 2,
  },
  name: { fontSize: 18, fontWeight: '700', color: colors.foreground },
  label: { fontSize: 13, fontWeight: '600', color: colors.muted },
  detail: { fontSize: 15, color: colors.foreground },
});
