import { signOutSession } from '@wikistow/client/app-sign-in';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { type Session, whoAmI, type WhoAmI } from '../session';
import { colors, space } from '../theme';
import { filled, type Words } from '../words';
import { Button, Centered, Problem, Wordmark } from './parts';

/**
 * Signed in: whose account this is, on which server, and a way out. The
 * vault, the pages and search come in the steps after this one (#1013).
 */
export function AccountScreen({
  words,
  session,
  send,
  signedOut,
}: {
  words: Words;
  session: Session;
  /** `fetch` with none of the phone's cookies. */
  send: typeof fetch;
  /** Forgets the session. `byServer` when it was the server that ended it. */
  signedOut: (byServer: boolean) => void;
}) {
  const [who, setWho] = useState<WhoAmI | null>(null);
  const [leaving, setLeaving] = useState(false);

  const ask = useCallback(async () => {
    setWho(null);
    const found = await whoAmI(session, send);
    if (found.state === 'signed-out') signedOut(true);
    else setWho(found);
  }, [session, send, signedOut]);

  useEffect(() => {
    void ask();
  }, [ask]);

  const signOut = async () => {
    setLeaving(true);
    // Ended on the server too, if it answers. Forgotten here either way.
    await signOutSession(session.server, session.cookie, undefined, send);
    signedOut(false);
  };

  return (
    <View style={styles.screen}>
      <Centered>
        <Wordmark />
        {who === null && (
          <View accessibilityLabel={words.account.loading} accessibilityRole="progressbar">
            <ActivityIndicator color={colors.primary} />
          </View>
        )}
        {who?.state === 'signed-in' && (
          <View style={styles.card}>
            <Text testID="account-name" style={styles.name}>
              {who.account.name}
            </Text>
            <Text testID="account-email" style={styles.detail}>
              {who.account.email}
            </Text>
          </View>
        )}
        {who?.state === 'unreachable' && (
          <>
            <Problem>{filled(words.account.offline, { server: session.server })}</Problem>
            <Button testID="retry" quiet label={words.account.retry} onPress={() => void ask()} />
          </>
        )}
        <View style={styles.card}>
          <Text style={styles.label}>{words.account.server}</Text>
          <Text testID="account-server" style={styles.detail}>
            {session.server}
          </Text>
        </View>
        <Button
          testID="sign-out"
          quiet
          busy={leaving}
          label={leaving ? words.account.signingOut : words.account.signOut}
          onPress={() => void signOut()}
        />
      </Centered>
    </View>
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
