// The parts Administration's screens (#1267) are drawn with: what each
// loads, one action at a time behind a recent sign-in, and the settings'
// fields, as the web's `admin/fields.tsx` has them.
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { ApiError } from '@wikistow/client/api';
import { useIsFocused } from '@react-navigation/native';
import { useHeaderHeight } from '@react-navigation/elements';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { needsReauth } from '../account-security';
import {
  adminApi,
  adminMessage,
  sharedReauth,
  type AdminApi,
  type Reauth,
  type Secret,
} from '../admin';
import { space, themed, useColors } from '../theme';
import { filled } from '../words';
import { Button, Problem } from './parts';
import { Hint, LabelledField, Notice } from './settings-parts';
import { useReauth } from './SignInSettings';
import type { YouTools } from './YouTab';

/** The admin routes for this session. */
export function useAdminApi(tools: YouTools): AdminApi {
  const { session, send } = tools.security;
  return useMemo(() => adminApi(session, send), [session, send]);
}

/** The server no longer knows the session: the account screen asks it again, and signs out on its word. */
const heardOut = (tools: YouTools, error: unknown) => {
  if (error instanceof ApiError && error.code === 'unauthenticated') tools.security.recheck();
};

/**
 * An admin screen: drawn only while it is shown, as the sign-in settings
 * are, so another tab takes it away with what was typed, a sign-in prompt
 * still asking (which answers no) and whatever answers after, and coming
 * back reads its lists afresh. It makes room for the keyboard below its
 * header, which Android's edge-to-edge window doesn't on its own.
 */
export function AdminScreen({ testID, children }: { testID: string; children: () => ReactNode }) {
  const styles = usePartStyles();
  const focused = useIsFocused();
  const headerHeight = useHeaderHeight();
  return (
    <KeyboardAvoidingView
      style={styles.fill}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={headerHeight}
    >
      <ScrollView
        contentContainerStyle={styles.screen}
        keyboardShouldPersistTaps="handled"
        testID={testID}
      >
        {focused ? children() : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/**
 * An admin read: asked afresh each time its screen shows, as the web's
 * pages read on opening. A refusal for want of a session is told to the
 * account screen by the read itself, so it is heard after its screen went.
 */
export function useAdminQuery<T>(tools: YouTools, queryKey: string[], read: () => Promise<T>) {
  return useQuery({
    queryKey: ['admin', ...queryKey],
    queryFn: () =>
      read().catch((error: unknown) => {
        heardOut(tools, error);
        throw error;
      }),
    staleTime: 0,
  });
}

/** What a screen shows once `query` has loaded; while it loads, or if it failed, says so. */
export function AdminLoaded<T>({
  tools,
  query,
  children,
}: {
  tools: YouTools;
  query: UseQueryResult<T>;
  children: (data: T) => ReactNode;
}) {
  const colors = useColors();
  const styles = usePartStyles();
  const w = tools.words.security;
  if (query.data !== undefined) return <>{children(query.data)}</>;
  if (query.isPending) {
    return (
      <View style={styles.middle} accessibilityLabel={w.loading} accessibilityRole="progressbar">
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }
  return (
    <View style={styles.middle}>
      <Problem>{adminMessage(tools.words, query.error) || w.loadFailed}</Problem>
      <Button quiet label={w.retry} onPress={() => void query.refetch()} />
    </View>
  );
}

/** What came of a request an admin screen sent (`AdminRunner.turn`). */
export type Turned<T> =
  | { kind: 'done'; value: T }
  | { kind: 'failed'; error: unknown }
  | { kind: 'offline' }
  /** Not sent: another was under way, or the screen had gone, as a native dialog's answer can come after. */
  | { kind: 'skipped' };

/**
 * A screen's admin requests: one at a time across Administration's
 * screens (`adminTurns`, which outlasts a screen drawn again after another
 * tab), with the screen's own sign-in prompt, and only while it is shown.
 */
export type AdminRunner = {
  busy: boolean;
  /** The sign-in to draw, once for the screen. */
  prompt: ReactNode;
  /** Whether the screen is still shown. */
  alive: () => boolean;
  /**
   * Sends `work` behind a recent sign-in, as the web's `withReauth`
   * mutations, unless another is under way or the screen has gone; offline
   * as it starts, nothing is sent. What came of it is answered at once;
   * `after` runs then, holding the turn until it settles, as the web's
   * mutations load their lists again when they settle.
   */
  turn: <T>(work: () => Promise<T>, after?: () => Promise<unknown>) => Promise<Turned<T>>;
  /**
   * Sends `work` behind the screen's one sign-in prompt, outside the turns:
   * for a lookup that must not hold up, or wait for, the screen's changes,
   * as the AI model list (#1376).
   */
  reauth: Reauth;
};

export function useAdminRunner(tools: YouTools): AdminRunner {
  const { withReauth: asking, prompt } = useReauth(tools.security);
  // One prompt for the screen's changes and its lookups alike, answered once for all that wait on it.
  const withReauth = useMemo(() => sharedReauth(asking, needsReauth), [asking]);
  const { adminTurns } = tools;
  const busy = useSyncExternalStore(adminTurns.subscribe, adminTurns.busy);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // As it is when a request starts, not when a dialog that starts it opened.
  const online = useRef(tools.security.online);
  online.current = tools.security.online;
  const alive = useCallback(() => mounted.current, []);
  const turn = <T,>(work: () => Promise<T>, after?: () => Promise<unknown>) =>
    new Promise<Turned<T>>((resolve) => {
      if (!mounted.current) return resolve({ kind: 'skipped' });
      if (!online.current) return resolve({ kind: 'offline' });
      void adminTurns
        .run(async () => {
          try {
            resolve({ kind: 'done', value: await withReauth(work) });
          } catch (error) {
            heardOut(tools, error);
            resolve({ kind: 'failed', error });
          }
          await after?.().catch(() => {});
        })
        .then((ran) => {
          if (!ran) resolve({ kind: 'skipped' });
        });
    });
  // A lookup's refusal for want of a session is told to the account screen, as a change's is.
  const reauth = useCallback<Reauth>(
    (work) =>
      withReauth(work).catch((error: unknown) => {
        heardOut(tools, error);
        throw error;
      }),
    [withReauth, tools],
  );
  return { busy, prompt, alive, turn, reauth };
}

/**
 * An admin change, and what it said or what failed, on the screen's
 * `runner`, so a screen's changes go one at a time behind one prompt.
 */
export function useAdminAction(tools: YouTools, runner: AdminRunner) {
  const [message, setMessage] = useState<{ tone: 'error' | 'notice'; text: string } | null>(null);
  // Which of this screen's actions runs, by the name `run` was given, for
  // its button's progress; `busy` is any of the screen's.
  const [working, setWorking] = useState<string | null>(null);
  const { words, security } = tools;
  /**
   * Runs `work` (`AdminRunner.turn`); what it answers is the notice to
   * show, a problem to show though it went through (`{ problem }`), or
   * null for none. True if it went through.
   */
  const run = async (
    work: () => Promise<string | { problem: string } | null>,
    after?: () => Promise<unknown>,
    name = 'action',
  ): Promise<boolean> => {
    if (!runner.alive() || runner.busy) return false;
    setMessage(null);
    setWorking(name);
    const turned = await runner.turn(work, after);
    if (!runner.alive()) return turned.kind === 'done';
    setWorking(null);
    switch (turned.kind) {
      case 'skipped':
        return false;
      case 'offline':
        setMessage({
          tone: 'error',
          text: filled(words.security.needsConnection, { server: security.session.server }),
        });
        return false;
      case 'failed':
        setMessage({ tone: 'error', text: adminMessage(words, turned.error) });
        return false;
      case 'done': {
        const said = turned.value;
        setMessage(
          said === null
            ? null
            : typeof said === 'string'
              ? { tone: 'notice', text: said }
              : { tone: 'error', text: said.problem },
        );
        return true;
      }
    }
  };
  const shown = message && (
    <View testID={message.tone === 'error' ? 'admin-error' : 'admin-notice'}>
      {message.tone === 'error' ? (
        <Problem>{message.text}</Problem>
      ) : (
        <Notice>{message.text}</Notice>
      )}
    </View>
  );
  return { busy: runner.busy, working, run, message: shown, setMessage };
}

/** A question to answer before a change, asked in the screen, at what it is about. */
type Question = { title: string; body: string; go: string; run: () => void };

/**
 * Questions asked in place, as a panel in the screen beside what they are
 * about, rather than as a dialog: the sign-in a change may ask for next is
 * then the only one, which iOS shows only once any other has gone. `about`
 * names what is asked about; the panel shows only there. Its answer waits
 * while another change runs (`runner`), so it is never dropped.
 */
export function useAskInPlace(tools: YouTools, runner: AdminRunner) {
  const styles = usePartStyles();
  const [asking, setAsking] = useState<(Question & { about: string }) | null>(null);
  const ask = useCallback(
    (about: string, question: Question) => setAsking({ ...question, about }),
    [],
  );
  const panel = (about: string) =>
    asking?.about === about ? (
      <View style={styles.question} testID="admin-question">
        <Text style={styles.cardTitle} accessibilityRole="header">
          {asking.title}
        </Text>
        <Hint>{asking.body}</Hint>
        <View style={styles.buttons}>
          <Button
            testID="admin-question-go"
            label={asking.go}
            // Waits for a change under way, rather than being skipped by it.
            disabled={runner.busy}
            onPress={() => {
              if (runner.busy) return;
              setAsking(null);
              asking.run();
            }}
          />
          <Button
            testID="admin-question-cancel"
            quiet
            label={tools.words.admin.cancel}
            onPress={() => setAsking(null)}
          />
        </View>
      </View>
    ) : null;
  return { ask, panel };
}

/** A card of settings, as the web's admin cards: a title, what it's for, then its fields. */
export function Card({
  title,
  note,
  children,
  testID,
}: {
  title: string;
  note?: string;
  children: ReactNode;
  testID?: string;
}) {
  const styles = usePartStyles();
  return (
    <View style={styles.card} testID={testID}>
      <Text style={styles.cardTitle} accessibilityRole="header">
        {title}
      </Text>
      {note ? <Hint>{note}</Hint> : null}
      {children}
    </View>
  );
}

/** One of a few choices, as the web's radio buttons and short pickers. */
export function Choices<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  testID,
}: {
  label: string;
  value: T | null;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
  testID: string;
}) {
  const styles = usePartStyles();
  return (
    <View style={styles.field} accessibilityRole="radiogroup" accessibilityLabel={label}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.choices}>
        {options.map((option) => {
          const chosen = option.value === value;
          return (
            <Pressable
              key={option.value}
              testID={`${testID}-${option.value}`}
              accessibilityRole="radio"
              accessibilityState={{ checked: chosen, disabled }}
              disabled={disabled}
              onPress={() => onChange(option.value)}
              style={({ pressed }) => [
                styles.choice,
                chosen && styles.chosen,
                (pressed || disabled) && styles.dimmed,
              ]}
            >
              <Text style={[styles.choiceLabel, chosen && styles.chosenLabel]}>{option.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/** A setting the server's environment makes, which this screen can't change. */
export function FromEnvironment({
  tools,
  label,
  variable,
}: {
  tools: YouTools;
  label: string;
  variable: string;
}) {
  const styles = usePartStyles();
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <Hint>{filled(tools.words.admin.fromEnvironment, { variable })}</Hint>
    </View>
  );
}

/** Write-only: a saved secret shows as Saved, with Replace and Remove, as the web's `SecretField`. */
export function SecretField({
  tools,
  label,
  saved,
  value,
  onChange,
  disabled,
  testID,
}: {
  tools: YouTools;
  label: string;
  saved: boolean;
  value: Secret;
  onChange: (value: Secret) => void;
  disabled: boolean;
  testID: string;
}) {
  const styles = usePartStyles();
  const w = tools.words.admin;
  if (value.kind === 'enter') {
    return (
      <View style={styles.field}>
        <LabelledField
          testID={testID}
          label={label}
          value={value.value}
          onChangeText={(text) => onChange({ kind: 'enter', value: text })}
          secureTextEntry
          // The server's secret, not the person's: no password manager should keep it.
          autoComplete="off"
          textContentType="none"
          importantForAutofill="no"
          editable={!disabled}
        />
        {saved && (
          <Button
            testID={`${testID}-cancel`}
            quiet
            label={w.secretCancel}
            disabled={disabled}
            onPress={() => onChange({ kind: 'keep' })}
          />
        )}
      </View>
    );
  }
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.secret}>
        <Text style={styles.muted} testID={`${testID}-state`}>
          {value.kind === 'keep' ? w.secretSaved : w.secretRemoved}
        </Text>
        <Button
          testID={`${testID}-replace`}
          quiet
          label={w.secretReplace}
          disabled={disabled}
          onPress={() => onChange({ kind: 'enter', value: '' })}
        />
        <Button
          testID={`${testID}-${value.kind === 'keep' ? 'remove' : 'keep'}`}
          quiet
          label={value.kind === 'keep' ? w.secretRemove : w.secretKeep}
          disabled={disabled}
          onPress={() => onChange(value.kind === 'keep' ? { kind: 'remove' } : { kind: 'keep' })}
        />
      </View>
    </View>
  );
}

export const usePartStyles = themed((colors) => ({
  fill: { flex: 1 },
  screen: { padding: space.edge, gap: space.medium, paddingBottom: space.large * 2 },
  middle: { padding: space.large, gap: space.medium, alignItems: 'center' },
  card: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.medium,
    gap: space.medium,
  },
  cardTitle: { fontSize: 18, fontWeight: '800', color: colors.foreground },
  field: { gap: 6 },
  label: { fontSize: 14, fontWeight: '600', color: colors.foreground },
  muted: { fontSize: 15, color: colors.muted },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: space.small },
  choice: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
  },
  chosen: { borderColor: colors.primary, backgroundColor: colors.primary },
  choiceLabel: { fontSize: 15, fontWeight: '600', color: colors.foreground },
  chosenLabel: { color: colors.onPrimary },
  dimmed: { opacity: 0.55 },
  secret: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.small },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: space.small },
  question: {
    gap: space.small,
    padding: space.medium,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.primary,
    backgroundColor: colors.background,
  },
}));
