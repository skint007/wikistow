import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Text, TextInput } from 'react-native';
import type { Session } from '../session';
import {
  accountPage,
  endUnused,
  EXAMPLE_ADDRESS,
  isReturnLink,
  signIn,
  type SignInTools,
} from '../sign-in';
import { space, themed, useColors } from '../theme';
import { isolated, shown } from '../pages';
import { filled, problemText, type Words } from '../words';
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
  closeBrowser,
  onLink,
  keptFor,
  notSent = false,
  openInBrowser,
}: {
  words: Words;
  tools: SignInTools;
  /** Why the person is here again, such as the server having signed them out. */
  notice?: Notice;
  /** Keeps a new session and moves on. Throws if the phone can't keep it. */
  keep: (session: Session) => Promise<void>;
  /** Closes the sign-in browser, where the phone lets an app do that. */
  closeBrowser: () => void;
  /** Calls its listener with each link that reaches the app. Answers how to stop. */
  onLink: (listener: (link: string) => void) => () => void;
  /**
   * Whose pages the phone keeps for offline use, if any: signing in to
   * another account deletes them (ADR 0009, decision 10), so it says so first.
   */
  keptFor?: string;
  /** Whether changes made offline wait among them, not yet sent, which go too. */
  notSent?: boolean;
  /** Opens a page in the phone's browser. */
  openInBrowser: (url: string) => Promise<void>;
}) {
  const colors = useColors();
  const styles = useStyles();
  const [address, setAddress] = useState('');
  const [waiting, setWaiting] = useState(false);
  // The moment between the server's answer and the phone having kept it.
  const [keeping, setKeeping] = useState(false);
  const [problem, setProblem] = useState<Notice | undefined>(notice);
  // The sign-in under way, to give it up by. Null when there is none.
  const attempt = useRef<AbortController | null>(null);

  // A sign-in link that arrives with no sign-in waiting for it: one this app
  // started and then lost, as by being closed, or one somebody sent, whole
  // or cut short. It signs nobody in, and the person is told to start again. One that arrives during
  // a sign-in is that sign-in's own business (`signIn`).
  useEffect(
    () =>
      onLink((link) => {
        if (attempt.current === null && isReturnLink(link)) setProblem({ why: 'expired' });
      }),
    [onLink],
  );

  const start = async () => {
    // Not while an account page's check is under way: it would open over this sign-in.
    if (attempt.current || openingNow.current) return;
    const mine = new AbortController();
    attempt.current = mine;
    setWaiting(true);
    setProblem(undefined);
    const result = await signIn(address, tools, mine.signal);
    try {
      if (!result.ok) {
        setProblem(result.problem);
        return;
      }
      // Signed in: past giving up.
      setKeeping(true);
      // On to the next screen, which replaces this one.
      await keep(result.session);
    } catch {
      // The phone wouldn't keep the session, so nobody will use it.
      if (result.ok) endUnused(Promise.resolve(result.session), tools.send);
      setProblem({ why: 'notKept' });
    } finally {
      attempt.current = null;
      setWaiting(false);
      setKeeping(false);
    }
  };

  // The server's page to make an account, or reset a password, which signing
  // in here doesn't do (#1264): the address typed is checked first.
  const [opening, setOpening] = useState<'register' | 'forgot' | null>(null);
  const openingNow = useRef(false);
  const openPage = async (page: 'register' | 'forgot') => {
    if (openingNow.current || attempt.current) return;
    openingNow.current = true;
    setOpening(page);
    setProblem(undefined);
    try {
      const found = await accountPage(address, page, tools.send);
      if (found.ok) await openInBrowser(found.url).catch(() => setProblem({ why: 'browser' }));
      else setProblem(found.problem);
    } finally {
      openingNow.current = false;
      setOpening(null);
    }
  };

  const giveUp = () => {
    attempt.current?.abort();
    closeBrowser();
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
            {!keeping && (
              <Button testID="cancel" quiet label={words.signIn.cancel} onPress={giveUp} />
            )}
          </>
        ) : (
          <>
            <Text style={styles.hint}>{words.signIn.after}</Text>
            <Text style={styles.hint}>{words.security.accountPagesHint}</Text>
            <Button
              testID="create-account"
              quiet
              label={words.security.createAccount}
              busy={opening === 'register'}
              onPress={() => void openPage('register')}
            />
            <Button
              testID="forgot-password"
              quiet
              label={words.security.forgotPassword}
              busy={opening === 'forgot'}
              onPress={() => void openPage('forgot')}
            />
          </>
        )}
        {keptFor && (
          <Text testID="kept-for" style={styles.hint}>
            {filled(words.signIn.keptFor, { name: isolated(shown(keptFor)) })}
          </Text>
        )}
        {keptFor && notSent && (
          <Text testID="not-sent-for" style={[styles.hint, styles.problem]}>
            {filled(words.signIn.notSentFor, { name: isolated(shown(keptFor)) })}
          </Text>
        )}
      </Centered>
    </KeyboardAvoidingView>
  );
}

const useStyles = themed((colors) => ({
  screen: { flex: 1, backgroundColor: colors.background },
  title: { fontSize: 20, fontWeight: '800', color: colors.foreground, textAlign: 'center' },
  hint: { fontSize: 15, lineHeight: 21, color: colors.muted, textAlign: 'center' },
  problem: { color: colors.problem },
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
}));
