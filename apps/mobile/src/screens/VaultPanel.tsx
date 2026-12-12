import type { ClientContext } from '@wikistow/client';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Platform,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { Session } from '../session';
import { colors, space } from '../theme';
import {
  forget,
  keyChanges,
  lock,
  open,
  openRemembered,
  remember,
  rememberedFor,
  servedVault,
  type KeyStores,
  type Marker,
  type RememberedResult,
  type Unlocked,
  type UnlockProblem,
  type VaultLibrary,
} from '../unlock';
import { filled, type Words } from '../words';
import { Button, Problem } from './parts';

/** The phone's check, as `device.ts` names it. */
type Check = keyof Words['biometrics'];

/** What the panel needs from the phone. */
export interface VaultTools {
  send: typeof fetch;
  library: () => Promise<VaultLibrary>;
  stores: KeyStores;
  /** The face or finger check the phone has set up, if any. */
  check: () => Promise<Check | null>;
  openInBrowser: (url: string) => Promise<void>;
}

/** Something said above the passphrase, or under an open vault. */
type Notice =
  | 'wrongPassphrase'
  | 'forgotten'
  | 'notKept'
  | 'notForgotten'
  | 'unreachable'
  | 'failed';

type State =
  | { kind: 'checking' }
  /** `remembered`: a key is kept behind the check, to unlock with it again. */
  | { kind: 'locked'; remembered: Marker | null; busy: boolean; notice?: Notice }
  /** No vault to unlock here, or none reached. */
  | { kind: 'stopped'; problem: 'noVault' | 'newerFormat' | 'unreachable' | 'failed' }
  | { kind: 'open'; remembered: boolean; busy: boolean; notice?: Notice };

/**
 * Where the panel's card goes: on the locked screen, or, once the vault is
 * open, with the session it opened, wherever the open app shows it.
 */
export interface VaultFrame {
  locked(card: ReactNode): ReactNode;
  open(ctx: ClientContext, card: ReactNode): ReactNode;
}

/**
 * The vault: locked, with the passphrase and the face or finger check; or
 * open, with Lock, and the app around it (`frame`). The keys never outlive
 * the panel: leaving it, as by signing out, locks the vault.
 */
export function VaultPanel({
  words,
  session,
  accountId,
  tools,
  signedOut,
  leaving,
  frame,
}: {
  words: Words;
  session: Session;
  /** The account signed in, whose remembered key alone is used. */
  accountId: string;
  tools: VaultTools;
  /** The server no longer knows the session. */
  signedOut: () => void;
  /**
   * Whether the account is being left, as by signing out: true from the
   * moment it starts, before the panel is gone. No key is kept from then on.
   */
  leaving: () => boolean;
  frame: VaultFrame;
}) {
  const [state, setState] = useState<State>({ kind: 'checking' });
  const [passphrase, setPassphrase] = useState('');
  const [check, setCheck] = useState<Check | null>(null);
  const [rememberNext, setRememberNext] = useState(true);
  // The open vault, which leaving the panel locks, and whether it is gone.
  const unlocked = useRef<Unlocked | null>(null);
  const library = useRef<VaultLibrary | null>(null);
  const gone = useRef(false);

  // Counts what the panel started, so an answer to an earlier step that comes in after a
  // later one began (a lock, a retry) is dropped.
  const step = useRef(0);

  useEffect(
    () => () => {
      gone.current = true;
      step.current += 1;
      if (unlocked.current && library.current) lock(unlocked.current, library.current);
      unlocked.current = null;
    },
    [],
  );

  /** Take an open vault, unless the panel moved on: then it is locked at once. */
  const took = useCallback((mine: number, opened: Unlocked, lib: VaultLibrary): boolean => {
    if (gone.current || mine !== step.current) {
      lock(opened, lib);
      return false;
    }
    if (unlocked.current) lock(unlocked.current, lib);
    unlocked.current = opened;
    // However it opened: a passphrase typed before the face or finger
    // opened it would otherwise wait in the field for whoever holds the
    // phone after Lock.
    setPassphrase('');
    return true;
  }, []);

  // The latest `signedOut`, which a parent may make afresh each time it
  // draws. Read through a ref, so that drawing again never starts the
  // panel's steps over: that would ask for a face or finger again over an
  // open vault, or drop what the first run found.
  const signedOutNow = useRef(signedOut);
  signedOutNow.current = signedOut;

  /** What a failed unlock shows: some stop the panel, others ask again. */
  const failed = useCallback((problem: UnlockProblem, remembered: Marker | null) => {
    if (problem === 'signedOut') signedOutNow.current();
    else if (problem === 'noVault' || problem === 'newerFormat')
      setState({ kind: 'stopped', problem });
    else
      setState({
        kind: 'locked',
        remembered,
        busy: false,
        notice: problem === 'wrongPassphrase' ? 'wrongPassphrase' : problem,
      });
  }, []);

  /** Open with the remembered key, asking for the face or finger. */
  const withRemembered = useCallback(
    async (marker: Marker) => {
      const mine = ++step.current;
      setState({ kind: 'locked', remembered: marker, busy: true });
      const lib = (library.current ??= await tools.library());
      const result: RememberedResult = await openRemembered(session, marker, tools.stores, {
        send: tools.send,
        library: lib,
      });
      if (gone.current || mine !== step.current) {
        if (result.ok) lock(result.unlocked, lib);
        return;
      }
      if (result.ok) {
        if (took(mine, result.unlocked, lib))
          setState({ kind: 'open', remembered: true, busy: false });
      } else if (result.problem === 'notChecked') {
        setState({ kind: 'locked', remembered: marker, busy: false });
      } else if (result.problem === 'forgotten') {
        setState({ kind: 'locked', remembered: null, busy: false, notice: 'forgotten' });
      } else if (result.problem === 'unreachable') {
        // Nothing opens without the server yet: trying again asks again.
        setState({ kind: 'stopped', problem: 'unreachable' });
      } else failed(result.problem, marker);
    },
    [session, tools, took, failed],
  );

  /** Find out what to show: a remembered key goes straight to the check. */
  const start = useCallback(async () => {
    const mine = ++step.current;
    setState({ kind: 'checking' });
    const lib = (library.current ??= await tools.library());
    const found = await tools.check();
    const marker = await rememberedFor(tools.stores, session, accountId);
    if (gone.current || mine !== step.current) return;
    setCheck(found);
    // With no face or finger to ask for now, the key stays: the check may
    // be locked out for a while. Reading it once there is one says whether
    // the system dropped it.
    if (marker && found) return withRemembered(marker);
    const served = await servedVault(session, { send: tools.send, library: lib });
    if (gone.current || mine !== step.current) return;
    if (served.ok) setState({ kind: 'locked', remembered: null, busy: false });
    else if (served.problem === 'unreachable' || served.problem === 'failed')
      setState({ kind: 'stopped', problem: served.problem });
    else failed(served.problem, null);
  }, [tools, session, accountId, withRemembered, failed]);

  useEffect(() => {
    void start();
  }, [start]);

  const unlock = async () => {
    if (state.kind !== 'locked' || state.busy) return;
    const remembered = state.remembered;
    const mine = ++step.current;
    // A key kept or forgotten from here on, as by signing out, means this
    // unlock keeps none.
    const since = keyChanges(tools.stores);
    setState({ kind: 'locked', remembered, busy: true });
    const lib = (library.current ??= await tools.library());
    const result = await open(
      session,
      { kind: 'passphrase', passphrase },
      { send: tools.send, library: lib },
    );
    if (!result.ok) {
      // `changed` is only for a remembered key's version, which this doesn't give.
      if (!gone.current && mine === step.current)
        failed(result.problem === 'changed' ? 'failed' : result.problem, remembered);
      return;
    }
    if (!took(mine, result.unlocked, lib)) return;
    let kept = false;
    let notice: Notice | undefined;
    // With no face or finger to ask for now, what is kept stays as it is.
    if (check) {
      const already = await rememberedFor(tools.stores, session, accountId);
      // Gone meanwhile, as by signing out: the stores are no longer this panel's.
      if (gone.current || leaving() || mine !== step.current) return;
      if (rememberNext && already?.version === result.unlocked.version) {
        // Kept already, as after a cancelled check: writing it again would
        // ask for the finger on Android, and cancelling would lose it.
        kept = true;
      } else if (rememberNext) {
        try {
          await remember(tools.stores, session, result.unlocked, since);
          kept = true;
        } catch {
          notice = 'notKept';
        }
      } else {
        await forget(tools.stores).catch(() => {
          notice = 'notForgotten';
        });
      }
    }
    if (gone.current || mine !== step.current) return;
    setState({ kind: 'open', remembered: kept, busy: false, ...(notice && { notice }) });
  };

  /**
   * The switch on the locked screen. Turned off with a key kept, it forgets
   * the key at once: nobody turns it off to be asked for a finger next time.
   */
  const setRememberNextNow = async (on: boolean) => {
    if (state.kind !== 'locked' || state.busy) return;
    setRememberNext(on);
    if (on || !state.remembered) return;
    const mine = ++step.current;
    setState({ kind: 'locked', remembered: state.remembered, busy: true });
    try {
      await forget(tools.stores);
    } catch {
      if (gone.current || mine !== step.current) return;
      setRememberNext(true);
      setState({ ...state, busy: false, notice: 'notForgotten' });
      return;
    }
    if (gone.current || mine !== step.current) return;
    setState({ kind: 'locked', remembered: null, busy: false });
  };

  const lockNow = async () => {
    const mine = ++step.current;
    if (unlocked.current && library.current) lock(unlocked.current, library.current);
    unlocked.current = null;
    setPassphrase('');
    // The open app goes at once, while the phone is asked what it can check.
    setState({ kind: 'checking' });
    // Asked again: a face or finger set up, or a lockout ended, since the
    // panel last asked. Only asked, not used: nobody is prompted here.
    const found = await tools.check();
    const marker = found ? await rememberedFor(tools.stores, session, accountId) : null;
    if (gone.current || mine !== step.current) return;
    setCheck(found);
    setState({ kind: 'locked', remembered: marker, busy: false });
  };

  /** The switch under an open vault: remember its key now, or forget it. */
  const setRemembered = async (on: boolean) => {
    // A tap that comes in as the account is left keeps nothing.
    if (state.kind !== 'open' || state.busy || !unlocked.current || leaving()) return;
    const mine = ++step.current;
    const since = keyChanges(tools.stores);
    setState({ kind: 'open', remembered: state.remembered, busy: true });
    let kept = false;
    let notice: Notice | undefined;
    if (on) {
      try {
        await remember(tools.stores, session, unlocked.current, since);
        kept = true;
      } catch {
        notice = 'notKept';
      }
    } else {
      try {
        await forget(tools.stores);
      } catch {
        kept = true;
        notice = 'notForgotten';
      }
    }
    if (gone.current || mine !== step.current) return;
    // The locked screen's switch says the same after Lock, so the next
    // passphrase doesn't quietly undo what was chosen here.
    setRememberNext(kept);
    setState({ kind: 'open', remembered: kept, busy: false, ...(notice && { notice }) });
  };

  const checkName = check ? words.biometrics[check] : '';
  const noticeText = (notice: Notice): string => {
    if (notice === 'unreachable')
      return filled(words.unlock.unreachable, { server: session.server });
    if (notice === 'notKept' || notice === 'notForgotten')
      return filled(words.unlock[notice], { check: checkName });
    return words.unlock[notice];
  };
  const inBrowser = (path: string) =>
    void tools.openInBrowser(`${session.server}${path}`).catch(() => {});

  const checking = () =>
    frame.locked(
      <View
        style={styles.card}
        accessibilityLabel={words.unlock.checking}
        accessibilityRole="progressbar"
      >
        <ActivityIndicator color={colors.primary} />
      </View>,
    );

  if (state.kind === 'checking') return checking();

  if (state.kind === 'stopped') {
    return frame.locked(
      <View style={styles.card}>
        <Problem>
          {state.problem === 'unreachable'
            ? filled(words.unlock.unreachable, { server: session.server })
            : words.unlock[state.problem]}
        </Problem>
        {state.problem === 'noVault' && (
          <Button
            testID="set-up-in-browser"
            label={words.unlock.openBrowser}
            onPress={() => inBrowser('/vault/setup')}
          />
        )}
        {state.problem !== 'newerFormat' && (
          <Button
            testID="vault-retry"
            quiet
            label={words.unlock.retry}
            onPress={() => void start()}
          />
        )}
      </View>,
    );
  }

  if (state.kind === 'open') {
    // Open with no vault held is only ever the moment Lock takes it.
    if (!unlocked.current) return checking();
    return frame.open(
      unlocked.current.ctx,
      <View style={styles.card}>
        <Text testID="vault-open" style={styles.title}>
          {words.unlock.open}
        </Text>
        {state.notice && <Problem>{noticeText(state.notice)}</Problem>}
        {check && (
          <Remember
            testID="remember-open"
            label={filled(words.unlock.remember, { check: checkName })}
            value={state.remembered}
            disabled={state.busy}
            onChange={(on) => void setRemembered(on)}
          />
        )}
        <Button testID="lock" quiet label={words.unlock.lock} onPress={() => void lockNow()} />
      </View>,
    );
  }

  return frame.locked(
    <View style={styles.card}>
      <Text style={styles.title} accessibilityRole="header">
        {words.unlock.title}
      </Text>
      <Text style={styles.hint}>{words.unlock.hint}</Text>
      {state.notice && <Problem>{noticeText(state.notice)}</Problem>}
      {state.remembered && check && (
        <Button
          testID="unlock-remembered"
          label={filled(words.unlock.withCheck, { check: checkName })}
          busy={state.busy}
          onPress={() => state.remembered && void withRemembered(state.remembered)}
        />
      )}
      <TextInput
        testID="passphrase"
        accessibilityLabel={words.unlock.passphrase}
        placeholder={words.unlock.passphrase}
        placeholderTextColor={colors.muted}
        style={styles.field}
        value={passphrase}
        onChangeText={setPassphrase}
        onSubmitEditing={() => void unlock()}
        editable={!state.busy}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        textContentType="password"
        autoComplete="current-password"
        returnKeyType="go"
      />
      {check && (
        <Remember
          testID="remember"
          label={filled(words.unlock.remember, { check: checkName })}
          value={rememberNext}
          disabled={state.busy}
          onChange={(on) => void setRememberNextNow(on)}
        />
      )}
      <Button
        testID="unlock"
        quiet={!!(state.remembered && check)}
        label={state.busy ? words.unlock.unlocking : words.unlock.unlock}
        busy={state.busy}
        onPress={() => void unlock()}
      />
      <Text style={styles.hint}>{words.unlock.recover}</Text>
      <Button
        testID="recover-in-browser"
        quiet
        label={words.unlock.openBrowser}
        onPress={() => inBrowser('/vault/recover')}
      />
    </View>,
  );
}

function Remember({
  label,
  value,
  disabled,
  onChange,
  testID,
}: {
  label: string;
  value: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
  testID: string;
}) {
  return (
    <View style={styles.remember}>
      <Text style={styles.rememberLabel}>{label}</Text>
      <Switch
        testID={testID}
        accessibilityLabel={label}
        value={value}
        disabled={disabled}
        onValueChange={onChange}
        trackColor={{ true: colors.primary, false: colors.border }}
        // Android's own thumb is its theme's teal; iOS draws a white one.
        {...(Platform.OS === 'android' && { thumbColor: colors.card })}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.medium,
    gap: space.medium,
  },
  title: { fontSize: 18, fontWeight: '700', color: colors.foreground },
  hint: { fontSize: 15, lineHeight: 21, color: colors.muted },
  field: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
    color: colors.foreground,
    paddingHorizontal: space.medium,
    fontSize: 16,
  },
  remember: { flexDirection: 'row', alignItems: 'center', gap: space.small },
  rememberLabel: { flex: 1, fontSize: 15, color: colors.foreground },
});
