import type { ClientContext, PublicIdentity } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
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
  Platform,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { PROBE_MS, type Connection } from '../connection';
import type { Session } from '../session';
import { colors, space } from '../theme';
import {
  checkKept,
  forget,
  keptKeysNews,
  notedSuccessor,
  keyChanges,
  lock,
  open,
  openRemembered,
  remember,
  rememberedFor,
  servedVault,
  type KeptForUnlock,
  type KeyStores,
  type Marker,
  type RememberedResult,
  type Unlocked,
  type UnlockProblem,
  type VaultLibrary,
} from '../unlock';
import { filled, type Words } from '../words';
import { askToDrop } from './ask-to-drop';
import { keepEditsBeforeLock, settleEdits } from '../unsaved';
import { Button, Problem } from './parts';

// Sessions being confirmed, so each is confirmed once at a time.
const confirming = new WeakSet<ClientContext>();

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
  | 'keptRefused'
  | 'keysReplaced'
  | 'keysRollback'
  | 'forgotten'
  | 'notKept'
  | 'notForgotten'
  | 'unreachable'
  | 'offline'
  | 'changedElsewhere'
  | 'otherInstallation'
  | 'didIt'
  | 'failed';

type State =
  | { kind: 'checking' }
  /**
   * `remembered`: a key is kept behind the check, to unlock with it again.
   * `keptAt`, for `keptRefused`: when the wrapper tried offline was kept.
   */
  | {
      kind: 'locked';
      remembered: Marker | null;
      busy: boolean;
      notice?: Notice;
      keptAt?: string;
    }
  /**
   * The directory shows the keys the phone last unlocked with replaced, by
   * a chain only someone holding them could sign: the person, on another
   * device, or someone who has their old keys (section 4.6). Only the
   * person knows which, so they are asked before anything is unlocked.
   */
  | { kind: 'replaced'; remembered: Marker | null }
  /** They didn't: someone else holds their keys, and nothing opens here. */
  | { kind: 'notThem'; remembered: Marker | null }
  /** No vault to unlock here, or none reached. */
  | { kind: 'stopped'; problem: 'noVault' | 'newerFormat' | 'unreachable' | 'failed' }
  | { kind: 'open'; remembered: boolean; busy: boolean; notice?: Notice };

/**
 * Where the panel's card goes: on the locked screen, or, once the vault is
 * open, with the session it opened, wherever the open app shows it.
 */
export interface VaultFrame {
  locked(card: ReactNode): ReactNode;
  open(vault: OpenVault, card: ReactNode): ReactNode;
}

/** What the open app works with. */
export interface OpenVault {
  ctx: ClientContext;
  /** `fetch` for the session's server, as its requests are sent (`Unlocked.fetch`). */
  fetch: typeof fetch;
  /**
   * False while a session opened offline waits for the server
   * (`confirmSession`): until then nothing follows the server's changes or
   * keeps pages (ADR 0009, decision 5).
   */
  confirmed: boolean;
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
  connection,
  kept,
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
  /** Whether the server answers: told of each of the vault's requests. */
  connection: Connection;
  /** What the phone keeps for offline use, unless it can't keep anything for this account. */
  /**
   * What the phone keeps for each unlock, made afresh for it: bound to the
   * session, so once it signs out nothing it still has under way keeps
   * anything, and reading the trust marks in turn as it opens.
   */
  kept?: () => KeptForUnlock;
}) {
  const [state, setState] = useState<State>({ kind: 'checking' });
  const [passphrase, setPassphrase] = useState('');
  const [check, setCheck] = useState<Check | null>(null);
  const [rememberNext, setRememberNext] = useState(true);
  // Counts the sessions confirmed, so the open app draws again when one is.
  const [confirmations, setConfirmations] = useState(0);
  // The vault's requests tell the connection whether the server answers.
  const send = useMemo(() => connection.watch(tools.send), [connection, tools.send]);
  const online = useSyncExternalStore(connection.subscribe, () => connection.get().online);
  // Read through a ref, as `signedOut` is: the account screen may learn
  // only later that what's kept is this account's, and that mustn't start
  // the panel's steps over.
  const keptNow = useRef(kept);
  keptNow.current = kept;
  /** What the unlock keeps, as the panel's steps take it. */
  // Known offline, the unlock opens from what's kept without waiting on the server.
  const keeping = () =>
    keptNow.current
      ? {
          kept: keptNow.current(),
          offline: !connection.get().online,
          approved: approved.current,
        }
      : {};
  // The keys the person said they replaced theirs with ("I did this"): only
  // these newer keys open, and only for the next unlock.
  const approved = useRef<PublicIdentity | null>(null);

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
    // An approval of replaced keys is for one unlock.
    approved.current = null;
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
  const failed = useCallback(
    (problem: UnlockProblem, remembered: Marker | null, keptAt?: string) => {
      if (problem === 'signedOut') signedOutNow.current();
      // Newer keys the person hasn't said were theirs: they are asked.
      else if (problem === 'keysReplaced') setState({ kind: 'replaced', remembered });
      else if (problem === 'noVault' || problem === 'newerFormat')
        setState({ kind: 'stopped', problem });
      else
        setState({
          kind: 'locked',
          remembered,
          busy: false,
          notice: problem,
          ...(keptAt && { keptAt }),
        });
    },
    [],
  );

  /** Open with the remembered key, asking for the face or finger. */
  const withRemembered = useCallback(
    async (marker: Marker) => {
      const mine = ++step.current;
      setState({ kind: 'locked', remembered: marker, busy: true });
      const lib = (library.current ??= await tools.library());
      const result: RememberedResult = await openRemembered(session, marker, tools.stores, {
        send,
        library: lib,
        link: connection,
        ...keeping(),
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
        // Nothing kept to open without the server: trying again asks again.
        setState({ kind: 'stopped', problem: 'unreachable' });
      } else failed(result.problem, marker, 'keptAt' in result ? result.keptAt : undefined);
    },
    [session, tools, send, connection, took, failed],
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
    const served = await servedVault(session, {
      send,
      library: lib,
      link: connection,
      ...keeping(),
    });
    if (gone.current || mine !== step.current) return;
    // Online, the directory first, before a face, finger or passphrase is
    // asked for: keys replaced elsewhere ask who did it, and keys put in
    // their place are said, as the web does.
    // Offline, what the phone noted of them, with no wait.
    const news = !served.ok
      ? null
      : served.keptAt
        ? await keptKeysNews({ library: lib, ...keeping() })
        : await checkKept(session, { send, library: lib, ...keeping() });
    if (gone.current || mine !== step.current) return;
    if (news === 'replaced') return setState({ kind: 'replaced', remembered: marker });
    const warning = news === 'substituted' ? 'keysRollback' : null;
    // With no face or finger to ask for now, the key stays: the check may
    // be locked out for a while. Reading it once there is one says whether
    // the system dropped it.
    if (marker && found && !warning) return withRemembered(marker);
    if (served.ok)
      setState({
        kind: 'locked',
        remembered: null,
        busy: false,
        // With no answer, the passphrase opens the wrapper the phone kept.
        ...(warning ? { notice: warning } : served.keptAt ? { notice: 'offline' as const } : {}),
      });
    else if (served.problem === 'unreachable' || served.problem === 'failed')
      setState({ kind: 'stopped', problem: served.problem });
    else failed(served.problem, null);
  }, [tools, session, accountId, send, withRemembered, failed]);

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
      { send, library: lib, link: connection, ...keeping() },
    );
    if (!result.ok) {
      // `changed` is only for a remembered key's version, which this doesn't give.
      if (!gone.current && mine === step.current)
        failed(
          result.problem === 'changed' ? 'failed' : result.problem,
          remembered,
          'keptAt' in result ? result.keptAt : undefined,
        );
      return;
    }
    if (!took(mine, result.unlocked, lib)) return;
    let keptKey = false;
    let notice: Notice | undefined;
    // With no face or finger to ask for now, what is kept stays as it is.
    if (check) {
      const already = await rememberedFor(tools.stores, session, accountId);
      // Gone meanwhile, as by signing out: the stores are no longer this panel's.
      if (gone.current || leaving() || mine !== step.current) return;
      if (rememberNext && already?.version === result.unlocked.version) {
        // Kept already, as after a cancelled check: writing it again would
        // ask for the finger on Android, and cancelling would lose it.
        keptKey = true;
      } else if (rememberNext) {
        try {
          await remember(tools.stores, session, result.unlocked, since);
          keptKey = true;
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
    setState({ kind: 'open', remembered: keptKey, busy: false, ...(notice && { notice }) });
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

  /**
   * Lock: the open app goes at once. With `forgetting`, the remembered key
   * goes too, as when the passphrase changed elsewhere; `notice` says why.
   */
  const lockNow = useCallback(
    async ({
      notice,
      forgetting = false,
      first,
    }: {
      notice?: Notice;
      forgetting?: boolean;
      /** Done before the passphrase is asked for, while the panel says it is checking. */
      first?: () => Promise<unknown>;
    } = {}) => {
      const mine = ++step.current;
      if (unlocked.current && library.current) lock(unlocked.current, library.current);
      unlocked.current = null;
      setPassphrase('');
      // The open app goes at once, while the phone is asked what it can check.
      setState({ kind: 'checking' });
      // Counted before the wait: a key kept or forgotten meanwhile, as by a
      // later sign-in, isn't this panel's to forget.
      const since = keyChanges(tools.stores);
      const news = await first?.().catch(() => null);
      // Keys replaced elsewhere keep the remembered key, as the web does,
      // until the person says whether it was them; keys put in their place
      // keep it too.
      const still = !gone.current && mine === step.current && keyChanges(tools.stores) === since;
      const kept = news === 'replaced' || news === 'substituted';
      if (forgetting && !kept && still) await forget(tools.stores).catch(() => {});
      // Asked again: a face or finger set up, or a lockout ended, since the
      // panel last asked. Only asked, not used: nobody is prompted here.
      const found = await tools.check();
      const marker = found ? await rememberedFor(tools.stores, session, accountId) : null;
      if (gone.current || mine !== step.current) return;
      setCheck(found);
      if (news === 'replaced') return setState({ kind: 'replaced', remembered: marker });
      const said = news === 'substituted' ? 'keysRollback' : notice;
      setState({ kind: 'locked', remembered: marker, busy: false, ...(said && { notice: said }) });
    },
    [tools, session, accountId],
  );

  // Once the server answers, run what an offline unlock skipped
  // (`confirmSession`; ADR 0009, decision 5), one run at a time for each
  // session. Another installation, or a passphrase changed elsewhere, locks
  // the vault and forgets the remembered key, so the new passphrase is asked
  // for. A vault this version can't open locks it too, keeping the key, and
  // asks to update; so does a contacts record that fails its checks. An
  // answer like these stands however the connection goes meanwhile: only
  // Lock, or leaving, since makes it moot. With no answer again, or any
  // other failure, it is tried again shortly.
  const opened = state.kind === 'open' ? unlocked.current : null;
  useEffect(() => {
    const lib = library.current?.offline;
    const vaultLib = library.current;
    if (!opened?.ctx.unconfirmed || !online || !lib || !vaultLib) return;
    if (confirming.has(opened.ctx)) return;
    confirming.add(opened.ctx);
    let retry: ReturnType<typeof setTimeout> | undefined;
    let over = false;
    const current = () => !gone.current && unlocked.current === opened;
    void lib
      // The wrapper served isn't kept here: the next online unlock keeps it,
      // once the directory has said the keys it opens to are the person's.
      .confirmSession(opened.ctx, { keepWrapper: false })
      .then(async (outcome) => {
        if (!current()) return;
        if (outcome === 'confirmed') setConfirmations((count) => count + 1);
        else if (outcome === 'update-app') {
          await keepEditsBeforeLock();
          if (!current()) return;
          lock(opened, vaultLib);
          unlocked.current = null;
          step.current += 1;
          setState({ kind: 'stopped', problem: 'newerFormat' });
        } else {
          // Locked at once, once the editor's text is saved or kept;
          // the passphrase is asked for only once the
          // directory has said what became of the keys, so older ones don't
          // open after a rotation elsewhere (`checkKept`).
          await keepEditsBeforeLock();
          if (!current()) return;
          await lockNow({
            forgetting: true,
            notice: outcome === 'passphrase-changed' ? 'changedElsewhere' : 'otherInstallation',
            ...(outcome === 'passphrase-changed' && {
              first: () => checkKept(session, { send, library: vaultLib, ...keeping() }),
            }),
          });
        }
      })
      .catch((error: unknown) => {
        if (!current()) return;
        // The server's word that the session is over, as anywhere in the app.
        if (error instanceof ApiError && error.code === 'unauthenticated') signedOutNow.current();
        else if (error instanceof lib.CryptoError) {
          void keepEditsBeforeLock().then(() => {
            if (current()) void lockNow({ notice: 'failed' });
          });
        } else if (!over)
          retry = setTimeout(() => setConfirmations((count) => count + 1), PROBE_MS);
      })
      .finally(() => {
        confirming.delete(opened.ctx);
        // A run of this effect since found this one under way and stood
        // aside: it goes again now, with the connection as it is.
        if (over && current() && opened.ctx.unconfirmed) setConfirmations((count) => count + 1);
      });
    return () => {
      over = true;
      clearTimeout(retry);
    };
    // `keeping` reads a ref, and so isn't listed.
  }, [opened, online, confirmations, session, send, lockNow]);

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
  const noticeText = (notice: Notice, keptAt?: string): string => {
    if (notice === 'unreachable' || notice === 'otherInstallation')
      return filled(words.unlock[notice], { server: session.server });
    if (notice === 'notKept' || notice === 'notForgotten')
      return filled(words.unlock[notice], { check: checkName });
    if (notice === 'didIt') return words.unlock.didItNote;
    if (notice === 'keptRefused')
      return filled(words.unlock.keptRefused, { day: keptAt ? dayOf(keptAt) : '' });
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

  if (state.kind === 'replaced' || state.kind === 'notThem') {
    // Unlocking goes on, with the new passphrase: the remembered key is for
    // the old keys, and isn't offered.
    const didIt = () =>
      void (async () => {
        const lib = (library.current ??= await tools.library());
        approved.current = await notedSuccessor({ library: lib, ...keeping() });
        setState({ kind: 'locked', remembered: null, busy: false, notice: 'didIt' });
      })();
    if (state.kind === 'replaced')
      return frame.locked(
        <View style={styles.card}>
          <Text style={styles.title} accessibilityRole="header">
            {words.unlock.replacedTitle}
          </Text>
          <Text style={styles.hint}>{words.unlock.replacedDescription}</Text>
          <Button testID="keys-did" label={words.unlock.didIt} onPress={didIt} />
          <Button
            testID="keys-didnt"
            quiet
            label={words.unlock.didntDoIt}
            onPress={() => setState({ kind: 'notThem', remembered: state.remembered })}
          />
          <Text style={styles.hint}>{words.unlock.didItNote}</Text>
        </View>,
      );
    return frame.locked(
      <View style={styles.card}>
        <Text style={styles.title} accessibilityRole="header">
          {words.unlock.notThemTitle}
        </Text>
        <Problem>{words.unlock.notThemDescription}</Problem>
        <Text style={styles.hint}>{words.unlock.warnPeople}</Text>
        <Text style={styles.hint}>{words.unlock.changePasswordNote}</Text>
        <Button
          testID="change-password"
          label={words.unlock.changePassword}
          onPress={() => inBrowser('/settings#password')}
        />
        <Button testID="keys-was-me" quiet label={words.unlock.wasMe} onPress={didIt} />
      </View>,
    );
  }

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
    const open = unlocked.current;
    return frame.open(
      { ctx: open.ctx, fetch: open.fetch, confirmed: !open.ctx.unconfirmed },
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
        <Button
          testID="lock"
          quiet
          label={words.unlock.lock}
          onPress={() =>
            void settleEdits(() => askToDrop(words, words.edit.lockUnsaved)).then((go) => {
              if (go) void lockNow();
            })
          }
        />
      </View>,
    );
  }

  return frame.locked(
    <View style={styles.card}>
      <Text style={styles.title} accessibilityRole="header">
        {words.unlock.title}
      </Text>
      <Text style={styles.hint}>{words.unlock.hint}</Text>
      {state.notice && <Problem>{noticeText(state.notice, state.keptAt)}</Problem>}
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

/** The day `iso` falls on, as the phone writes dates. */
function dayOf(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'long' }).format(at);
  } catch {
    return at.toDateString();
  }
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
