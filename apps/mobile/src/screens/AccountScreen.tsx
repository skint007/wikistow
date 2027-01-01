import { signOutSession } from '@wikistow/client/app-sign-in';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type Ref,
} from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Text, View } from 'react-native';
import { OneAtATime, securityTurns, swapsOf } from '../account-security';
import { avatarAddress, lookSaver } from '../account-settings';
import { aboutOf, type AccountStores } from '../accounts';
import { Connection } from '../connection';
import type { PagesLibrary } from '../pages';
import { type Account, SERVER_WAIT_MS, type Session, whoAmI, type WhoAmI } from '../session';
import { space, themed, useColors } from '../theme';
import { filled, type Words } from '../words';
import { AccountsCard } from './accounts-here';
import { useAskToDrop } from './ask-to-drop';
import type { Say } from './Said';
import { rescueEdits, settleEdits } from '../unsaved';
import { Button, Centered, Problem, Wordmark } from './parts';
import { SignedInTabs } from './SignedInTabs';
import { KeyNotices } from './FollowNotice';
import { AccountSettings, Avatar } from './AccountSettings';
import { AccountStoresProvider } from './account-stores';
import { AppearanceSettings } from './AppearanceSettings';
import { SignInSettings, type SecurityTools } from './SignInSettings';
import { VaultSettings } from './VaultSettings';
import { VaultPanel, type PhoneTools, type VaultLock, type VaultTools } from './VaultPanel';
import { OpenKeyChanges } from '../vault-keys';

/**
 * Who the session is: the server's answer, or with none, the account the
 * phone kept it for (`offline`), whose vault then opens from what it kept.
 * `notReady` is signed in with what's kept not yet made this account's.
 */
type Who =
  | Extract<WhoAmI, { state: 'signed-in' }>
  /**
   * Signed in, but the phone couldn't make what it keeps this account's:
   * nobody can say whose keys it last unlocked with, so the vault waits.
   */
  | { state: 'notReady'; account: Account }
  | { state: 'offline'; account: Account }
  | Exclude<WhoAmI, { state: 'signed-in' }>;

/**
 * What came of leaving an account for another: locked, and `left`; the person
 * `stayed`; or its session is `over`, and its sign-out decides what shows.
 */
export type Left = 'left' | 'stayed' | 'over';

/** The open account, as the app's root leaves it for another (#1866). */
export interface AccountHandle {
  /**
   * Lock it as **Lock vault** does, before another opens. `covered`: its screen was hidden, so what a lock said on it is said now.
   */
  leave: (covered: boolean) => Promise<Left>;
}

/**
 * Signed in: whose account this is, on which server, its vault, and a way
 * out; once the vault is open, the tabs, with all of that under You.
 */
export function AccountScreen({
  words,
  session,
  stores,
  send,
  signedOut,
  noteSignedOut,
  onReturn,
  phone,
  pagesLibrary,
  phoneLanguage,
  say,
  handle,
}: {
  words: Words;
  session: Session;
  /** Everything this account keeps on the phone: nothing of another's is reached from here. */
  stores: AccountStores;
  /** `fetch` with none of the phone's cookies. */
  send: typeof fetch;
  /** Forgets this session. `byServer` when it was the server that ended it. */
  signedOut: (byServer: boolean) => void;
  /**
   * Notes at once that the server ended this session, before anything
   * waits, so a sign-out cut short is finished at the next start.
   */
  noteSignedOut: () => void;
  /** Calls its listener each time the person comes back to the app. Answers how to stop. */
  onReturn: (listener: () => void) => () => void;
  /** What the vault needs of the phone, whichever account is open. */
  phone: PhoneTools;
  /** The client library's calls the Pages tab makes. */
  pagesLibrary: () => Promise<PagesLibrary>;
  /** The phone's own language, which System shows. */
  phoneLanguage: string;
  /** Says something over every screen, and goes on once it is read. */
  say: Say;
  handle: Ref<AccountHandle>;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { kept, look, about } = stores;
  const vault = useMemo<VaultTools>(
    () => ({
      ...phone,
      stores: stores.keys,
      autoLock: stores.text.autoLock,
      declined: stores.declined,
    }),
    [phone, stores],
  );
  const [who, setWho] = useState<Who | null>(null);
  // Whether the server answers, for this session: told by every request.
  const connection = useMemo(() => new Connection(), []);
  useEffect(() => () => connection.stop(), [connection]);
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
  const askToDrop = useAskToDrop();
  useEffect(
    () => () => {
      over.current = true;
    },
    [],
  );

  // A password change, or two-factor turned on or off, gives this phone a
  // new session in place of the old, which every request then sends. The
  // account check runs again once it is kept, so what opens offline is
  // kept for the new one (`keepMe`).
  const askAgain = useRef(() => {});
  const swaps = useMemo(() => swapsOf(session, stores.turns.keep), [session, stores]);
  useEffect(() => swaps.subscribe(() => askAgain.current()), [swaps]);
  const online = useSyncExternalStore(connection.subscribe, () => connection.get().online);
  // The open vault's key changes: Sign out never cuts one short (`OpenKeyChanges`).
  const [openChanges] = useState(() => new OpenKeyChanges());
  const keyChanging = useSyncExternalStore(openChanges.subscribe, openChanges.busy);
  // The sign-in settings' changes, one at a time, for as long as this screen is.
  const turns = useMemo(() => securityTurns(), []);
  // Administration's requests, one at a time, for as long as this screen is (#1267).
  const adminTurns = useMemo(() => new OneAtATime(), []);

  const leave = useCallback(
    (byServer: boolean) => {
      if (over.current) return;
      over.current = true;
      setLeaving(true);
      signedOut(byServer);
    },
    [signedOut],
  );
  // The server ended the session: an open editor's text that can't be
  // saved now is read and kept first (`rescueEdits`, at most the editor's
  // short read), then the phone signs out at once; the text is offered to
  // copy over whatever shows next (`RecoveryScreen`).
  const rescuing = useRef(false);
  const locks = useRef<VaultLock>(null);
  const leaveForGood = useCallback(() => {
    if (over.current || rescuing.current) return;
    rescuing.current = true;
    const ended = session.cookie;
    // Noted first: the editor's read can wait, as for timers paused in the background.
    noteSignedOut();
    void rescueEdits().finally(() => {
      if (session.cookie === ended) return leave(true);
      // Signed in to again meanwhile (#1866): it was the session before that
      // ended. The vault locks, as what it keeps offline was cut off with it.
      rescuing.current = false;
      void locks.current?.now();
      askAgain.current();
    });
  }, [session, leave, noteSignedOut]);
  // A refusal heard while the session may have been replaced under the
  // request (`swaps.unsure`) may be the old cookie's: the server is asked
  // again, with the cookie as it is now, once no change is under way.
  const serverLeave = useCallback(() => {
    if (over.current || rescuing.current) return;
    if (swaps.unsure()) void swaps.settled().then(() => askAgain.current());
    else leaveForGood();
  }, [swaps, leaveForGood]);

  // Asks again after a language or palette save, so the answer the phone
  // keeps for opening offline holds it, as the web reads its account again.
  const recheckNow = useCallback(() => askAgain.current(), []);
  // Whether the account's language and palette were heard yet, from the
  // server or from what the phone kept for opening offline.
  const lookHeard = useRef(false);

  // Counts the questions put to the server, so that only the newest one's
  // answer is shown: an older one can come in later, as when it timed out.
  const asked = useRef(0);

  /**
   * Asks the server who this is. `quietly` keeps what is shown until it
   * answers. Signed in, what the phone keeps becomes this account's, and
   * the answer is kept for opening offline; with no answer, the account
   * kept is shown, if the phone kept one for this server. True if the
   * server answered.
   */
  const ask = useCallback(
    async (quietly: boolean): Promise<boolean> => {
      asked.current += 1;
      const mine = asked.current;
      if (!quietly) setWho(null);
      // Counted before asking: an answer from before a sign-out keeps nothing.
      const since = kept.signOuts();
      // And the connection's period: a check from before the app came back
      // online by another request says nothing of the server now.
      const period = connection.now();
      // The cookie asked with: one replaced meanwhile says nothing of the new.
      const asking = session.cookie;
      // And the palette saves answered: one answered meanwhile may be newer than this.
      const lookMark = look.mark();
      const found = await whoAmI(session, send);
      // The server's word that the session ended stands, whatever newer
      // check is still waiting for its answer.
      if (found.state === 'signed-out') {
        if (over.current) return true;
        if (swaps.busy() || session.cookie !== asking)
          void swaps.settled().then(() => askAgain.current());
        else leaveForGood();
        return true;
      }
      if (over.current || mine !== asked.current) return found.state !== 'unreachable';
      if (found.state === 'signed-in') {
        connection.heard();
        // What's kept here is made sure to be this account's (ADR 0009, decision 10).
        const keeps = await kept.keptFor(found.account, session, since);
        if (keeps === 'kept') {
          await kept.keepMe(found.me, session, since);
          await about.write(aboutOf(session.server, found.account));
        } else if (keeps === 'other') {
          // Another account's pages, from before the app kept several, or
          // nobody can say whose: they stay, and this session ends, for its
          // account to sign in to stores of its own.
          // Not one its own account has signed in to these stores since it was asked.
          if (over.current || mine !== asked.current || session.cookie !== asking) return true;
          void signOutSession(
            session.server,
            session.cookie,
            AbortSignal.timeout(SERVER_WAIT_MS),
            send,
          );
          leaveForGood();
          return true;
        }
        if (over.current || mine !== asked.current || keeps === 'signedOut') return true;
        setWho(keeps === 'kept' ? found : { state: 'notReady', account: found.account });
        // The account's language and palette show, and choices made here are saved to it.
        lookHeard.current = true;
        look.connect(lookSaver(session, send, found.account.id, recheckNow));
        look.heard(found.me.account, lookMark);
        return true;
      }
      // WikiStow refused, with an error of its own: it is there, and the
      // account kept is for no answer at all, as on the web.
      if (found.answered) {
        connection.heard();
        setWho((shown) => (quietly && shown ? shown : found));
        return true;
      }
      connection.lost(period);
      const me = await kept.keptMe(session);
      if (over.current || mine !== asked.current) return false;
      // The account's language and palette as the phone kept them, as the
      // web shows the answer it kept: a choice made offline is this
      // account's, sent once the server answers. Only to start a session
      // opened offline: once an answer was heard, a later check that didn't
      // get through leaves the choices as they are, as it leaves the screen.
      if (me && !lookHeard.current) {
        lookHeard.current = true;
        look.connect(lookSaver(session, send, me.account.id, recheckNow));
        look.heard(me.account, look.mark());
      }
      const offline: Who | null = me && {
        state: 'offline',
        account: {
          id: me.account.id,
          name: me.account.name,
          email: me.account.email,
          avatar: me.account.avatar,
          listed: me.account.listed,
        },
      };
      // A check made on coming back that didn't get through leaves what is
      // shown, if anything is: with nothing shown yet, it is the answer.
      setWho((shown) => (quietly && shown ? shown : (offline ?? found)));
      return false;
    },
    [session, send, kept, about, connection, swaps, leaveForGood, look, recheckNow],
  );
  askAgain.current = () => void ask(true);
  // Once this screen goes, nothing saves the choices to its account.
  useEffect(() => () => look.connect(null), [look]);

  const recheck = useCallback(() => void ask(true), [ask]);
  // What the settings under You ask the server with, once the vault is open.
  // A session opened offline sends nothing until it is confirmed, as the
  // other tabs wait for both.
  const openTools = (confirmed: boolean): SecurityTools => ({
    words,
    session,
    send,
    swaps,
    turns,
    openInBrowser: vault.openInBrowser,
    online: online && confirmed,
    recheck,
  });
  // What the sign-in and vault settings ask the server with.
  const security = useMemo<SecurityTools>(
    () => ({
      words,
      session,
      send,
      swaps,
      turns,
      openInBrowser: vault.openInBrowser,
      online,
      recheck,
    }),
    [words, session, send, swaps, turns, vault.openInBrowser, online, recheck],
  );

  useEffect(() => {
    void ask(false);
    // Offline, the server is asked again every 30 seconds.
    connection.setProbe(
      () => ask(true),
      // Of the server alone: nothing shown changes by it (#1688).
      async () => {
        const found = await whoAmI(session, send);
        return found.state !== 'unreachable' || found.answered === true;
      },
    );
    // The session may have been ended from another device since the app was
    // last looked at, or the server be back.
    return onReturn(() => void ask(true));
  }, [ask, onReturn, connection, session, send]);

  useImperativeHandle(handle, () => ({
    leave: async (covered) => {
      // Not once the session is over, or its text is being kept to copy: that goes on.
      const stands = () => !over.current && !rescuing.current;
      for (;;) {
        // A session being replaced lands first: opened again, the account reads the one kept.
        await swaps.settled();
        if (!stands()) return 'over';
        const locked = locks.current ? await locks.current.lock(covered) : { said: null };
        if (!stands()) return 'over';
        if (!locked) return 'stayed';
        if (locked.said) await say(locked.said);
        if (!swaps.busy() && !locks.current?.open()) return stands() ? 'left' : 'over';
      }
    },
  }));

  const signOut = () => {
    setLeaving(true);
    over.current = true;
    // The server is told, and given a while to hear it, but nothing waits
    // for its answer: the person asked to be signed out of this phone, and
    // closing the app meanwhile must not leave them signed in.
    void signOutSession(session.server, session.cookie, AbortSignal.timeout(SERVER_WAIT_MS), send);
    signedOut(false);
  };

  const account =
    who?.state === 'signed-in' || who?.state === 'offline' || who?.state === 'notReady'
      ? who.account
      : null;
  // As the server last said: Administration needs it to answer, so it shows only then (#1267).
  const admin = who?.state === 'signed-in' && who.me.account.role === 'admin';
  const accountCard = account && (
    <View style={[styles.card, styles.accountCard]}>
      <Avatar
        name={account.name}
        source={account.avatar === null ? null : avatarAddress(session.server, account.avatar)}
        size={48}
      />
      <View style={styles.accountText}>
        <Text testID="account-name" style={styles.name}>
          {account.name}
        </Text>
        <Text testID="account-email" style={styles.detail}>
          {account.email}
        </Text>
      </View>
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
  const signOutRow = {
    // A passphrase being changed goes first, and says what came of it.
    busy: leaving || keyChanging,
    label: leaving ? words.account.signingOut : words.account.signOut,
    run: () => {
      // Held from the press, so no change starts while the person is asked.
      const release = openChanges.holdForLeaving();
      if (!release) return;
      // The server may end the session meanwhile, whose sign-out keeps what
      // this one deletes, and another be signed in to (#1685).
      const wanted = () => !over.current && !rescuing.current;
      void settleEdits(
        wanted,
        () => askToDrop(words, words.edit.leaveUnsaved),
        // Changes waiting on this phone go with what's kept: asked first,
        // as the web asks, and before the editor lets go of its text. So is a
        // passphrase change whose outcome the person may not know (#1323).
        async () => {
          const waiting = await kept.changesNotSent();
          if (!wanted()) return false;
          const changed = openChanges.unseen();
          const said = [
            ...(waiting === 0 ? [] : [words.account.notSentWarning]),
            ...(changed === 'changed' || changed === 'changedForgot'
              ? [words.account.signOutPassphraseChanged]
              : changed === 'unknown' || changed === 'unknownForgot'
                ? [words.account.signOutPassphraseUnknown]
                : []),
          ];
          return (
            said.length === 0 ||
            askToDrop(
              words,
              said.join('\n\n'),
              words.account.signOut,
              waiting === 0 ? words.account.signOut : undefined,
            )
          );
        },
      ).then(
        (go) => (go && wanted() ? signOut() : release()),
        () => release(),
      );
    },
  };
  const signOutButton = (
    <Button
      testID="sign-out"
      quiet
      busy={signOutRow.busy}
      label={signOutRow.label}
      onPress={signOutRow.run}
    />
  );
  /** The screen before the vault is open, with `vaultCard` in it once there is an account. */
  const lockedScreen = (vaultCard: ReactNode) => (
    <KeyboardAvoidingView
      style={styles.screen}
      // Android 15 draws edge to edge, and the window no longer shrinks for
      // the keyboard: without its height here, the recovery forms' buttons
      // sit under it, out of reach of the scroll.
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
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
        {who?.state === 'offline' && (
          <Problem>{filled(words.account.offlineKept, { server: session.server })}</Problem>
        )}
        {who?.state === 'notReady' && (
          <>
            <Problem>{words.account.notReady}</Problem>
            <Button
              testID="retry"
              quiet
              label={words.account.retry}
              onPress={() => void ask(false)}
            />
          </>
        )}
        {who?.state === 'unreachable' && (
          <>
            <Problem>
              {filled(who.answered ? words.account.refused : words.account.offline, {
                server: session.server,
              })}
            </Problem>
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
        {!leaving && <AccountsCard words={words} />}
      </Centered>
    </KeyboardAvoidingView>
  );

  // Leaving, the vault goes at once, locked with the tabs and all they
  // loaded, while the phone forgets the session.
  if (leaving || !account || who?.state === 'notReady') return lockedScreen(null);
  return (
    <AccountStoresProvider value={stores}>
      <VaultPanel
        // Another account is another vault: nothing of this one's carries over.
        key={account.id}
        words={words}
        session={session}
        accountId={account.id}
        tools={vault}
        signedOut={serverLeave}
        leaving={() => over.current}
        connection={connection}
        // What's kept is this account's: `keptFor` made it so, or `keptMe` read it as theirs.
        kept={kept.forSession}
        security={security}
        openChanges={openChanges}
        locks={locks}
        frame={{
          locked: lockedScreen,
          open: (open, parts) => {
            // What the settings under You, and the You tab's own screens, ask the server with.
            const openSecurity = openTools(open.confirmed);
            return library ? (
              <SignedInTabs
                pages={{
                  ctx: open.ctx,
                  library,
                  words,
                  server: session.server,
                  accountName: account.name,
                  openInBrowser: vault.openInBrowser,
                  signedOut: serverLeave,
                  connection,
                  confirmed: open.confirmed,
                  fetch: open.fetch,
                }}
                following={{ fetch: open.fetch, confirmed: open.confirmed, recheck }}
                // A decline's warnings that a lock dropped, shown again inside
                // the tabs, which refresh access as they are found; then the
                // notices of keys replaced (#1262).
                notice={
                  open.keys.rotation && (
                    <KeyNotices
                      words={words}
                      rotation={open.keys.rotation}
                      confirmed={open.confirmed}
                    />
                  )
                }
                you={{
                  account: {
                    name: account.name,
                    email: account.email,
                    avatar:
                      account.avatar === null
                        ? null
                        : avatarAddress(session.server, account.avatar),
                  },
                  server: session.server,
                  landed: open.keys.landed,
                  notices: parts.notices,
                  prompt: parts.prompt,
                  lock: parts.lock,
                  signOut: signOutRow,
                  sections: {
                    account: <AccountSettings tools={openSecurity} account={account} />,
                    vault: (
                      <VaultSettings
                        words={words}
                        keys={open.keys}
                        online={online}
                        server={session.server}
                        remember={parts.remember}
                        notices={parts.notices}
                      />
                    ),
                    signIn: <SignInSettings tools={openSecurity} />,
                    appearance: (
                      <AppearanceSettings
                        words={words}
                        look={look}
                        phoneLanguage={phoneLanguage}
                        openInBrowser={vault.openInBrowser}
                      />
                    ),
                  },
                }}
                youTools={{
                  words,
                  security: openSecurity,
                  accountId: account.id,
                  // Its reads go as a screen opens, so not before a session opened offline is confirmed.
                  admin: admin && open.confirmed,
                  adminTurns,
                }}
              />
            ) : (
              lockedScreen(null)
            );
          },
        }}
      />
    </AccountStoresProvider>
  );
}

const useStyles = themed((colors) => ({
  screen: { flex: 1, backgroundColor: colors.background },
  card: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.medium,
    gap: 2,
  },
  accountCard: { flexDirection: 'row', alignItems: 'center', gap: space.medium },
  accountText: { flex: 1, gap: 2 },
  name: { fontSize: 18, fontWeight: '700', color: colors.foreground },
  label: { fontSize: 13, fontWeight: '600', color: colors.muted },
  detail: { fontSize: 15, color: colors.foreground },
}));
