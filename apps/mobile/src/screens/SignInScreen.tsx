import { useState } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet, Text, TextInput } from 'react-native';
import type { Session } from '../session';
import { EXAMPLE_ADDRESS, signIn, type SignInTools } from '../sign-in';
import { colors, space } from '../theme';
import { problemText, type Words } from '../words';
import { Button, Centered, Problem, Wordmark } from './parts';

type Notice = Parameters<typeof problemText>[1];

/**
 * The first screen: where the person's wiki is. Continuing opens the system
 * browser at that server, and the screen waits for it to come back.
 */
export function SignInScreen({
  words,
  tools,
  notice,
  keep,
  giveUp,
}: {
  words: Words;
  tools: SignInTools;
  /** Why the person is here again, such as the server having signed them out. */
  notice?: Notice;
  /** Keeps a new session and moves on. Throws if the phone can't keep it. */
  keep: (session: Session) => Promise<void>;
  /** Closes the browser from this side. */
  giveUp: () => void;
}) {
  const [address, setAddress] = useState('');
  const [waiting, setWaiting] = useState(false);
  const [problem, setProblem] = useState<Notice | undefined>(notice);

  const start = async () => {
    setWaiting(true);
    setProblem(undefined);
    const result = await signIn(address, tools);
    if (!result.ok) {
      setProblem(result.problem);
      setWaiting(false);
      return;
    }
    try {
      // On to the next screen, which replaces this one.
      await keep(result.session);
    } catch {
      setProblem({ why: 'notKept' });
      setWaiting(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <Centered>
        <Wordmark />
        <Text style={styles.title}>{words.signIn.title}</Text>
        <Text style={styles.hint}>{words.signIn.hint}</Text>
        <TextInput
          testID="server-address"
          accessibilityLabel={words.signIn.address}
          style={styles.field}
          value={address}
          onChangeText={setAddress}
          onSubmitEditing={() => void start()}
          editable={!waiting}
          placeholder={EXAMPLE_ADDRESS}
          placeholderTextColor={colors.muted}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          textContentType="URL"
          returnKeyType="go"
        />
        {problem && <Problem>{problemText(words, problem)}</Problem>}
        <Button
          testID="continue"
          label={words.signIn.continue}
          busy={waiting}
          onPress={() => void start()}
        />
        {waiting ? (
          <>
            <Text style={styles.hint}>{words.signIn.inBrowser}</Text>
            <Button testID="cancel" quiet label={words.signIn.cancel} onPress={giveUp} />
          </>
        ) : (
          <Text style={styles.hint}>{words.signIn.after}</Text>
        )}
      </Centered>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  title: { fontSize: 20, fontWeight: '800', color: colors.foreground, textAlign: 'center' },
  hint: { fontSize: 15, lineHeight: 21, color: colors.muted, textAlign: 'center' },
  field: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    color: colors.foreground,
    paddingHorizontal: space.medium,
    fontSize: 16,
  },
});
