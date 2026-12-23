// You → Sign-in (#1264): the password, two-factor sign-in with its backup
// codes, passkeys, and the desktop and phone apps signed in, as the web's
// Settings → Sign-in (`packages/ui/src/settings/sign-in.tsx`) has them. Each
// asks the server, so each needs the connection, as on the web.
import { useIsFocused } from '@react-navigation/native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  AppState,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  Text,
  View,
} from 'react-native';
import {
  authCall,
  codeOf,
  codesOf,
  listApps,
  needsReauth,
  passkeysOf,
  passwordProblem,
  reauthenticate,
  securityApi,
  setupOf,
  signAppOut,
  totpCode,
  twoFactorOn,
  type OneAtATime,
  type SecurityTurns,
  type SessionSwaps,
  type TwoFactorSetup,
} from '../account-security';
import { sessionFetch, type Session } from '../session';
import { space, themed } from '../theme';
import { filled, type Words } from '../words';
import { Button, Problem } from './parts';
import {
  dayOf,
  Hint,
  LabelledField,
  Notice,
  SettingRow,
  SettingsSection,
  useOpenRow,
} from './settings-parts';
import { shown } from '../pages';

/** What the sign-in settings need from the account screen. */
export interface SecurityTools {
  words: Words;
  session: Session;
  /** `fetch` with none of the phone's cookies. */
  send: typeof fetch;
  /** The session's cookie, taken in place when a change gives a new one. */
  swaps: SessionSwaps;
  /** Each change one at a time, for as long as the account screen is shown. */
  turns: SecurityTurns;
  openInBrowser: (url: string) => Promise<void>;
  /** Whether the server answers now. */
  online: boolean;
  /**
   * A refusal for want of a session: the account screen asks the server who
   * this is, and signs out only on its word.
   */
  recheck: () => void;
}

/** The words for what a call threw. */
export function securityMessage(words: Words, error: unknown): string {
  const code = codeOf(error);
  const said = (words.authErrors as Record<string, string | undefined>)[code];
  return said ?? words.authErrors.generic;
}

/** A refusal for want of a session is the account screen's to judge. */
export function heard(recheck: () => void, error: unknown) {
  if (
    codeOf(error) === 'unauthenticated' ||
    (error instanceof Error && 'status' in error && error.status === 401)
  )
    recheck();
}

export type Reauth = <T>(action: () => Promise<T>) => Promise<T>;

/**
 * Sensitive changes need a sign-in from the last few minutes, as on the
 * web (`ReauthProvider`): an action the server refuses for that asks for
 * the password, and a code where two-factor is on, then runs once more.
 * The server marks this session as recent, rather than making a new one.
 */
export function useReauth(tools: SecurityTools): {
  withReauth: Reauth;
  prompt: ReactNode;
  /** Close a prompt still asking, which answers no, and drop what was typed. */
  cancel: () => void;
} {
  const styles = useStyles();
  const { words } = tools;
  const w = words.security;
  const [asking, setAsking] = useState(false);
  const [step, setStep] = useState<'password' | 'code'>('password');
  const [backup, setBackup] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Held between the steps: the code is checked with the password. Never kept past the prompt.
  const password = useRef('');
  const pending = useRef<((ok: boolean) => void) | null>(null);

  const finish = (ok: boolean) => {
    round.current += 1;
    pending.current?.(ok);
    pending.current = null;
    password.current = '';
    setTyped('');
    setAsking(false);
  };

  // Whether the prompt is still drawn: one asked for after it went answers
  // no at once, so the change that asked fails rather than waits for good.
  const alive = useRef(true);
  const ask = useCallback(
    () =>
      new Promise<boolean>((resolve) => {
        if (!alive.current) return resolve(false);
        pending.current?.(false);
        pending.current = resolve;
        password.current = '';
        setTyped('');
        setStep('password');
        setBackup(false);
        setProblem(null);
        setAsking(true);
      }),
    [],
  );
  // A prompt left open as the screen goes answers no, as does any asked after.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      pending.current?.(false);
      pending.current = null;
    };
  }, []);

  const withReauth = useCallback<Reauth>(
    async (action) => {
      try {
        return await action();
      } catch (error) {
        if (!needsReauth(error) || !(await ask())) throw error;
        return action();
      }
    },
    [ask],
  );

  // Counts the prompts asked and closed: a submit's answer that comes after
  // its prompt was closed (`cancel`) changes nothing, and keeps nothing typed.
  const round = useRef(0);
  const submit = async () => {
    // Offline nothing is sent; the prompt stays to try again.
    if (busy || typed === '' || !tools.online) return;
    const mine = round.current;
    setBusy(true);
    setProblem(null);
    const api = securityApi(tools.session, tools.send);
    try {
      if (step === 'password') {
        const status = await reauthenticate(api, typed);
        if (mine !== round.current) return;
        if (status === 'confirmed') return finish(true);
        password.current = typed;
        setTyped('');
        setStep('code');
      } else {
        await reauthenticate(api, password.current, {
          kind: backup ? 'backup' : 'totp',
          value: typed.trim(),
        });
        if (mine !== round.current) return;
        finish(true);
      }
    } catch (error) {
      if (mine !== round.current) return;
      heard(tools.recheck, error);
      setProblem(securityMessage(words, error));
    } finally {
      setBusy(false);
    }
  };

  const prompt = (
    <Modal
      visible={asking}
      transparent
      animationType="fade"
      onRequestClose={() => {
        if (!busy) finish(false);
      }}
    >
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        {/* Scrolls, so Continue stays in reach with large text and the keyboard up. */}
        <ScrollView
          contentContainerStyle={styles.backdropContent}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.dialog} testID="reauth">
            <Text style={styles.dialogTitle} accessibilityRole="header">
              {w.reauthTitle}
            </Text>
            <Hint>
              {step === 'password' ? w.reauthPassword : backup ? w.reauthBackup : w.reauthTotp}
            </Hint>
            <LabelledField
              // Each step, and each kind of code, a field of its own, so the
              // password never carries into the code's.
              key={step === 'password' ? 'password' : backup ? 'backup' : 'totp'}
              testID="reauth-field"
              label={
                step === 'password'
                  ? w.reauthPasswordLabel
                  : backup
                    ? w.reauthBackupLabel
                    : w.reauthCodeLabel
              }
              value={typed}
              onChangeText={setTyped}
              secureTextEntry={step === 'password'}
              textContentType={step === 'password' ? 'password' : 'oneTimeCode'}
              autoComplete={step === 'password' ? 'current-password' : 'one-time-code'}
              keyboardType={step === 'code' && !backup ? 'number-pad' : 'default'}
              editable={!busy}
              autoFocus
              onSubmitEditing={() => void submit()}
            />
            {step === 'code' && (
              <Button
                testID="reauth-switch"
                quiet
                label={backup ? w.useApp : w.useBackup}
                onPress={() => {
                  setTyped('');
                  setBackup(!backup);
                }}
              />
            )}
            {problem && <Problem>{problem}</Problem>}
            {!tools.online && (
              <Hint>{filled(w.needsConnection, { server: tools.session.server })}</Hint>
            )}
            <Button
              testID="reauth-continue"
              label={w.continue}
              busy={busy}
              onPress={() => void submit()}
            />
            <Button
              testID="reauth-cancel"
              quiet
              label={w.cancel}
              onPress={() => !busy && finish(false)}
            />
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
  const cancel = useCallback(() => {
    round.current += 1;
    pending.current?.(false);
    pending.current = null;
    password.current = '';
    setTyped('');
    setAsking(false);
  }, []);
  return { withReauth, prompt, cancel };
}

/**
 * The sign-in settings, under You. An open row is drawn only while its
 * screen is shown: leaving it drops everything typed and a prompt still
 * asking (which answers no), and nothing that answers after shows
 * anywhere. A two-factor setup's key and new backup codes stay until You is
 * left (`HeldTwoFactor`). The changes under way go on, one at a time
 * (`turns`), and the row opened again joins them.
 */
export function SignInSettings({ tools }: { tools: SecurityTools }) {
  const listed = useOpenRow() === null;
  return useIsFocused() || listed ? <SignInSection tools={tools} /> : null;
}

/** A two-factor setup under way, and backup codes just issued. */
type TwoFactorHeld = { setup: TwoFactorSetup | null; codes: string[] | null };
const NONE_HELD: TwoFactorHeld = { setup: null, codes: null };
const HeldContext = createContext<{
  held: TwoFactorHeld;
  /** Counts the times You was left: an answer from before the last is dropped. */
  visit: () => number;
  change: (visit: number, next: Partial<TwoFactorHeld>) => void;
}>({ held: NONE_HELD, visit: () => 0, change: () => {} });

/**
 * Keeps what Two-factor sign-in shows once while You is `shown`, so going
 * back to the list, by a slip of the thumb too, loses neither a setup under
 * way nor codes not yet saved. Another tab takes them away at once.
 */
export function HeldTwoFactor({ shown, children }: { shown: boolean; children: ReactNode }) {
  const [held, setHeld] = useState(NONE_HELD);
  const visits = useRef(0);
  useEffect(() => {
    if (shown) return;
    visits.current += 1;
    setHeld(NONE_HELD);
  }, [shown]);
  const value = useMemo(
    () => ({
      held: shown ? held : NONE_HELD,
      visit: () => visits.current,
      change: (visit: number, next: Partial<TwoFactorHeld>) => {
        if (visit === visits.current) setHeld((now) => ({ ...now, ...next }));
      },
    }),
    [held, shown],
  );
  return <HeldContext value={value}>{children}</HeldContext>;
}

function SignInSection({ tools }: { tools: SecurityTools }) {
  const { withReauth, prompt } = useReauth(tools);
  return (
    <SettingsSection testID="sign-in-settings">
      <ChangePassword tools={tools} />
      <TwoFactor tools={tools} withReauth={withReauth} />
      <Passkeys tools={tools} />
      <Apps tools={tools} />
      {prompt}
    </SettingsSection>
  );
}

/** A row's one change at a time (`OneAtATime`), which outlives the row's form and You. */
type Guard = { busy: boolean; guarded: (action: () => Promise<void>) => Promise<void> };

function useGuard(turn: OneAtATime): Guard {
  const busy = useSyncExternalStore(turn.subscribe, turn.busy);
  const guarded = useCallback(
    async (action: () => Promise<void>) => {
      await turn.run(action);
    },
    [turn],
  );
  return { busy, guarded };
}

/**
 * Load `queryKey` again from the server: a load still under way, from
 * before a change, is given up first, or its answer would stand as the new one.
 */
const reload = (queries: ReturnType<typeof useQueryClient>, queryKey: string[]) =>
  queries.cancelQueries({ queryKey }).then(() => queries.invalidateQueries({ queryKey }));

/** What came of a change, said under its form. */
type Outcome = { tone: 'problem' | 'notice'; text: string } | null;

function OutcomeLine({ outcome, testID }: { outcome: Outcome; testID: string }) {
  if (!outcome) return null;
  return outcome.tone === 'problem' ? (
    <Problem>{outcome.text}</Problem>
  ) : (
    <Notice testID={testID}>{outcome.text}</Notice>
  );
}

function Offline({ tools }: { tools: SecurityTools }) {
  if (tools.online) return null;
  return (
    <Hint>{filled(tools.words.security.needsConnection, { server: tools.session.server })}</Hint>
  );
}

/**
 * A new password. The server signs every other device out, and gives this
 * phone a new session, which it keeps in place of its own (`replacing`).
 */
function ChangePassword({ tools }: { tools: SecurityTools }) {
  const w = tools.words.security;
  const guard = useGuard(tools.turns.password);
  return (
    <SettingRow name={w.password} state={w.passwordState} testID="row-password">
      <PasswordForm tools={tools} guard={guard} />
    </SettingRow>
  );
}

/** Mounted only while the row is open: what was typed goes when it closes, as on the web. */
function PasswordForm({ tools, guard }: { tools: SecurityTools; guard: Guard }) {
  const { words } = tools;
  const w = words.security;
  const queries = useQueryClient();
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [problem, setProblem] = useState<ReturnType<typeof passwordProblem>>(null);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const { busy } = guard;

  const submit = () =>
    guard.guarded(async () => {
      // What it changes is the server's: offline it waits, as on the web.
      if (!tools.online) return;
      const found = passwordProblem(current, password, confirm);
      setProblem(found);
      setOutcome(null);
      if (found) return;
      try {
        const { kept } = await tools.swaps.replacing(
          (send) =>
            authCall(tools.session.server, send, '/change-password', {
              body: { currentPassword: current, newPassword: password, revokeOtherSessions: true },
            }),
          tools.send,
        );
        // Nothing typed stays once it's sent.
        setCurrent('');
        setPassword('');
        setConfirm('');
        // The other devices are signed out, and this phone's session is new.
        void reload(queries, APPS);
        // A status read meanwhile may have gone with the session this ended.
        void reload(queries, TWO_FACTOR);
        setOutcome({
          tone: 'notice',
          text: kept ? w.passwordChanged : `${w.passwordChanged} ${w.notKept}`,
        });
      } catch (error) {
        heard(tools.recheck, error);
        setOutcome({ tone: 'problem', text: securityMessage(words, error) });
      }
    });

  return (
    <>
      <Hint>{w.passwordNote}</Hint>
      <Offline tools={tools} />
      <LabelledField
        testID="password-current"
        label={w.currentPassword}
        value={current}
        onChangeText={setCurrent}
        secureTextEntry
        textContentType="password"
        autoComplete="current-password"
        problem={problem === 'currentEmpty' ? w.currentEmpty : null}
      />
      <LabelledField
        testID="password-new"
        label={w.newPassword}
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        textContentType="newPassword"
        autoComplete="new-password"
        problem={problem === 'short' ? w.short : problem === 'long' ? w.long : null}
      />
      <LabelledField
        testID="password-repeat"
        label={w.repeatPassword}
        value={confirm}
        onChangeText={setConfirm}
        secureTextEntry
        textContentType="newPassword"
        autoComplete="new-password"
        problem={problem === 'mismatch' ? w.mismatch : null}
      />
      <OutcomeLine outcome={outcome} testID="password-outcome" />
      <Button
        testID="password-submit"
        label={busy ? w.changingPassword : w.changePassword}
        busy={busy}
        onPress={() => void submit()}
      />
    </>
  );
}

const TWO_FACTOR = ['security', 'two-factor'];
const PASSKEYS = ['security', 'passkeys'];
const APPS = ['security', 'apps'];

/** Load the desktop and phone apps signed in again, as after a change that signs others out. */
export const reloadApps = (queries: ReturnType<typeof useQueryClient>) => reload(queries, APPS);

/** Set two-factor up, get new backup codes, or turn it off, as the web's `TwoFactorFlow`. */
function TwoFactor({ tools, withReauth }: { tools: SecurityTools; withReauth: Reauth }) {
  const styles = useStyles();
  const { words } = tools;
  const w = words.security;
  const state = useQuery({
    queryKey: TWO_FACTOR,
    queryFn: () => twoFactorOn(tools.session.server, sessionFetch(tools.session, tools.send)),
    // Offline nothing is asked: the row says it needs a connection.
    enabled: tools.online,
  });
  const { recheck } = tools;
  useEffect(() => {
    if (state.error) heard(recheck, state.error);
  }, [state.error, recheck]);
  // Kept while You is shown (`HeldTwoFactor`), not with this screen.
  const { held, visit, change } = use(HeldContext);
  const { setup, codes } = held;
  const [mine] = useState(visit);
  const setSetup = (next: TwoFactorSetup | null) => change(mine, { setup: next });
  const setCodes = (next: string[] | null) => change(mine, { codes: next });
  const guard = useGuard(tools.turns.twoFactor);
  const enabled = state.data === true;
  const stateText = state.isPending
    ? tools.online
      ? w.loading
      : words.authErrors.network
    : state.error
      ? securityMessage(words, state.error)
      : enabled
        ? w.twoFactorOn
        : w.twoFactorOff;
  return (
    <SettingRow
      name={w.twoFactor}
      state={stateText}
      problem={state.error ? securityMessage(words, state.error) : null}
      testID="row-two-factor"
    >
      {/* Whatever the status does: codes just issued are shown until You is left. */}
      {codes && (
        <View style={styles.box} testID="backup-codes">
          <Text style={styles.boxLabel}>{w.codes}</Text>
          <Hint>{w.codesNote}</Hint>
          <Text style={styles.mono} selectable>
            {codes.join('\n')}
          </Text>
        </View>
      )}
      {state.error ? (
        <Button
          testID="two-factor-retry"
          quiet
          label={w.retry}
          onPress={() => void state.refetch()}
        />
      ) : (
        <TwoFactorForm
          tools={tools}
          withReauth={withReauth}
          enabled={enabled}
          known={!state.isPending}
          setup={setup}
          setSetup={setSetup}
          setCodes={setCodes}
          guard={guard}
        />
      )}
    </SettingRow>
  );
}

/** Mounted only while the row is open: the password and code typed go when it closes. */
function TwoFactorForm({
  tools,
  withReauth,
  enabled,
  known,
  setup,
  setSetup,
  setCodes,
  guard,
}: {
  tools: SecurityTools;
  withReauth: Reauth;
  enabled: boolean;
  /** Whether the server said yet whether it is on. */
  known: boolean;
  setup: TwoFactorSetup | null;
  setSetup: (setup: TwoFactorSetup | null) => void;
  setCodes: (codes: string[] | null) => void;
  guard: Guard;
}) {
  const styles = useStyles();
  const { words } = tools;
  const w = words.security;
  const queries = useQueryClient();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [codeProblem, setCodeProblem] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [noApp, setNoApp] = useState(false);
  const { busy } = guard;

  const run = (action: () => Promise<void>) => () =>
    guard.guarded(async () => {
      // What it changes is the server's: offline it waits, as on the web.
      if (!tools.online) return;
      setOutcome(null);
      try {
        await action();
      } catch (error) {
        heard(tools.recheck, error);
        setOutcome({ tone: 'problem', text: securityMessage(words, error) });
      }
    });
  const server = tools.session.server;
  const signedIn = () => sessionFetch(tools.session, tools.send);
  const notKept = (kept: boolean) =>
    kept ? null : setOutcome({ tone: 'notice', text: w.notKept });

  const start = run(async () => {
    const read = await withReauth(() =>
      authCall(server, signedIn(), '/two-factor/enable', { body: { password } }),
    );
    // Email codes aren't set up, so the server always answers with TOTP's.
    setSetup(setupOf(read));
    setCode('');
    setNoApp(false);
  });
  const turnOn = run(async () => {
    const typed = totpCode(code);
    setCodeProblem(typed === null);
    if (typed === null || !setup) return;
    // The first good code turns it on, which gives this phone a new session.
    const { kept } = await withReauth(() =>
      tools.swaps.replacing(
        (send) => authCall(server, send, '/two-factor/verify-totp', { body: { code: typed } }),
        tools.send,
      ),
    );
    setCodes(setup.backupCodes);
    setSetup(null);
    setPassword('');
    setCode('');
    notKept(kept);
    void reload(queries, APPS);
    await reload(queries, TWO_FACTOR);
  });
  const turnOff = run(async () => {
    // Turning it off gives this phone a new session too.
    const { kept } = await withReauth(() =>
      tools.swaps.replacing(
        (send) => authCall(server, send, '/two-factor/disable', { body: { password } }),
        tools.send,
      ),
    );
    setPassword('');
    setCodes(null);
    notKept(kept);
    void reload(queries, APPS);
    await reload(queries, TWO_FACTOR);
  });
  const regenerate = run(async () => {
    const read = await withReauth(() =>
      authCall(server, signedIn(), '/two-factor/generate-backup-codes', { body: { password } }),
    );
    setCodes(codesOf(read));
  });

  let body: ReactNode;
  if (setup) {
    body = (
      <>
        <Hint>{w.addHint}</Hint>
        <Button
          testID="two-factor-app"
          label={w.addToApp}
          onPress={() =>
            void tools.openInBrowser(setup.uri).then(
              () => setNoApp(false),
              () => setNoApp(true),
            )
          }
        />
        {noApp && <Problem>{w.noApp}</Problem>}
        {setup.secret && (
          <View style={styles.box}>
            <Text style={styles.boxLabel}>{w.key}</Text>
            <Text style={styles.mono} selectable testID="two-factor-key">
              {setup.secret}
            </Text>
          </View>
        )}
        <LabelledField
          testID="two-factor-code"
          label={w.code}
          value={code}
          onChangeText={setCode}
          keyboardType="number-pad"
          textContentType="oneTimeCode"
          autoComplete="one-time-code"
          problem={codeProblem ? w.codeShape : null}
        />
        <OutcomeLine outcome={outcome} testID="two-factor-outcome" />
        <Offline tools={tools} />
        <Button
          testID="two-factor-turn-on"
          label={w.turnOn}
          busy={busy}
          onPress={() => void turnOn()}
        />
      </>
    );
  } else {
    body = (
      <>
        <Hint>{w.twoFactorNote}</Hint>
        <Offline tools={tools} />
        <LabelledField
          testID="two-factor-password"
          label={w.twoFactorPassword}
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          textContentType="password"
          autoComplete="current-password"
        />
        <OutcomeLine outcome={outcome} testID="two-factor-outcome" />
        {!known ? null : enabled ? (
          <>
            <Button
              testID="two-factor-codes"
              quiet
              label={w.newCodes}
              busy={busy}
              onPress={() => void regenerate()}
            />
            <Button
              testID="two-factor-off"
              quiet
              label={w.turnOff}
              busy={busy}
              onPress={() => void turnOff()}
            />
          </>
        ) : (
          <Button
            testID="two-factor-set-up"
            label={w.setUp}
            busy={busy}
            onPress={() => void start()}
          />
        )}
      </>
    );
  }
  return body;
}

/**
 * Listed and removed here; added in the browser, since a passkey belongs to
 * the server's address, which an app can use only for domains fixed when it
 * was built, as the desktop app says.
 */
function Passkeys({ tools }: { tools: SecurityTools }) {
  const styles = useStyles();
  const { words } = tools;
  const w = words.security;
  const queries = useQueryClient();
  const server = tools.session.server;
  const list = useQuery({
    queryKey: PASSKEYS,
    enabled: tools.online,
    queryFn: async () =>
      passkeysOf(
        await authCall(
          server,
          sessionFetch(tools.session, tools.send),
          '/passkey/list-user-passkeys',
          {
            method: 'GET',
          },
        ),
      ),
  });
  const { recheck } = tools;
  useEffect(() => {
    if (list.error) heard(recheck, list.error);
  }, [list.error, recheck]);
  // One added in the browser shows once the person is back.
  useEffect(() => {
    const listening = AppState.addEventListener('change', (now) => {
      if (now === 'active') void queries.invalidateQueries({ queryKey: PASSKEYS });
    });
    return () => listening.remove();
  }, [queries]);
  const [removing, setRemoving] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [noBrowser, setNoBrowser] = useState(false);
  const remove = async (id: string) => {
    // What it changes is the server's: offline it waits, as on the web.
    if (removing || !tools.online) return;
    setRemoving(id);
    setProblem(null);
    try {
      await authCall(server, sessionFetch(tools.session, tools.send), '/passkey/delete-passkey', {
        body: { id },
      });
    } catch (error) {
      heard(tools.recheck, error);
      setProblem(securityMessage(words, error));
    } finally {
      setRemoving(null);
      await reload(queries, PASSKEYS);
    }
  };
  const count = list.data?.length;
  return (
    <SettingRow
      name={w.passkeys}
      state={
        list.isPending
          ? tools.online
            ? w.loading
            : words.authErrors.network
          : list.error
            ? securityMessage(words, list.error)
            : count === 0
              ? w.passkeysNone
              : filled(w.passkeysCount, { number: (count ?? 0).toLocaleString() })
      }
      problem={list.error ? securityMessage(words, list.error) : null}
      testID="row-passkeys"
    >
      <Hint>{w.passkeysNote}</Hint>
      <Offline tools={tools} />
      {list.error && (
        <Button testID="passkeys-retry" quiet label={w.retry} onPress={() => void list.refetch()} />
      )}
      {list.data?.map((passkey) => (
        <View key={passkey.id} style={styles.item}>
          <View style={styles.itemText}>
            <Text style={styles.itemName}>
              {passkey.name ? shown(passkey.name) : w.passkeyUnnamed}
            </Text>
            <Hint>{filled(w.passkeyAdded, { day: dayOf(passkey.createdAt) })}</Hint>
          </View>
          <Button
            testID={`passkey-remove-${passkey.id}`}
            quiet
            label={w.remove}
            accessibilityLabel={
              passkey.name ? filled(w.removeName, { name: shown(passkey.name) }) : w.remove
            }
            busy={removing === passkey.id}
            onPress={() => void remove(passkey.id)}
          />
        </View>
      ))}
      {problem && <Problem>{problem}</Problem>}
      <Hint>{w.addPasskey}</Hint>
      <Button
        testID="passkeys-browser"
        quiet
        label={w.openBrowser}
        onPress={() =>
          void tools.openInBrowser(`${server}/settings/sign-in#passkeys`).then(
            () => setNoBrowser(false),
            () => setNoBrowser(true),
          )
        }
      />
      {noBrowser && <Problem>{words.problem.browser}</Problem>}
    </SettingRow>
  );
}

/**
 * The desktop and phone apps signed in, each signed out here as on the web.
 * This phone's own row says so; Sign out under You signs it out, with its
 * questions about what isn't saved.
 */
function Apps({ tools }: { tools: SecurityTools }) {
  const styles = useStyles();
  const { words } = tools;
  const w = words.security;
  const queries = useQueryClient();
  const api = securityApi(tools.session, tools.send);
  const list = useQuery({ queryKey: APPS, queryFn: () => listApps(api), enabled: tools.online });
  const { recheck } = tools;
  useEffect(() => {
    if (list.error) heard(recheck, list.error);
  }, [list.error, recheck]);
  const [ending, setEnding] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const signOut = async (id: string) => {
    if (ending || !tools.online) return;
    setEnding(id);
    setProblem(null);
    try {
      await signAppOut(api, id);
    } catch (error) {
      heard(tools.recheck, error);
      setProblem(securityMessage(words, error));
    } finally {
      setEnding(null);
      await reload(queries, APPS);
    }
  };
  const count = list.data?.length;
  return (
    <SettingRow
      name={w.apps}
      state={
        list.isPending
          ? tools.online
            ? w.loading
            : words.authErrors.network
          : list.error
            ? securityMessage(words, list.error)
            : count === 0
              ? w.appsNone
              : filled(w.appsCount, { number: (count ?? 0).toLocaleString() })
      }
      problem={list.error ? securityMessage(words, list.error) : null}
      testID="row-apps"
    >
      <Hint>{w.appsNote}</Hint>
      <Offline tools={tools} />
      {list.error && (
        <Button testID="apps-retry" quiet label={w.retry} onPress={() => void list.refetch()} />
      )}
      {list.data?.length === 0 && <Hint>{w.appsEmpty}</Hint>}
      {list.data?.map((app) => (
        <View key={app.id} style={styles.item} testID={`app-${app.device ?? 'computer'}`}>
          <View style={styles.itemText}>
            <Text style={styles.itemName}>
              {filled(app.device === 'phone' ? w.phone : w.computer, {
                day: dayOf(app.createdAt),
              })}
            </Text>
            {app.current && (
              <Hint testID="app-here">
                {w.here}. {w.hereNote}
              </Hint>
            )}
          </View>
          {!app.current && (
            <Button
              testID={`app-sign-out-${app.id}`}
              quiet
              label={w.signOut}
              busy={ending === app.id}
              onPress={() => void signOut(app.id)}
            />
          )}
        </View>
      ))}
      {problem && <Problem>{problem}</Problem>}
    </SettingRow>
  );
}

const useStyles = themed((colors) => ({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)' },
  backdropContent: { flexGrow: 1, justifyContent: 'center', padding: space.edge },
  dialog: {
    backgroundColor: colors.card,
    borderRadius: 16,
    padding: space.edge,
    gap: space.medium,
  },
  dialogTitle: { fontSize: 18, fontWeight: '700', color: colors.foreground },
  box: {
    backgroundColor: colors.background,
    borderRadius: 12,
    padding: space.medium,
    gap: space.small,
  },
  boxLabel: { fontSize: 15, fontWeight: '700', color: colors.foreground },
  mono: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 15,
    lineHeight: 22,
    color: colors.foreground,
  },
  item: { flexDirection: 'row', alignItems: 'center', gap: space.small },
  itemText: { flex: 1, gap: 2 },
  itemName: { fontSize: 15, fontWeight: '600', color: colors.foreground },
}));
