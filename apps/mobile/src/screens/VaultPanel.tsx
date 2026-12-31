import type {
  AccountId,
  ClientContext,
  PassphraseFields,
  PublicIdentity,
  replaceKeysOperations,
  UnlockedVault,
} from '@wikistow/client';
import { useIsFocused } from '@react-navigation/native';
import { ApiError } from '@wikistow/client/api';
import { groupsTyped, pickGroups, recoveryGroups } from '@wikistow/client/recovery-groups';
import { vaultRoutes } from '@wikistow/contracts';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from 'react';
import { ActivityIndicator, AppState, Platform, Switch, Text, TextInput, View } from 'react-native';
import { securityApi } from '../account-security';
import { PROBE_MS, type Connection } from '../connection';
import type { SecretText, Session } from '../session';
import { space, themed, useColors } from '../theme';
import {
  checkKept,
  forget,
  keptKeysNews,
  notedSuccessor,
  keyChanges,
  lock,
  open,
  openRemembered,
  registerPrepared,
  type Registered,
  remember,
  rememberedFor,
  keepSentRotation,
  keepRotated,
  servedVault,
  zeroVault,
  type KeptForUnlock,
  type KeysNews,
  type KeyStores,
  type Marker,
  type RememberedResult,
  type KeysLibrary,
  type Unlocked,
  type UnlockProblem,
  type VaultLibrary,
} from '../unlock';
import {
  AutoLock,
  KeyChanges,
  LockedMeanwhile,
  NO_AUTO_LOCK,
  type OpenKeyChanges,
  passphraseFailure,
  movedNotice,
  readAutoLock,
  sendPassphraseChange,
  verifyPassword,
  writeAutoLock,
  type AutoLockChoice,
} from '../vault-keys';
import { securityMessage, useReauth, type Reauth, type SecurityTools } from './SignInSettings';
import {
  useFormStyles,
  passphraseText,
  PassphraseForm,
  RecoveryKeyForm,
  SaveRecoveryKeyForm,
  useSending,
  type Said,
  type Sending,
} from './VaultForms';
import { HeldSetup } from '../vault-setup';
import { filled, type Words } from '../words';
import { useAskToDrop } from './ask-to-drop';
import { keepEditsBeforeLock, lockUnlessStayed, settleEdits, type Wanted } from '../unsaved';
import { picks, type PickAccount } from '../held-picks';
import { awayTimer } from '../../modules/wikistow-page';
import { Hint, Notice as NoticeLine, SwitchRow } from './settings-parts';
import { noteActivity, onActivity } from '../activity';
import { finishLanded, HeldRotation, sameKeyring, type RotationOutcome } from '../replace-keys';

type PreparedRotation = replaceKeysOperations.PreparedRotation;
import { Button, Problem } from './parts';
import type { DeclineAccount, OwedDeclines } from '../declined';

/** What a passphrase change came to (`changeOpenPassphrase`), which a lock waiting for it says. */
type ChangeOutcome = 'changed' | 'changedForgot' | 'unknown' | 'unknownForgot';

/**
 * What any key change came to, as a lock waiting for it says: a passphrase
 * change's, or a rotation's (Replace my keys) once it landed (`replaced`),
 * may have (`replaceUnknown`), or changed nothing (`nothing`).
 */
type KeyOutcome = ChangeOutcome | 'replaced' | 'replaceUnknown' | 'nothing';

// Sessions being confirmed, so each is confirmed once at a time.
const confirming = new WeakSet<ClientContext>();

/** The phone's check, as `device.ts` names it. */
type Check = keyof Words['biometrics'];

/** What the panel needs from the phone, whichever account is open. */
export interface PhoneTools {
  send: typeof fetch;
  library: () => Promise<VaultLibrary>;
  /** The face or finger check the phone has set up, if any. */
  check: () => Promise<Check | null>;
  openInBrowser: (url: string) => Promise<void>;
}

/** What the panel needs: the phone's, and the account's own stores. */
export interface VaultTools extends PhoneTools {
  stores: KeyStores;
  /** Where the phone keeps how the vault locks by itself (`vault-keys.ts`). */
  autoLock: SecretText;
  /** The warnings a decline of someone's new key still owes (`declined.ts`). */
  declined: OwedDeclines;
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
  /** Locked once a passphrase change ended: it changed, or may have. */
  | 'lockedChanged'
  | 'lockedUnknown'
  /** Locked once Replace my keys ended: the keys were replaced, or may have been. */
  | 'lockedReplaced'
  | 'lockedReplaceUnknown'
  /** Locked once Replace my keys landed, the person having asked to change their password too. */
  | 'replacedPassword'
  /** Set up here, the vault didn't open at once: the new passphrase opens it. */
  | 'setUp'
  /** Another vault was set up for the account meanwhile, so this one wasn't. */
  | 'setUpElsewhere'
  | 'failed';

/** What a lock says of a key change, which the person may see nowhere else. */
const KEY_CHANGE_NOTICES: ReadonlySet<Notice> = new Set<Notice>([
  'lockedChanged',
  'lockedUnknown',
  'lockedReplaced',
  'lockedReplaceUnknown',
  'replacedPassword',
]);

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
  /** The recovery key opens the vault, as the web's recovery page does. */
  | { kind: 'recovering'; busy: boolean; problem: string | null }
  /** Opened with the recovery key: a new passphrase before anything else. */
  | { kind: 'newPassphrase' }
  /** No vault yet: one is made here, as the web's setup page makes it (#1299). */
  | { kind: 'setup' }
  /**
   * The vault made here (`HeldSetup`), held until its recovery key is saved:
   * two of its groups (`asked`) are typed back, and then it is registered.
   */
  | { kind: 'setupSave'; asked: [number, number]; busy: boolean; problem: string | null }

  /**
   * `said`: what the last passphrase change on this open vault came to, once
   * it landed or may have: said at the top of You and of Vault and keys
   * (`VaultParts`), and goes with the vault. Kept as the outcome, so it is
   * said in the words the face or finger switch agrees with (#1324).
   */
  | {
      kind: 'open';
      remembered: boolean;
      busy: boolean;
      notice?: Notice;
      said?: ChangeOutcome;
    };

/**
 * Where the panel's card goes: on the locked screen, or, once the vault is
 * open, with the session it opened, wherever the open app shows it.
 */
export interface VaultFrame {
  locked(card: ReactNode): ReactNode;
  open(vault: OpenVault, parts: VaultParts): ReactNode;
}

/** What the You tab shows of the open vault (#1526), each where it belongs. */
export interface VaultParts {
  /** What the vault has to say, such as what a passphrase change came to; null for nothing. */
  notices: ReactNode;
  /** The face or finger switch, where the phone has a check. */
  remember: ReactNode;
  /** **Lock vault**, which waits (`busy`) for a key change in flight. */
  lock: { busy: boolean; run: () => void };
  /** The recent-sign-in prompt of the vault's own changes: over the whole tab. */
  prompt: ReactNode;
}

/** The vault, as the account's screen locks it before another account opens (#1866). */
export interface VaultLock {
  /** Whether keys are open now. */
  open: () => boolean;
  /**
   * Lock as **Lock vault** does, asking about what couldn't be saved. With
   * nothing open there is nothing to do. Null where the person stays; else
   * what the locked screen would have said of a key change, or, `covered`
   * by another screen, did say unseen.
   */
  lock: (covered: boolean) => Promise<{ said: string | null } | null>;
  /** Lock without asking, keeping an editor's text to copy, or as it is kept already. */
  now: () => Promise<void>;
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
  /** What the vault's settings under You change (`VaultSettings`). */
  keys: VaultKeysTools;
}

/** What the vault's settings under You change (#1265). */
export interface VaultKeysTools {
  /** How the vault locks by itself, and choosing it. */
  lockChoice: AutoLockChoice;
  /** False if the phone couldn't keep it: the choice before stays. */
  chooseLock: (choice: AutoLockChoice) => Promise<boolean>;
  /**
   * Sending a new passphrase, and what came of it: kept with the panel, so
   * the form drawn again (as after leaving You) joins the send under way
   * and says how the last one ended, and nothing typed outlives the form.
   */
  passphrase: Sending;
  /** Counts the changes that landed or may have: the apps signed in load again. */
  landed: number;
  /** Replace my keys (#1265 part 2), on the vault open now; absent in a build without the calls. */
  rotation: RotationTools | undefined;
}

/** What Replace my keys does with the open vault (`VaultPanel`). */
export interface RotationTools {
  ctx: ClientContext;
  vault: UnlockedVault;
  /** The client library's calls the screens make, loaded once libsodium is ready. */
  client: KeysLibrary;
  /**
   * Make a rotation, held until it is sent: the new passphrase checked as a
   * passphrase change's is, then refused if it opens the vault now. Answers
   * why nothing was made, or null once one is held.
   */
  prepare: (input: {
    fields: PassphraseFields;
    keep: readonly string[];
    shown: { live: readonly string[]; keepable: readonly string[] };
    password: boolean;
  }) => Promise<string | null>;
  /** The rotation held, if any: its recovery key, and whether it was sent or ended. */
  held: () => HeldRotation<PreparedRotation> | null;
  /** The send under way, the whole of it, if any. */
  running: () => Promise<RotationOutcome> | null;
  /** Send `held`, the rotation the screen shows, or join its send under way. */
  send: (held: HeldRotation<PreparedRotation>) => Promise<RotationOutcome>;
  /** The screen that started a preparation closed: it is kept by nobody. */
  cancelPreparing: () => void;
  /** The recent-sign-in prompt, drawn in the screen while it is shown (`screenShown`). */
  prompt: ReactNode;
  screenShown: (shown: boolean) => void;
  /** Drop a rotation held that nothing was sent for, to start again. */
  restart: () => void;
  /** The warnings a decline owes, kept with the account until seen. */
  declined: { owed: OwedDeclines; account: DeclineAccount };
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
  security,
  openChanges,
  locks,
}: {
  words: Words;
  session: Session;
  /** What a recent sign-in asks with (`useReauth`). */
  security: SecurityTools;
  /** Told of the open vault's key changes, so signing out waits for a write in flight. */
  openChanges?: OpenKeyChanges;
  /** Given how to lock the vault from outside the panel. */
  locks?: RefObject<VaultLock | null>;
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
  const colors = useColors();
  const formStyles = useFormStyles();
  const styles = useStyles();
  const [state, setState] = useState<State>({ kind: 'checking' });
  const [passphrase, setPassphrase] = useState('');
  // What was typed is for the locked screen it was typed on: any move to
  // another (recovery, an open vault, a question) drops it, as the web's
  // forms drop theirs as they go.
  const [typedOn, setTypedOn] = useState<State['kind']>('checking');
  if (state.kind !== typedOn) {
    setTypedOn(state.kind);
    if (passphrase !== '') setPassphrase('');
  }
  const [check, setCheck] = useState<Check | null>(null);
  const [rememberNext, setRememberNext] = useState(true);
  // Counts the sessions confirmed, so the open app draws again when one is.
  const [confirmations, setConfirmations] = useState(0);
  // Changing the passphrase, and the recovery's new one, need a recent sign-in.
  const { withReauth, prompt, cancel: cancelReauth } = useReauth(security);
  // How the vault locks by itself, as the phone kept it.
  const [lockChoice, setLockChoice] = useState<AutoLockChoice>(NO_AUTO_LOCK);
  useEffect(() => {
    void readAutoLock(tools.autoLock).then((choice) => {
      if (!gone.current) setLockChoice(choice);
    });
  }, [tools.autoLock]);
  const autoLock = useRef<AutoLock | null>(null);
  // The keys open now, from the moment `took` takes them: what the locks watch.
  const [keysOpen, setKeysOpen] = useState<Unlocked | null>(null);
  // Read through a ref, as the parent may make it afresh.
  const openChangesNow = useRef(openChanges);
  openChangesNow.current = openChanges;
  // Replace my keys' screen is shown: the recent-sign-in prompt is drawn in
  // it, as iOS shows no modal beside another.
  const [rotationScreen, setRotationScreen] = useState(false);
  // A preparation whose screen closed is kept by nobody: stable, so a
  // redraw never cuts one short.
  const cancelPreparing = useCallback(() => {
    preparing.current += 1;
  }, []);
  // Lock, pressed, waiting for what is under way.
  const [lockingByHand, setLockingByHand] = useState(false);
  // The open vault's key changes, which a lock holds and waits for (`KeyChanges`).
  const changes = useRef<KeyChanges<KeyOutcome> | null>(null);
  // A rotation made here and not yet answered (Replace my keys): held with
  // the open vault, so the screen closed and opened again sends the same one.
  const heldRotation = useRef<HeldRotation<PreparedRotation> | null>(null);
  // Counts preparations, so only the latest is kept.
  const preparing = useRef(0);
  // The open vault a rotation landed on, from the moment it landed until it
  // locks: its key is never remembered again (`finishLanded`).
  const landedOn = useRef<Unlocked | null>(null);
  const lockChoiceNow = useRef(lockChoice);
  lockChoiceNow.current = lockChoice;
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
  const askToDrop = useAskToDrop();
  // Whose vault a pick is made in (#1378): this panel's account, on its server.
  const pickAccount = useRef<PickAccount>({ server: session.server, accountId });
  pickAccount.current = { server: session.server, accountId };
  // A photo or file chosen while the vault locked, waiting for this account's unlock.
  const pickKept = useSyncExternalStore(picks.subscribe, () => picks.keptFor(pickAccount.current));

  // Counts what the panel started, so an answer to an earlier step that comes in after a
  // later one began (a lock, a retry) is dropped.
  const step = useRef(0);

  // Setup's keys (#1299), the panel's alone, so a lock or leaving zeroes
  // them at once: the vault made here and not yet registered, while its
  // recovery key is saved; then the copy of its vault key opening it.
  const setupHeld = useRef<HeldSetup | null>(null);
  const openingKey = useRef<Uint8Array | null>(null);
  // Whether setup holds keys, for the locks.
  const [setupKeys, setSetupKeys] = useState(false);
  // A registration under way: a lock waits for it before looking again.
  const registering = useRef<Promise<Registered> | null>(null);
  // The open vault whose remembered key a passphrase change forgot, until
  // the switch keeps one again: a later change on it still says so (#1324).
  const forgottenOn = useRef<Unlocked | null>(null);
  // The vault locked with nobody able to tell which passphrase opens it
  // (#1323): the locked screen says so past a wrong try, until one opens it.
  const cantTell = useRef(false);

  // Whether a picker that is another app's screen locks the vault (#1891).
  useEffect(() => picks.lockOnLeaving(lockChoice.background), [lockChoice.background]);

  // Whether the app is in front, for a pick that lands while it isn't (#1378).
  useEffect(() => {
    picks.appState(AppState.currentState ?? 'unknown');
    const listening = AppState.addEventListener('change', (now) => picks.appState(now));
    return () => listening.remove();
  }, []);

  useEffect(
    () => () => {
      gone.current = true;
      step.current += 1;
      // Keys prepared for a rotation go too, as the open vault's do, and a vault made here.
      dropRotation();
      setupHeld.current?.drop();
      setupHeld.current = null;
      openingKey.current?.fill(0);
      openingKey.current = null;
      changes.current?.close();
      openChangesNow.current?.use(null);
      if (unlocked.current && library.current) lock(unlocked.current, library.current);
      unlocked.current = null;
      // Signed out, or another account's: a pick kept for this one goes (#1378).
      picks.forget(pickAccount.current);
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
    changes.current?.close();
    unlocked.current = opened;
    // A pick kept across a lock goes on now (#1378), in this account's vault only.
    picks.opened(pickAccount.current);
    changes.current = new KeyChanges();
    openChangesNow.current?.use(changes.current as KeyChanges<unknown>);
    // Opened with the face or finger, or offline by the wrapper the phone kept:
    // which passphrase the server takes is still not known.
    if (cantTell.current) changes.current.keep('unknown', 'later');
    // The locks watch from here, before what follows the unlock (a key
    // remembered, which may wait for a finger): a departure meanwhile counts.
    setKeysOpen(opened);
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
      // No vault yet: it is set up here, where the phone's build makes one.
      else if (problem === 'noVault' && library.current?.setup) setState({ kind: 'setup' });
      else if (problem === 'noVault' || problem === 'newerFormat')
        setState({ kind: 'stopped', problem });
      else
        setState({
          kind: 'locked',
          remembered,
          busy: false,
          notice: problem === 'malformedKey' ? 'failed' : problem,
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

  /**
   * Find out what to show: a remembered key goes straight to the check.
   * `notice`, said above the passphrase if that is what's asked for.
   */
  const start = useCallback(
    async (notice?: Notice) => {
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
          ...(warning
            ? { notice: warning }
            : served.keptAt
              ? { notice: 'offline' as const }
              : news === 'replacedHere'
                ? { notice: 'lockedReplaced' as const }
                : notice
                  ? { notice }
                  : {}),
        });
      else if (served.problem === 'unreachable' || served.problem === 'failed')
        setState({ kind: 'stopped', problem: served.problem });
      else failed(served.problem, null);
    },
    [tools, session, accountId, send, withRemembered, failed],
  );

  useEffect(() => {
    void start();
  }, [start]);

  /**
   * Leave setup, as a lock does: its keys are zeroed at once, and once a
   * registration under way has settled, the panel looks again, so a vault
   * that registered asks for the new passphrase and one that didn't sets
   * up afresh. What was under way finds its step gone, and keeps nothing.
   */
  const endSetup = useCallback(() => {
    step.current += 1;
    setupHeld.current?.drop();
    setupHeld.current = null;
    openingKey.current?.fill(0);
    openingKey.current = null;
    setSetupKeys(false);
    setState({ kind: 'checking' });
    const mine = step.current;
    void (registering.current ?? Promise.resolve(null))
      .catch(() => null)
      .then((registered) => {
        if (gone.current || mine !== step.current) return;
        // What the server answered stands: a session it ended signs out, and
        // another vault registered meanwhile is said, as when nothing locked.
        if (registered?.kind === 'signedOut') return signedOutNow.current();
        void start(registered?.kind === 'exists' ? 'setUpElsewhere' : undefined);
      });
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
    if (!result.unlocked.ctx.unconfirmed) cantTell.current = false;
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
  /**
   * The keys go, at once, with all that watches them: a recent sign-in
   * still being asked for (which answers no), the key changes, and the locks.
   */
  /** A rotation not yet answered goes with the keys: the next one is made afresh. */
  const dropRotation = () => {
    preparing.current += 1;
    if (heldRotation.current) zeroVault(heldRotation.current.prepared.vault);
    heldRotation.current = null;
  };

  const dropKeys = useCallback(() => {
    dropRotation();
    forgottenOn.current = null;
    landedOn.current = null;
    cancelReauth();
    changes.current?.close();
    changes.current = null;
    openChangesNow.current?.use(null);
    setKeysOpen(null);
    if (unlocked.current && library.current) lock(unlocked.current, library.current);
    unlocked.current = null;
    // A pick that lands from now on is kept for after the unlock (#1378).
    picks.closed();
  }, [cancelReauth]);

  // What the last lock had to say of a key change, for one who goes on to another account.
  const lockedWith = useRef<Notice | null>(null);
  const lockNow = useCallback(
    async ({
      notice,
      forgetting = false,
      first,
    }: {
      /** What the locked screen says: worked out from what `first` found, where that decides it. */
      notice?: Notice | ((news: KeysNews) => Notice);
      forgetting?: boolean;
      /** Done before the passphrase is asked for, while the panel says it is checking. */
      first?: () => Promise<KeysNews>;
    } = {}) => {
      const mine = ++step.current;
      const noted = (now: Notice | undefined) => {
        lockedWith.current = now && KEY_CHANGE_NOTICES.has(now) ? now : null;
      };
      noted(typeof notice === 'function' ? undefined : notice);
      dropKeys();
      setPassphrase('');
      // The open app goes at once, while the phone is asked what it can check.
      setState({ kind: 'checking' });
      // Counted before the wait: a key kept or forgotten meanwhile, as by a
      // later sign-in, isn't this panel's to forget.
      const since = keyChanges(tools.stores);
      const news = (await first?.().catch(() => null)) ?? null;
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
      const said =
        typeof notice === 'function'
          ? notice(news)
          : news === 'substituted'
            ? 'keysRollback'
            : notice;
      if (typeof notice === 'function') noted(said);
      setState({ kind: 'locked', remembered: marker, busy: false, ...(said && { notice: said }) });
    },
    [tools, session, accountId, dropKeys],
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
          await keepEditsBeforeLock(current);
          if (!current()) return;
          dropKeys();
          step.current += 1;
          setState({ kind: 'stopped', problem: 'newerFormat' });
        } else {
          // Locked at once, once the editor's text is saved or kept;
          // the passphrase is asked for only once the
          // directory has said what became of the keys, so older ones don't
          // open after a rotation elsewhere (`checkKept`).
          await keepEditsBeforeLock(current);
          if (!current()) return;
          if (outcome === 'passphrase-changed') {
            // The vault moved, so whether it did is known now (#1936).
            const mayBeOurs = cantTell.current;
            cantTell.current = false;
            await lockNow({
              forgetting: true,
              notice: (news) => movedNotice(news, mayBeOurs),
              first: () => checkKept(session, { send, library: vaultLib, ...keeping() }),
            });
          } else await lockNow({ forgetting: true, notice: 'otherInstallation' });
        }
      })
      .catch((error: unknown) => {
        if (!current()) return;
        // The server's word that the session is over, as anywhere in the app.
        if (error instanceof ApiError && error.code === 'unauthenticated') signedOutNow.current();
        else if (error instanceof lib.CryptoError) {
          void keepEditsBeforeLock(current).then(() => {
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
  }, [opened, online, confirmations, session, send, lockNow, dropKeys]);

  /** The switch under an open vault: remember its key now, or forget it. */
  const setRemembered = async (on: boolean) => {
    // A tap that comes in as the account is left keeps nothing.
    if (state.kind !== 'open' || state.busy || !unlocked.current || leaving()) return;
    // A rotation landed: the old vault key is remembered nowhere again.
    if (landedOn.current === unlocked.current) return;
    const mine = ++step.current;
    const since = keyChanges(tools.stores);
    // What a passphrase change came to stays said on the card; once the key
    // is remembered again, without saying the phone no longer unlocks with it.
    const keepSaid = (now: State, rememberedNow = false) =>
      now.kind === 'open' && now.said
        ? { said: rememberedNow ? withoutForgotten(now.said) : now.said }
        : {};
    setState((now) => ({
      kind: 'open',
      remembered: state.remembered,
      busy: true,
      ...keepSaid(now),
    }));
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
    // Kept again: a later change on this vault has nothing forgotten to say.
    if (on && kept) forgottenOn.current = null;
    // The locked screen's switch says the same after Lock, so the next
    // passphrase doesn't quietly undo what was chosen here.
    setRememberNext(kept);
    setState((now) => ({
      kind: 'open',
      remembered: kept,
      busy: false,
      ...(notice && { notice }),
      ...keepSaid(now, on && kept),
    }));
  };

  /** The library with the calls for making keys, which the phone's build has. */
  const keysLibrary = async () => {
    const lib = (library.current ??= await tools.library());
    if (!lib.keys) throw new Error('This build makes no vaults');
    return { lib, keys: lib.keys };
  };
  /** What a vault step's failure says, in the words of the web's `vaultMessage`. */
  const vaultText = (error: unknown): string => {
    const code = error instanceof Error && 'code' in error ? String(error.code) : '';
    if (code === 'decrypt-failed') return words.vaultKeys.decryptFailed;
    if (code === 'malformed') return words.vaultKeys.malformed;
    if (code === 'kdf-failed') return words.vaultKeys.kdfFailed;
    return securityMessage(words, error);
  };
  /**
   * The new passphrase typed, checked on the phone, then the account
   * password with the server (`confirmNewPassphrase`), which never sees the
   * passphrase. A refusal says why; a value goes on.
   */
  const checked = async (
    fields: PassphraseFields,
  ): Promise<{ value: string } | { problem: string }> => {
    const { keys } = await keysLibrary();
    const confirmed = await keys.confirmNewPassphrase(
      fields,
      verifyPassword(securityApi(session, tools.send)),
    );
    if ('problem' in confirmed)
      return { problem: passphraseText(words, confirmed.problem, keys.minPassphrase) };
    return confirmed;
  };

  /** Forget the key remembered behind the face or finger: it names the old passphrase's vault version. */
  const forgetRemembered = async (): Promise<boolean> => {
    const had = (await rememberedFor(tools.stores, session, accountId)) !== null;
    // Even with none kept: a key still being written behind the finger (the
    // switch under the open vault) names the old version, and forgetting
    // counts at once, so that write keeps nothing.
    try {
      await forget(tools.stores);
    } catch {
      // Left, it names the old version, and the next open forgets it.
      return false;
    }
    if (!had) return false;
    // The locked screen's switch says the same, so the next unlock keeps nothing unasked.
    setRememberNext(false);
    return true;
  };

  /**
   * A new passphrase for the open vault (#1265), as the web's Settings and
   * recovery change it (`changeVaultPassphrase`): the same vault key, keys
   * and recovery key under a new passphrase. The server signs every other
   * device out. The wrapper is kept for unlocking offline, and the key the
   * phone remembered, which names the old version, is forgotten, as a
   * browser that remembers the unlock forgets it.
   */
  const changeOpenPassphrase = useCallback(
    async (open: Unlocked, passphrase: string, reauth: Reauth): Promise<ChangeOutcome> => {
      const { lib, keys } = await keysLibrary();
      // Each try is sent through the open vault's changes, which a lock
      // holds and waits for; never the recent sign-in asked for between.
      return reauth(() => {
        const owner = changes.current;
        // Locked, or locked and opened again, since it began: nothing is
        // sent for a vault the person didn't change it for.
        if (gone.current || !owner || unlocked.current !== open) throw new LockedMeanwhile();
        return owner.send(async (writing): Promise<ChangeOutcome> => {
          const sent = await sendPassphraseChange(
            open.ctx.api,
            (tracked) =>
              keys.changeVaultPassphrase({
                api: tracked,
                crypto: lib.crypto,
                vault: open.vault,
                passphrase,
              }),
            // Just before the write goes: nothing is written for a vault
            // that locked, began to, or is being signed out of meanwhile.
            () => {
              if (gone.current || leaving() || unlocked.current !== open)
                throw new LockedMeanwhile();
              writing();
            },
          );
          if (sent.outcome === 'unknown') {
            // It may have landed: the key remembered may no longer open it.
            const forgot = await forgetRemembered();
            if (unlocked.current === open)
              setState((now) => (now.kind === 'open' ? { ...now, remembered: false } : now));
            if (forgot) forgottenOn.current = open;
            return forgot || forgottenOn.current === open ? 'unknownForgot' : 'unknown';
          }
          // From here it is changed, whatever the phone manages next. A session
          // opened offline compares the version once the server answers: this
          // change is this phone's own.
          if (open.ctx.unconfirmed) open.ctx.unconfirmed.vaultVersion = sent.changed.version;
          open.version = sent.changed.version;
          const keeping = keptNow.current?.();
          if (keeping && lib.offline)
            await lib.offline.keepWrapper(keeping.content, sent.changed).catch(() => {});
          const forgot = await forgetRemembered();
          if (unlocked.current === open)
            setState((now) => (now.kind === 'open' ? { ...now, remembered: false } : now));
          if (forgot) forgottenOn.current = open;
          return forgot || forgottenOn.current === open ? 'changedForgot' : 'changed';
        });
      });
    },
    // `keysLibrary`, `forgetRemembered` and `keptNow` read refs and props that stay.
    [session, accountId, tools],
  );

  /**
   * What a passphrase change's outcome says. A key forgotten with no face
   * or finger to name says nothing of it: the switch isn't shown either.
   */
  const outcomeText = (outcome: ChangeOutcome): { tone: 'problem' | 'notice'; text: string } => {
    const w = words.vaultKeys;
    const named = checkName !== '';
    if (outcome === 'changed' || (outcome === 'changedForgot' && !named))
      return { tone: 'notice', text: w.changed };
    if (outcome === 'changedForgot')
      return { tone: 'notice', text: filled(w.changedForgot, { check: checkName }) };
    if (outcome === 'unknown' || !named) return { tone: 'problem', text: w.unknown };
    return { tone: 'problem', text: filled(w.unknownForgot, { check: checkName }) };
  };

  /** What the passphrase form says of a change, as the web's does. */
  const attemptChange = async (
    fields: PassphraseFields,
  ): Promise<
    { open: Unlocked; outcome: ChangeOutcome } | { tone: 'problem' | 'notice'; text: string } | null
  > => {
    // The vault it is for, as the form was sent: checked again before anything goes.
    const open = unlocked.current;
    if (!open) return { tone: 'problem', text: words.vaultKeys.locked };
    const said = await refusalOf(open, fields);
    // A refusal for a vault since locked is no longer anyone's to read.
    if (said && !('outcome' in said) && unlocked.current !== open) return null;
    return said;
  };

  /** A change sent for `open`: what it came to, or why nothing changed. */
  const refusalOf = async (
    open: Unlocked,
    fields: PassphraseFields,
  ): Promise<
    { open: Unlocked; outcome: ChangeOutcome } | { tone: 'problem' | 'notice'; text: string }
  > => {
    // A session opened offline sends nothing until the server confirms it.
    if (open.ctx.unconfirmed)
      return { tone: 'problem', text: filled(words.vaultKeys.offline, { server: session.server }) };
    try {
      const value = await checked(fields);
      if ('problem' in value) return { tone: 'problem', text: value.problem };
      return { open, outcome: await changeOpenPassphrase(open, value.value, withReauth) };
    } catch (error) {
      // Refused as a lock began: said so while the vault is still open, as
      // when the lock couldn't save an editor's text and so didn't happen.
      if (error instanceof LockedMeanwhile)
        return {
          tone: 'problem',
          text: unlocked.current === open ? words.vaultKeys.notSent : words.vaultKeys.locked,
        };
      const failure = passphraseFailure(error);
      if (failure !== 'other') return { tone: 'problem', text: words.vaultKeys[failure] };
      return { tone: 'problem', text: vaultText(error) };
    }
  };

  /** Open with the recovery key, judged as an unlock is; a new passphrase comes next. */
  const recover = async (recoveryKey: string) => {
    if (state.kind !== 'recovering' || state.busy) return;
    const mine = ++step.current;
    setState({ kind: 'recovering', busy: true, problem: null });
    const lib = (library.current ??= await tools.library());
    const result = await open(
      session,
      { kind: 'recovery-key', recoveryKey },
      // From the server's own wrapper only: the new passphrase it asks for
      // goes to the server, and a recovery key is judged against what the
      // server holds now, never an older wrapper the phone kept.
      { send, library: lib, link: connection, ...keeping(), offline: false, serverOnly: true },
    );
    if (gone.current || mine !== step.current) {
      if (result.ok) lock(result.unlocked, lib);
      return;
    }
    if (result.ok) {
      if (took(mine, result.unlocked, lib)) setState({ kind: 'newPassphrase' });
      return;
    }
    const { problem } = result;
    // As an unlock's: a newer format asks for an update, which trying again can't help.
    if (problem === 'signedOut' || problem === 'keysReplaced' || problem === 'newerFormat')
      return failed(problem, null);
    setState({
      kind: 'recovering',
      busy: false,
      problem:
        problem === 'wrongPassphrase' || problem === 'keptRefused'
          ? words.vaultKeys.decryptFailed
          : problem === 'malformedKey'
            ? words.vaultKeys.malformed
            : problem === 'unreachable'
              ? filled(words.unlock.unreachable, { server: session.server })
              : problem === 'keysRollback'
                ? words.unlock.keysRollback
                : words.unlock.failed,
    });
  };

  /** The new passphrase after recovery, before the vault is shown; changed, the vault opens. */
  const recoveredPassphrase = async (fields: PassphraseFields) => {
    const result = await attemptChange(fields);
    if (!result || !('outcome' in result)) return result;
    const { open, outcome } = result;
    if (unlocked.current !== open) return null;
    if (outcome === 'changed' || outcome === 'changedForgot') {
      // Said on the open card, as the settings' change says it: with the
      // remembered key forgotten, that this phone no longer unlocks with it.
      setState({ kind: 'open', remembered: false, busy: false, said: outcome });
      cantTell.current = false;
      changes.current?.keep(outcome, 'seen');
      return null;
    }
    // It may have landed: still on this vault's new passphrase, to send again.
    return outcomeText(outcome);
  };

  /**
   * The settings' passphrase change. Its form says only refusals, which
   * changed nothing. What a change came to once it landed or may have is
   * said on the open vault's card, and the apps signed in are loaded again.
   */
  const settingsChange = async (fields: PassphraseFields) => {
    const result = await attemptChange(fields);
    if (!result || !('outcome' in result)) return result;
    const { open, outcome } = result;
    if (unlocked.current === open) {
      setState((now) => (now.kind === 'open' ? { ...now, said: outcome } : now));
      const known = outcome === 'changed' || outcome === 'changedForgot';
      changes.current?.keep(outcome, known ? 'seen' : 'later');
      setLanded((count) => count + 1);
    }
    return null;
  };

  /**
   * Setup's first step (#1299): the passphrase typed, checked as a change's
   * is (`checked`), then the vault made on the phone. Nothing is sent.
   */
  const setupChoose = async (fields: PassphraseFields): Promise<Said> => {
    if (state.kind !== 'setup') return null;
    const mine = ++step.current;
    try {
      const lib = (library.current ??= await tools.library());
      if (!lib.setup) return { tone: 'problem', text: words.unlock.failed };
      const value = await checked(fields);
      if ('problem' in value) return { tone: 'problem', text: value.problem };
      if (gone.current || mine !== step.current) return null;
      const prepared = await lib.setup.prepareVault({
        crypto: lib.crypto,
        accountId: accountId as AccountId,
        passphrase: value.value,
      });
      const held = new HeldSetup(prepared);
      if (gone.current || mine !== step.current || leaving()) {
        held.drop();
        return null;
      }
      // Watched by the locks from here, in the same turn as it was made.
      setupHeld.current = held;
      setSetupKeys(true);
      setState({
        kind: 'setupSave',
        asked: pickGroups(recoveryGroups(prepared.recoveryKey).length),
        busy: false,
        problem: null,
      });
      return null;
    } catch (error) {
      // The server's word that the session is over, as anywhere in the app.
      if (error instanceof ApiError && error.code === 'unauthenticated') {
        signedOutNow.current();
        return null;
      }
      return { tone: 'problem', text: vaultText(error) };
    }
  };

  /**
   * Setup's last step: the groups typed back, then the vault registered.
   * Once it is, the recovery key leaves the screen at once, the keys made
   * are zeroed but for a copy of the vault key, and that opens the vault as
   * an unlock does. Failing that, the ordinary unlock asks for the new
   * passphrase. Another vault registered meanwhile drops this one.
   */
  const saveSetup = async (typed: readonly string[]) => {
    if (state.kind !== 'setupSave' || state.busy) return;
    const { asked } = state;
    const held = setupHeld.current;
    const prepared = held?.prepared;
    if (!held || !prepared) return endSetup();
    if (!groupsTyped(recoveryGroups(prepared.recoveryKey), asked, typed))
      return setState({ ...state, problem: words.vaultSetup.groupsDiffer });
    const mine = ++step.current;
    setState({ kind: 'setupSave', asked, busy: true, problem: null });
    const lib = (library.current ??= await tools.library());
    if (gone.current || mine !== step.current) return;
    // Known to the locks while it is under way: one meanwhile drops the keys
    // at once, but looks again only once it has settled.
    const registration = registerPrepared(session, prepared, { send, library: lib });
    registering.current = registration;
    const registered = await registration.finally(() => {
      if (registering.current === registration) registering.current = null;
    });
    // A lock or sign-out meanwhile dropped the keys, and looks again itself.
    if (gone.current || mine !== step.current) return;
    if (registered.kind === 'signedOut') return signedOutNow.current();
    if (registered.kind === 'exists') {
      held.drop();
      setupHeld.current = null;
      setSetupKeys(false);
      return void start('setUpElsewhere');
    }
    if (registered.kind !== 'registered')
      return setState({
        kind: 'setupSave',
        asked,
        busy: false,
        problem:
          registered.kind === 'unreachable'
            ? filled(words.unlock.unreachable, { server: session.server })
            : vaultText(registered.error),
      });
    // Registered: the recovery key leaves the screen, and of the keys made
    // only a copy of the vault key stays, the panel's, which a lock or
    // leaving zeroes at once.
    const vaultKey = held.take();
    setupHeld.current = null;
    setState({ kind: 'checking' });
    if (!vaultKey) return endSetup();
    openingKey.current = vaultKey;
    let result: Awaited<ReturnType<typeof open>>;
    try {
      result = await open(
        session,
        { kind: 'vault-key', vaultKey },
        { send, library: lib, link: connection, ...keeping() },
      );
    } finally {
      vaultKey.fill(0);
      if (openingKey.current === vaultKey) openingKey.current = null;
    }
    if (gone.current || mine !== step.current) {
      if (result.ok) lock(result.unlocked, lib);
      return;
    }
    setSetupKeys(false);
    if (!result.ok) {
      if (result.problem === 'signedOut') return signedOutNow.current();
      return void start('setUp');
    }
    // Nothing is remembered behind the face or finger unasked: the switch
    // under the open vault keeps the key, as after any unlock. Pages makes
    // Personal, as for any account with no space (`personalFirst`).
    if (took(mine, result.unlocked, lib))
      setState({ kind: 'open', remembered: false, busy: false });
  };

  // Kept with the panel: Cancel waits for a new passphrase being sent.
  const recovering = useSending(recoveredPassphrase);
  // Setup's passphrase, made into a vault once at a time.
  const settingUp = useSending(setupChoose);
  // Kept with the panel too, past the settings' form (`VaultKeysTools.passphrase`).
  const changingPassphrase = useSending(settingsChange);
  // Counts the changes that landed or may have, so the settings load the apps signed in again.
  const [landed, setLanded] = useState(0);
  // What the form said is for the vault open as it was said: another drops it.
  const { reset: resetChangeSaid } = changingPassphrase;
  useEffect(() => {
    resetChangeSaid();
  }, [keysOpen, resetChangeSaid]);

  /**
   * Lock once nothing is left under way, by itself or by hand. The open
   * vault's changes are held, so nothing not yet sent goes, and the one in
   * flight is waited for, so its outcome stands and the locked screen says
   * it. Then `settle` saves an editor's text, or asks about it: if that
   * says no, the vault stays open, and the changes go on. A recent sign-in
   * still being asked for closes, answering no, only once the lock goes
   * ahead. True if it locked.
   */
  const lockWhenQuiet = useCallback(
    async (settle: (wanted: Wanted) => Promise<boolean>): Promise<boolean> => {
      const open = unlocked.current;
      const owner = changes.current;
      if (!open || !owner) return false;
      const held = owner.hold();
      // As it stood when the lock began, whatever is touched while it saves.
      const before = owner.unseen();
      // A write that an earlier try waited for, whose lock didn't happen, is still said.
      const outcome = (await held.settled) ?? owner.waited();
      // Locked meanwhile some other way, or gone: nothing more is this lock's,
      // the editors open by then among it (#1685).
      // A rotation that landed meanwhile opened its new vault under the same
      // changes: that one locks.
      const wanted = () => !gone.current && changes.current === owner;
      const go = await settle(wanted).catch(() => false);
      // Or one that ended before, which the person may not have seen (#1323).
      const came = outcome ?? owner.unseen() ?? before;
      if (!wanted()) {
        held.release();
        return unlocked.current === null;
      }
      if (!go) {
        held.release();
        return false;
      }
      const notice: Notice | undefined =
        came === 'changed' || came === 'changedForgot'
          ? 'lockedChanged'
          : came === 'unknown' || came === 'unknownForgot'
            ? 'lockedUnknown'
            : came === 'replaced'
              ? 'lockedReplaced'
              : came === 'replaceUnknown'
                ? 'lockedReplaceUnknown'
                : undefined;
      cantTell.current = notice === 'lockedUnknown';
      await lockNow(notice ? { notice } : {});
      return true;
    },
    [lockNow],
  );

  /**
   * Replace my keys: make a rotation for the open vault (#1265 part 2), as
   * the web's Choose step does. Nothing is sent: the person saves the new
   * recovery key first.
   */
  const prepareRotation: RotationTools['prepare'] = async ({ fields, keep, shown, password }) => {
    const open = unlocked.current;
    if (!open) return words.vaultKeys.locked;
    if (open.ctx.unconfirmed) return filled(words.vaultKeys.offline, { server: session.server });
    const sending = () => {
      const held = heldRotation.current;
      return held !== null && (held.running !== null || held.sent) && held.ended === null;
    };
    if (sending()) return words.replaceKeys.alreadySent;
    // Numbered first, so only the latest preparation is kept.
    const mine = ++preparing.current;
    try {
      const { lib, keys } = await keysLibrary();
      const value = await checked(fields);
      if ('problem' in value) return value.problem;
      // A new vault under the passphrase it has now would open to whoever knows it.
      const { wrapper } = await open.ctx.api.call(vaultRoutes.getVault);
      const reused = await lib.crypto
        .unlock({ wrapper, secret: { kind: 'passphrase', passphrase: value.value } })
        .then(
          (opened) => {
            zeroVault(opened);
            return true;
          },
          (error: unknown) => {
            // Only a passphrase that doesn't open it is new; any other failure stops here.
            if (error instanceof Error && 'code' in error && error.code === 'decrypt-failed')
              return false;
            throw error;
          },
        );
      if (reused) return words.replaceKeys.reused;
      if (unlocked.current !== open || mine !== preparing.current) return null;
      const prepared = await keys.prepareRotation(open.ctx, {
        vault: open.vault,
        crypto: lib.crypto,
        passphrase: value.value,
        keep: [...keep],
        shown: { live: [...shown.live], keepable: [...shown.keepable] },
      });
      // Locked meanwhile, or another preparation started since: this one
      // goes. Nor ever over a rotation being sent, or sent with no answer.
      if (unlocked.current !== open || mine !== preparing.current || sending()) {
        zeroVault(prepared.vault);
        return sending() ? words.replaceKeys.alreadySent : null;
      }
      if (heldRotation.current) zeroVault(heldRotation.current.prepared.vault);
      heldRotation.current = new HeldRotation(prepared, password);
      return null;
    } catch (error) {
      if (error instanceof ApiError && error.code === 'stale-head')
        return words.replaceKeys.listChanged;
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'malformed' &&
        error.message.includes('agent')
      )
        return words.replaceKeys.agentRevoked;
      return vaultText(error);
    }
  };

  /**
   * Send the rotation held, through the open vault's key changes: a lock
   * or Sign out waits for it, and nothing goes once one began. Once it
   * landed, the phone keeps the new keys as its own and opens the new vault;
   * failing that, it locks, as the old keys open nothing the server takes.
   */
  /**
   * The whole of a send: its tries, and a recent sign-in between them, so
   * the screen opened again meanwhile follows it to its end.
   */
  const rotationRun = useRef<Promise<RotationOutcome> | null>(null);
  const sendHeldRotation = (held: HeldRotation<PreparedRotation>): Promise<RotationOutcome> => {
    if (rotationRun.current) return rotationRun.current;
    const run = sendHeldRotationOnce(held).finally(() => {
      if (rotationRun.current === run) rotationRun.current = null;
    });
    rotationRun.current = run;
    return run;
  };
  const sendHeldRotationOnce = async (
    held: HeldRotation<PreparedRotation>,
  ): Promise<RotationOutcome> => {
    const open = unlocked.current;
    const owner = changes.current;
    if (!open || !owner) return { kind: 'dropped', why: 'locked' };
    // Only the rotation whose recovery key the screen shows: a newer one
    // made since has another key.
    if (heldRotation.current !== held) return { kind: 'dropped', why: 'stale' };
    if (held.running) return held.running;
    const { lib, keys } = await keysLibrary();
    const { prepared } = held;
    const notSent = (error: unknown) => error instanceof LockedMeanwhile;
    /**
     * One try, through the open vault's key changes. A recent sign-in the
     * server asks for ends the try (`again`, `reauth`): it is asked for
     * outside the changes, so a lock meanwhile goes ahead and closes it.
     */
    const attempt = async (): Promise<RotationOutcome> => {
      // Set inside the send, which a closure can't narrow.
      const result: { outcome: RotationOutcome | null } = { outcome: null };
      try {
        await owner.send(async (writing): Promise<KeyOutcome> => {
          const outcome = await held.send({
            statementHash: keys.rotationHash(prepared.request.rotation),
            keepSent: (hash) =>
              keepSentRotation(
                { library: lib, ...(keptNow.current && { kept: keptNow.current() }) },
                hash,
              ),
            send: () => {
              // Locked, signed out of, or another vault open since: nothing goes.
              if (gone.current || leaving() || unlocked.current !== open)
                throw new LockedMeanwhile();
              writing();
              return keys.sendRotation(open.ctx.api, prepared);
            },
            // Refused before it went because the vault locked: nothing was stored.
            isLocked: (error) => notSent(error) && unlocked.current !== open,
            landed: () => keys.rotationLanded(open.ctx.api, prepared),
            // Landed: the old vault opens nothing the server takes now. It
            // closes to everything but the lock at once, locks once what an
            // editor holds is saved, and only then does the phone take the
            // new keys as its own, from their public half, as the web does
            // after it lands. The new passphrase then opens the new vault.
            finish: () => {
              const identity = prepared.vault.identity.public;
              const sentWrapper = prepared.request.wrapper;
              const kept = keptNow.current?.();
              return finishLanded({
                closeOld: async () => {
                  // Nothing remembers the old vault key from here, and one
                  // remembered, or being remembered, is forgotten.
                  landedOn.current = open;
                  setState((now) => (now.kind === 'open' ? { ...now, busy: true } : now));
                  await forgetRemembered();
                },
                keepEdits: () =>
                  keepEditsBeforeLock(() => !gone.current && unlocked.current === open),
                lock: async (after) => {
                  // Left meanwhile, which locked it: another session may be open.
                  if (gone.current) return;
                  await lockNow({
                    notice: held.password ? 'replacedPassword' : 'lockedReplaced',
                    first: () => after().then(() => null),
                  });
                },
                keepRotated: async () => {
                  // Signed out meanwhile: what's kept is no longer this session's.
                  if (gone.current || leaving()) return;
                  await keepRotated(session, identity, {
                    send,
                    library: lib,
                    ...(kept && { kept }),
                    mine: (wrapper) => sameKeyring(wrapper, sentWrapper),
                  });
                },
              });
            },
            drop: () => {
              zeroVault(prepared.vault);
              if (heldRotation.current === held) heldRotation.current = null;
            },
          });
          result.outcome = outcome;
          const came =
            outcome.kind === 'done'
              ? 'replaced'
              : outcome.kind === 'again' && held.sent
                ? 'replaceUnknown'
                : 'nothing';
          if (came !== 'nothing') {
            owner.forget();
            cantTell.current = false;
          }
          return came;
        });
      } catch (error) {
        // Refused before it began, as while a lock or Sign out holds the changes.
        if (!notSent(error)) throw error;
        return unlocked.current === open
          ? { kind: 'again', why: 'notSent' }
          : { kind: 'dropped', why: 'locked' };
      }
      return result.outcome ?? { kind: 'dropped', why: 'locked' };
    };
    // The recent sign-in, between tries, outside the changes.
    const askAgain = new ApiError(403, 'reauth-required', 'A recent sign-in is needed');
    let outcome: RotationOutcome;
    try {
      outcome = await withReauth(async () => {
        const tried = await attempt();
        if (tried.kind === 'again' && tried.why === 'reauth') throw askAgain;
        return tried;
      });
    } catch (error) {
      if (error !== askAgain) throw error;
      outcome = { kind: 'again', why: 'reauth' };
    }
    // The other devices were signed out: the apps signed in load again.
    if (outcome.kind === 'done') setLanded((count) => count + 1);
    return outcome;
  };

  /** Choose how the vault locks by itself; kept on the phone. */
  const chooseLock = useCallback(
    async (choice: AutoLockChoice): Promise<boolean> => {
      const before = lockChoiceNow.current;
      setLockChoice(choice);
      try {
        await writeAutoLock(tools.autoLock, choice);
        return true;
      } catch {
        // Not kept, it wouldn't hold after a restart: the choice before stays.
        setLockChoice(before);
        return false;
      }
    },
    [tools.autoLock],
  );

  // Keys held, open or setup's: one stretch for the locks, across the handoff.
  const keysHeld = keysOpen !== null || setupKeys;
  // Locks the open vault by itself, as chosen (`AutoLock`): after the
  // delay with nobody using the app, and on leaving it. What an editor holds
  // is saved first; if it can't be, the vault stays open, as on the web.
  // From the moment keys are open: the open app's, and recovery's before
  // its new passphrase. Setup's keys too (#1299), from the moment they are
  // made until the vault they registered opens: a lock then drops them.
  useEffect(() => {
    if (!keysHeld) return;
    const auto = new AutoLock({
      now: () => Date.now(),
      setTimer: (run, ms) => setTimeout(run, ms),
      clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
      // Only the keys held as it fires: the open vault's, or setup's, which
      // hands them to the open vault under the same timer. With none held,
      // as while Lock already took them, it does nothing and starts nothing.
      // With nobody there to answer, an editor's text that can't be saved
      // keeps the vault open.
      lock: async () => {
        if (unlocked.current) {
          // A pick that lands meanwhile waits to see whether it locks (#1378).
          const end = picks.locking();
          try {
            return await lockWhenQuiet((wanted) => settleEdits(wanted, async () => false));
          } finally {
            end();
          }
        }
        if (setupHeld.current || openingKey.current) endSetup();
        return true;
      },
      away: awayTimer
        ? {
            timer: awayTimer,
            giveUp: () => {
              // Replaced keys sent keep their whole deadline: landed with no
              // answer, and online for a moment since, the phone opens offline
              // with neither passphrase until an unlock online (#1924). A new
              // passphrase is given up with the rest (#1911): it may have
              // landed, which the lock says, and it or the one before opens
              // the vault either way.
              const replacing = !!heldRotation.current?.running;
              connection.giveUp({
                overdue: replacing && (changes.current?.writing() ?? false),
              });
            },
          }
        : undefined,
    });
    auto.choose(lockChoice);
    autoLock.current = auto;
    const listening = AppState.addEventListener('change', (now) => auto.appState(now));
    // Opened while the app went to the background, as an unlock that ended there.
    if (AppState.currentState !== 'active') auto.appState('background');
    // The open app's touches, and what is typed, which makes none (`noteActivity`).
    const typing = onActivity(() => auto.active());
    return () => {
      typing();
      auto.stop();
      listening.remove();
      if (autoLock.current === auto) autoLock.current = null;
    };
  }, [keysHeld, lockChoice, lockWhenQuiet, endSetup, connection]);

  const checkName = check ? words.biometrics[check] : '';
  const noticeText = (notice: Notice, keptAt?: string): string => {
    if (notice === 'unreachable' || notice === 'otherInstallation')
      return filled(words.unlock[notice], { server: session.server });
    if (notice === 'notKept' || notice === 'notForgotten')
      return filled(words.unlock[notice], { check: checkName });
    if (notice === 'didIt') return words.unlock.didItNote;
    if (notice === 'lockedChanged' || notice === 'lockedUnknown') return words.vaultKeys[notice];
    if (
      notice === 'lockedReplaced' ||
      notice === 'replacedPassword' ||
      notice === 'lockedReplaceUnknown'
    )
      return words.replaceKeys[notice];
    if (notice === 'keptRefused')
      return filled(words.unlock.keptRefused, { day: keptAt ? dayOf(keptAt) : '' });
    if (notice === 'setUp' || notice === 'setUpElsewhere') return words.vaultSetup[notice];
    return words.unlock[notice];
  };
  /** Lock by hand, saying the same whether **Lock vault** or another account asked for it. False if the person stays. */
  const lockAsked = () =>
    lockUnlessStayed(
      (ask) => lockWhenQuiet((wanted) => settleEdits(wanted, ask)),
      () => askToDrop(words, words.edit.lockUnsaved),
    );
  useImperativeHandle(locks, () => ({
    open: () => unlocked.current !== null,
    now: async () => {
      const open = unlocked.current;
      const wanted = () => !gone.current && open !== null && unlocked.current === open;
      await keepEditsBeforeLock(wanted);
      if (wanted()) await lockNow();
    },
    lock: async (covered) => {
      const wasOpen = unlocked.current !== null;
      if (wasOpen && !(await lockAsked())) return null;
      const notice = wasOpen || covered ? lockedWith.current : null;
      lockedWith.current = null;
      return { said: notice && noticeText(notice) };
    },
  }));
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

  // Keys held here are in use while someone touches the screen (`AutoLock`).
  const touched = () => {
    autoLock.current?.active();
    return false;
  };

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

  if (state.kind === 'recovering') {
    return frame.locked(
      <View style={styles.card} testID="vault-recover">
        <RecoveryKeyForm
          words={words}
          busy={state.busy}
          problem={state.problem}
          onOpen={(key) => void recover(key)}
          onBack={() => void start()}
        />
      </View>,
    );
  }

  if (state.kind === 'newPassphrase') {
    return frame.locked(
      <View
        style={styles.card}
        testID="vault-new-passphrase"
        // The keys are open here too: a touch is someone using the app (`AutoLock`).
        onStartShouldSetResponderCapture={touched}
      >
        <Text style={formStyles.title} accessibilityRole="header">
          {words.vaultKeys.newTitle}
        </Text>
        <Hint>{words.vaultKeys.newDescription}</Hint>
        <PassphraseForm
          words={words}
          testID="recovered"
          submitLabel={words.vaultKeys.save}
          busyLabel={words.vaultKeys.saving}
          sending={recovering}
        />
        {/* Leaving before a new passphrase is saved drops the keys the recovery
            key opened; not while one is being sent, whose outcome it would lose. */}
        {!recovering.busy && (
          <Button
            testID="recovered-cancel"
            quiet
            label={words.vaultKeys.cancel}
            onPress={() => void lockWhenQuiet(async () => true)}
          />
        )}
        {prompt}
      </View>,
    );
  }

  if (state.kind === 'setup') {
    return frame.locked(
      <View style={styles.card} testID="vault-setup">
        <Text style={formStyles.title} accessibilityRole="header">
          {words.vaultSetup.title}
        </Text>
        <Hint>{words.vaultSetup.description}</Hint>
        <PassphraseForm
          words={words}
          testID="setup"
          submitLabel={words.vaultSetup.create}
          busyLabel={words.vaultSetup.creating}
          sending={settingUp}
        />
      </View>,
    );
  }

  if (state.kind === 'setupSave') {
    const recoveryKey = setupHeld.current?.recoveryKey;
    // Taken or dropped: never shown again.
    if (!recoveryKey) return checking();
    return frame.locked(
      <View
        style={styles.card}
        testID="vault-setup-save"
        onStartShouldSetResponderCapture={touched}
      >
        <SaveRecoveryKeyForm
          words={words}
          groups={recoveryGroups(recoveryKey)}
          asked={state.asked}
          busy={state.busy}
          problem={state.problem}
          onSave={(typed) => void saveSetup(typed)}
        />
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
    const said = state.said && outcomeText(state.said);
    const declined = {
      owed: tools.declined,
      account: { server: session.server, accountId },
    };
    const opened = frame.open(
      {
        ctx: open.ctx,
        fetch: open.fetch,
        confirmed: !open.ctx.unconfirmed,
        keys: {
          lockChoice,
          chooseLock,
          passphrase: changingPassphrase,
          landed,
          rotation: library.current?.keys && {
            ctx: open.ctx,
            vault: open.vault,
            client: library.current.keys,
            prepare: prepareRotation,
            held: () => heldRotation.current,
            running: () => rotationRun.current,
            send: sendHeldRotation,
            cancelPreparing,
            prompt,
            screenShown: setRotationScreen,
            restart: () => {
              const held = heldRotation.current;
              if (!held || held.sent || held.running) return;
              zeroVault(held.prepared.vault);
              heldRotation.current = null;
            },
            declined,
          },
        },
      },
      {
        notices:
          state.notice || said ? (
            <>
              {state.notice && <Problem>{noticeText(state.notice)}</Problem>}
              {said && (
                <SeenOnceUsed
                  // Not by the touch that locks an app left past the delay: they were away.
                  seen={() => autoLock.current?.overdue() || changes.current?.seen()}
                >
                  {said.tone === 'problem' ? (
                    <Problem>{said.text}</Problem>
                  ) : (
                    <NoticeLine testID="vault-change-outcome">{said.text}</NoticeLine>
                  )}
                </SeenOnceUsed>
              )}
            </>
          ) : null,
        remember: check && (
          <SwitchRow
            testID="remember-open"
            name={filled(words.unlock.remember, { check: checkName })}
            value={state.remembered}
            disabled={state.busy || landedOn.current === open}
            onChange={(on) => void setRemembered(on)}
          />
        ),
        lock: {
          // Waits for a key change in flight, as a lock by itself does.
          busy: lockingByHand,
          run: () => {
            if (lockingByHand) return;
            setLockingByHand(true);
            void lockAsked().finally(() => setLockingByHand(false));
          },
        },
        prompt: rotationScreen ? null : prompt,
      },
    );
    return (
      // Every touch in the open app counts as someone using it (`AutoLock`):
      // seen on its way down, never taken from what it lands on.
      <View
        style={styles.fill}
        onStartShouldSetResponderCapture={() => {
          noteActivity();
          return false;
        }}
      >
        {opened}
      </View>
    );
  }

  return frame.locked(
    <View style={styles.card}>
      <Text style={styles.title} accessibilityRole="header">
        {words.unlock.title}
      </Text>
      <Text style={styles.hint}>{words.unlock.hint}</Text>
      {pickKept && (
        <Text testID="pick-kept" style={styles.hint}>
          {words.picks.kept}
        </Text>
      )}
      {cantTell.current && state.notice !== 'lockedUnknown' && (
        <Problem>{words.vaultKeys.lockedUnknown}</Problem>
      )}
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
      {library.current?.keys ? (
        !state.busy && (
          <Button
            testID="use-recovery-key"
            quiet
            label={words.vaultKeys.useRecoveryKey}
            onPress={() => {
              recovering.reset();
              setState({ kind: 'recovering', busy: false, problem: null });
            }}
          />
        )
      ) : (
        <>
          <Text style={styles.hint}>{words.unlock.recover}</Text>
          <Button
            testID="recover-in-browser"
            quiet
            label={words.unlock.openBrowser}
            onPress={() => inBrowser('/vault/recover')}
          />
        </>
      )}
    </View>,
  );
}

/** What `children` says is seen (`seen`) once someone uses the app with it on the screen in front. */
function SeenOnceUsed({ seen, children }: { seen: () => unknown; children: ReactNode }) {
  const focused = useIsFocused();
  const latest = useRef(seen);
  latest.current = seen;
  useEffect(() => (focused ? onActivity(() => latest.current()) : undefined), [focused]);
  return children;
}

/** A change's outcome once the key is remembered again: nothing forgotten to say. */
const withoutForgotten = (outcome: ChangeOutcome): ChangeOutcome =>
  outcome === 'changedForgot' ? 'changed' : outcome === 'unknownForgot' ? 'unknown' : outcome;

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
  const colors = useColors();
  const styles = useStyles();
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

const useStyles = themed((colors) => ({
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
  fill: { flex: 1 },
  rememberLabel: { flex: 1, fontSize: 15, color: colors.foreground },
}));
