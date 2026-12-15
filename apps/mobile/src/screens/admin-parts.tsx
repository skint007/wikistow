// The parts Administration's screens (#1267) are drawn with: what each
// loads, one action at a time behind a recent sign-in, and the settings'
// fields, as the web's `admin/fields.tsx` has them.
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { ApiError } from '@wikistow/client/api';
import { useIsFocused } from '@react-navigation/native';
import { useHeaderHeight } from '@react-navigation/elements';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { adminApi, adminMessage, type AdminApi, type Secret } from '../admin';
import { colors, space } from '../theme';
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
export function useSignedOutOn(tools: YouTools, error: unknown) {
  const out = error instanceof ApiError && error.code === 'unauthenticated';
  const { recheck } = tools.security;
  useEffect(() => {
    if (out) recheck();
  }, [out, recheck]);
}

/**
 * An admin screen: drawn only while it is shown, as the sign-in settings
 * are, so another tab takes it away with what was typed, a sign-in prompt
 * still asking (which answers no) and whatever answers after, and coming
 * back reads its lists afresh. It makes room for the keyboard below its
 * header, which Android's edge-to-edge window doesn't on its own.
 */
export function AdminScreen({ testID, children }: { testID: string; children: () => ReactNode }) {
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

/** An admin read: asked afresh each time its screen shows, as the web's pages read on opening. */
export function useAdminQuery<T>(tools: YouTools, queryKey: string[], read: () => Promise<T>) {
  const query = useQuery({ queryKey: ['admin', ...queryKey], queryFn: read, staleTime: 0 });
  useSignedOutOn(tools, query.error);
  return query;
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

/**
 * Admin changes, one at a time, behind a recent sign-in, as the web's
 * `withReauth` mutations: busy while one runs, then what it said or what
 * failed. Offline, nothing is sent and it says so. `prompt` is the
 * sign-in to draw.
 */
export function useAdminAction(tools: YouTools) {
  const { withReauth, prompt } = useReauth(tools.security);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'error' | 'notice'; text: string } | null>(null);
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const { words, security } = tools;
  /**
   * Runs `work`; what it answers is the notice to show, a problem to show
   * though it went through (`{ problem }`), or null for none. True if it
   * went through. `after` runs once it is settled, sign-in asked for or
   * not, as the web's mutations load their lists again when they settle.
   */
  const run = async (
    work: () => Promise<string | { problem: string } | null>,
    after?: () => Promise<unknown>,
  ): Promise<boolean> => {
    if (running.current) return false;
    if (!security.online) {
      setMessage({
        tone: 'error',
        text: filled(words.security.needsConnection, { server: security.session.server }),
      });
      return false;
    }
    running.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const said = await withReauth(work);
      if (mounted.current) {
        setMessage(
          said === null
            ? null
            : typeof said === 'string'
              ? { tone: 'notice', text: said }
              : { tone: 'error', text: said.problem },
        );
      }
      return true;
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'unauthenticated') security.recheck();
      if (mounted.current) setMessage({ tone: 'error', text: adminMessage(words, caught) });
      return false;
    } finally {
      await after?.().catch(() => {});
      running.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  /** Whether the screen that started the work is still shown. */
  const alive = useCallback(() => mounted.current, []);
  const shown = message && (
    <View testID={message.tone === 'error' ? 'admin-error' : 'admin-notice'}>
      {message.tone === 'error' ? (
        <Problem>{message.text}</Problem>
      ) : (
        <Notice>{message.text}</Notice>
      )}
    </View>
  );
  return { busy, run, alive, message: shown, setMessage, prompt };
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

export const styles = StyleSheet.create({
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
});
