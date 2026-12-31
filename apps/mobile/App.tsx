import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator,
  Alert,
  Appearance,
  Keyboard,
  Platform,
  StyleSheet,
  useColorScheme,
  View,
} from 'react-native';
import {
  accounts,
  closeBrowser,
  onLink,
  onReturn,
  openedBy,
  openInBrowser,
  pagesLibrary,
  phoneCheck,
  phoneLanguage,
  promptWith,
  send,
  shownLook,
  signInTools,
  vaultLibrary,
} from './src/device';
import type { ListedAccount, OpenAccount } from './src/accounts';
import type { Slot } from './src/fresh-install';
import { AccountScreen, type AccountHandle, type Left } from './src/screens/AccountScreen';
import {
  accountName,
  AccountsHereProvider,
  hostOf,
  type AccountsHere,
} from './src/screens/accounts-here';
import { askToDrop } from './src/screens/ask-to-drop';
import { RecoveryScreen } from './src/screens/RecoveryScreen';
import { ChecksScreen } from './src/screens/ChecksScreen';
import { onQuestions, questionNow } from './src/questions';
import { QuestionScreen } from './src/screens/QuestionScreen';
import { SaidScreen, useSaid } from './src/screens/Said';
import { SignInScreen } from './src/screens/SignInScreen';
import type { Session } from './src/session';
import { isReturnLink } from './src/sign-in';
import type { PhoneTools } from './src/screens/VaultPanel';
import { ready } from './src/sodium';
import { Look } from './src/look';
import { ColorsContext, PALETTES, paletteFor, themed, useColors } from './src/theme';
import { catalogFor, filled, ShownLanguage, wordsFor } from './src/words';

/** The link that opens the checks in place of the app (docs/mobile.md). */
const CHECKS_LINK = 'wikistow://checks';
/** The link that measures search by meaning in place of the app (docs/mobile.md). */
const MEANING_CHECK_LINK = 'wikistow://checks/meaning';

/** What an account's vault needs of the phone, whichever is open. */
const PHONE: PhoneTools = { send, library: vaultLibrary, check: phoneCheck, openInBrowser };

type Showing =
  | { screen: 'starting' }
  /** `run` counts the times the checks' link was opened: each runs them afresh. */
  | { screen: 'checks'; run: number; meaning: boolean }
  /** `notice` says why the person is asked to sign in, when there is a reason. */
  | { screen: 'sign-in'; look: Look; notice?: 'signedOut' | 'expired'; server?: string }
  /** `id` names the screen: a session whose cookie the server replaced is still the same one. */
  | { screen: 'account'; open: OpenAccount; id: number };

export default function App() {
  const [showing, setShowing] = useState<Showing>({ screen: 'starting' });
  const screens = useRef(0);
  const showingNow = useRef(showing);
  showingNow.current = showing;
  // The language and palette shown: those of the account open, or with none,
  // the last ones shown (#1263). System follows the phone's.
  const first = useMemo(() => new Look(shownLook), []);
  const look =
    showing.screen === 'account'
      ? showing.open.stores.look
      : showing.screen === 'sign-in'
        ? showing.look
        : first;
  const shown = useSyncExternalStore(look.subscribe, look.get);
  const phoneScheme = useColorScheme();
  const colors = PALETTES[paletteFor(shown.theme, phoneScheme === 'dark' ? 'dark' : 'light')];
  // On iOS the phone's own controls (alerts, the keyboard, pickers) are
  // drawn to match, and follow the phone again for System. Not on Android:
  // there it sets AppCompat's night mode, which starts the app's screen
  // afresh, and with it everything open, the vault included.
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    Appearance.setColorScheme(shown.theme === 'system' ? 'unspecified' : colors.scheme);
  }, [shown.theme, colors.scheme]);
  const phone = phoneLanguage();
  const language = catalogFor(shown.language === 'system' ? phone : shown.language);
  const words = useMemo(() => wordsFor(language), [language]);
  // Read as each Face ID or fingerprint sheet opens, in the language shown then.
  const wordsNow = useRef(words);
  wordsNow.current = words;
  useEffect(() => promptWith(() => wordsNow.current.unlock.prompt), []);

  const { saying, say } = useSaid();
  const asking = useSyncExternalStore(onQuestions, questionNow);

  /** `open`'s screen, once its own language and palette are read: the first draw is in them. */
  const showAccount = useCallback(async (open: OpenAccount, from: (now: Showing) => boolean) => {
    await open.stores.look.read;
    if (!from(showingNow.current)) return;
    open.stores.look.opened(shownLook);
    void accounts.used(open);
    // A new session is a new screen: nothing of the last one's carries over.
    const id = ++screens.current;
    setShowing((now) => (from(now) ? { screen: 'account', open, id } : now));
  }, []);

  useEffect(() => {
    void (async () => {
      const opened = await openedBy();
      if (opened?.startsWith(CHECKS_LINK)) {
        setShowing({ screen: 'checks', run: 0, meaning: opened.startsWith(MEANING_CHECK_LINK) });
        return;
      }
      // libsodium makes the sign-in's random bytes, so it is loaded first;
      // and what's drawn next is in the language and palette last shown.
      await Promise.all([ready, first.read]);
      // What startup finds goes on screen only if nothing else did meanwhile, as the checks.
      const starting = (now: Showing) => now.screen === 'starting';
      const open = await accounts.start().catch(() => null);
      // Opened by a sign-in link, with no sign-in here to take it: the app was
      // closed while the browser was in front.
      const expired = opened !== null && isReturnLink(opened);
      if (open) {
        if (expired) await say(wordsNow.current.problem.expired);
        return showAccount(open, starting);
      }
      setShowing((now) =>
        starting(now)
          ? { screen: 'sign-in', look: first, ...(expired && { notice: 'expired' as const }) }
          : now,
      );
    })();
    // The checks' link, while the app is running.
    return onLink((link) => {
      if (link.startsWith(CHECKS_LINK)) {
        setShowing((now) => ({
          screen: 'checks',
          run: now.screen === 'checks' ? now.run + 1 : 0,
          meaning: link.startsWith(MEANING_CHECK_LINK),
        }));
      }
    });
    // All are made once, so this runs once.
  }, [first, showAccount, say]);

  // Every account on the phone, as You and the screens with none open list them (#1866).
  const [listed, setListed] = useState<readonly ListedAccount[]>([]);
  const refresh = useCallback(
    () =>
      void accounts.list().then(
        (now) => setListed((was) => (JSON.stringify(was) === JSON.stringify(now) ? was : now)),
        () => {},
      ),
    [],
  );
  // The account open, which locks before another opens in its place.
  const handle = useRef<AccountHandle>(null);
  const [switching, setSwitching] = useState<Slot | null>(null);
  const moving = useRef(false);
  /** Signing in to one more account, over the one open: the address it starts with. */
  const [adding, setAdding] = useState<string | null>(null);
  const addingNow = useRef(adding);
  addingNow.current = adding;
  useEffect(() => {
    if (showing.screen === 'account' || showing.screen === 'sign-in') refresh();
  }, [showing, refresh]);

  /**
   * The account to open once `from`, whose session its server just ended, is
   * out of the way: chosen, or signed in to, as that happened (`signedOut`).
   */
  const heading = useRef<{ from: OpenAccount; to: OpenAccount } | null>(null);
  /**
   * `next` in place of the account open, which locks first. `stayed` where
   * the person did, as they chose to over text that couldn't be saved.
   */
  const goTo = useCallback(
    async (next: OpenAccount, covered = false): Promise<Left> => {
      const now = showingNow.current;
      const from = now.screen === 'account' ? now.open : null;
      heading.current = null;
      // The same account signed in to again as its session ended: that screen is over.
      if (from && handle.current && from.stores.slot !== next.stores.slot) {
        const left = await handle.current.leave(covered);
        const after = showingNow.current;
        const still = after.screen === 'account' && after.open === from;
        if (left === 'over' && still) heading.current = { from, to: next };
        // Its sign-out was done before this heard of it.
        if (left === 'over' && after.screen === 'sign-in')
          await showAccount(next, (shown) => shown.screen === 'sign-in');
        if (left !== 'left') return left;
      }
      await showAccount(next, (shown) =>
        from ? shown.screen === 'account' && shown.open === from : shown.screen === 'sign-in',
      );
      return 'left';
    },
    [showAccount],
  );
  // Chosen too late for `signedOut` to see, it opens over the sign-in screen that shows.
  useEffect(() => {
    // Another account shows: it is that one's to leave from here on.
    if (showing.screen === 'account' && heading.current?.from !== showing.open)
      heading.current = null;
    if (showing.screen !== 'sign-in' || !heading.current) return;
    const { slot } = heading.current.to.stores;
    heading.current = null;
    void (async () => {
      // Read again: it may have been signed out of since.
      const open = await accounts.open(slot).catch(() => null);
      if (open) await showAccount(open, (now) => now.screen === 'sign-in');
    })();
  }, [showing, showAccount]);

  const keep = useCallback(
    async (session: Session) => {
      // An account already here takes it, the one open too, whose screen goes on.
      const placed = await accounts.place(session);
      refresh();
      const covered = addingNow.current !== null;
      setAdding(null);
      // As it is now: the server may have ended the open account's session meanwhile.
      const now = showingNow.current;
      const w = wordsNow.current;
      const about = await placed.stores.about.read().catch(() => null);
      const name = accountName(w, { name: about?.name ?? null, server: session.server });
      // The browser was signed in as the one open: said, as nothing else shows it.
      if (now.screen === 'account' && now.open.session === placed.session) {
        await say(
          filled(w.accounts.already, { name }),
          filled(w.accounts.alreadyHow, { button: w.accounts.useAnother }),
        );
        return;
      }
      if (moving.current) return;
      moving.current = true;
      try {
        if ((await goTo(placed, covered)) === 'stayed')
          await say(filled(w.accounts.added, { name }));
      } finally {
        moving.current = false;
      }
    },
    [goTo, refresh, say],
  );

  const switchTo = useCallback(
    async (slot: Slot) => {
      if (moving.current) return;
      moving.current = true;
      setSwitching(slot);
      try {
        // Read before the one open locks, which stays as it is if this one can't open.
        const next = await accounts.open(slot).catch(() => null);
        if (next) await goTo(next);
        else {
          refresh();
          Alert.alert(wordsNow.current.accounts.cantOpen);
        }
      } finally {
        moving.current = false;
        setSwitching(null);
      }
    },
    [goTo, refresh],
  );

  /** Start signing in at `server`: over the account open, or on the sign-in screen. */
  const signInAt = useCallback((server: string) => {
    // The passphrase field under it lets go of the keyboard.
    Keyboard.dismiss();
    if (showingNow.current.screen === 'account') setAdding(server);
    else
      setShowing((now) =>
        now.screen === 'sign-in' ? { screen: 'sign-in', look: now.look, server } : now,
      );
  }, []);

  /** An account not open is deleted from the phone, once the person says so. */
  const remove = useCallback(
    async (account: ListedAccount) => {
      const w = wordsNow.current;
      const name = accountName(w, account);
      const text = [
        filled(w.accounts.removeText, { name }),
        ...(account.notSent === 0 ? [] : [w.accounts.removeWaiting]),
      ].join('\n\n');
      if (!(await askToDrop(w, text, w.accounts.remove, w.accounts.remove))) return;
      const gone = await accounts.forget(account.slot).catch(() => false);
      refresh();
      if (!gone) Alert.alert(w.accounts.removeFailed);
    },
    [refresh],
  );

  const press = useCallback(
    (account: ListedAccount) => {
      if (account.state === 'signedIn') return void switchTo(account.slot);
      const w = wordsNow.current;
      const { server } = account;
      const again = account.state === 'signedOut' && server;
      Alert.alert(
        accountName(w, account),
        again
          ? filled(w.accounts.signedOutText, { server: hostOf(server) })
          : w.accounts.unreadText,
        [
          { text: w.edit.cancel, style: 'cancel' },
          { text: w.accounts.remove, style: 'destructive', onPress: () => void remove(account) },
          ...(again ? [{ text: w.accounts.signInAgain, onPress: () => signInAt(server) }] : []),
        ],
        { cancelable: true },
      );
    },
    [switchTo, remove, signInAt],
  );
  const openSlot = showing.screen === 'account' ? showing.open.stores.slot : null;
  const here = useMemo<AccountsHere>(
    () => ({
      others: listed.filter(({ slot }) => slot !== openSlot),
      switching,
      press,
      add: () => signInAt(''),
      refresh,
    }),
    [listed, openSlot, switching, press, signInAt, refresh],
  );

  /** The account screen's session is over: forgets it, then opens another account, or asks to sign in. */
  const signedOut = useCallback(
    async (open: OpenAccount, byServer: boolean) => {
      // Forgotten before the screen changes, so the person isn't shown as
      // signed out while the phone still has the session, with the
      // remembered vault key. Noted first, where nothing waits: on iOS the
      // clearing can wait behind an open Face ID prompt, and an app closed
      // meanwhile, or a store that wouldn't clear, finishes the sign-out at
      // the next start (`PhoneAccounts.leave`).
      await accounts.leave(open, byServer);
      const here = (now: Showing) => now.screen === 'account' && now.open === open;
      const another = () => accounts.start(open.stores.slot).catch(() => null);
      if (byServer && (addingNow.current !== null || (await another()))) {
        // Something else shows in its place: said why first, as an account
        // that asks for a face or finger would cover anything it says.
        const { accounts: w } = wordsNow.current;
        const about = await open.stores.about.read().catch(() => null);
        const { server } = open.session;
        const name = accountName(wordsNow.current, { name: about?.name ?? null, server });
        await say(
          filled(w.serverSignedOut, { name, server: hostOf(server) }),
          w.serverSignedOutHow,
        );
      }
      // Decided last, as an account can be chosen or added until now. None
      // under a sign-in to one more, which goes on: it would open, and ask
      // for a finger, unseen.
      if (addingNow.current === null) {
        const chosen = () => {
          const to = heading.current?.from === open ? heading.current.to : null;
          if (to) heading.current = null;
          return to;
        };
        const next = chosen() ?? (await another());
        if (next) return showAccount(chosen() ?? next, here);
      }
      // As the account left showed it.
      const look = new Look(shownLook);
      await look.read;
      setShowing((now) =>
        here(now)
          ? {
              screen: 'sign-in',
              look,
              ...(byServer && { notice: 'signedOut' as const }),
              ...(addingNow.current !== null && { server: addingNow.current }),
            }
          : now,
      );
      // The sign-in screen has it from here (`signingIn`).
      setAdding(null);
    },
    [showAccount, say],
  );

  // Made once a session: the account screen's work starts again when these
  // change, and the app draws again whenever the language or palette does.
  const accountLeaving = useMemo(() => {
    if (showing.screen !== 'account') return null;
    const { open } = showing;
    return {
      signedOut: (byServer: boolean) => void signedOut(open, byServer),
      noteSignedOut: () => accounts.noteLeaving(open, true),
    };
  }, [showing, signedOut]);

  // Signing in: with no account open, or to one more over the one that is.
  const signingIn =
    showing.screen === 'sign-in'
      ? {
          first: showing.server ?? '',
          ...(showing.notice && { notice: { why: showing.notice } }),
        }
      : showing.screen === 'account' && adding !== null
        ? { first: adding, back: () => setAdding(null) }
        : null;

  return (
    <ColorsContext value={colors}>
      <ShownLanguage value={language}>
        <AccountsHereProvider value={here}>
          <SafeAreaProvider style={[styles.app, { backgroundColor: colors.background }]}>
            {showing.screen === 'starting' && <Starting />}
            {showing.screen === 'checks' && (
              <ChecksScreen key={showing.run} meaning={showing.meaning} />
            )}
            {showing.screen === 'account' && accountLeaving && (
              // Hidden from touch and screen readers while an account is added over it.
              <View
                style={styles.app}
                pointerEvents={adding === null ? 'auto' : 'none'}
                {...hidden(adding !== null || saying !== null || asking !== null)}
              >
                <AccountScreen
                  // A new session is a new screen: nothing of the last one's carries over.
                  key={showing.id}
                  handle={handle}
                  words={words}
                  session={showing.open.session}
                  stores={showing.open.stores}
                  send={send}
                  signedOut={accountLeaving.signedOut}
                  noteSignedOut={accountLeaving.noteSignedOut}
                  onReturn={onReturn}
                  phone={PHONE}
                  pagesLibrary={pagesLibrary}
                  phoneLanguage={phone}
                  say={say}
                />
              </View>
            )}
            {signingIn && (
              // Outside the account's own screen, which can lock while the
              // browser is in front, and one element whether over an account
              // or alone: a sign-in under way outlasts that account's session.
              <View
                key="sign-in"
                style={StyleSheet.absoluteFill}
                {...hidden(saying !== null || asking !== null)}
              >
                <SignInScreen
                  // Signing in to an account again starts with its address.
                  key={signingIn.first}
                  words={words}
                  tools={signInTools}
                  keep={keep}
                  closeBrowser={closeBrowser}
                  onLink={onLink}
                  openInBrowser={openInBrowser}
                  known={listed}
                  {...signingIn}
                />
              </View>
            )}
            {/* One at a time, so Back answers the one that shows. */}
            {saying && !asking && <SaidScreen saying={saying} words={words} />}
            {asking && <QuestionScreen key={asking.id} question={asking} />}
            {/* Over everything: what couldn't be saved, until copied or discarded. */}
            <RecoveryScreen words={words} />
            <StatusBar style={colors.scheme === 'dark' ? 'light' : 'dark'} />
          </SafeAreaProvider>
        </AccountsHereProvider>
      </ShownLanguage>
    </ColorsContext>
  );
}

/** What is under another screen isn't there for a screen reader. */
const hidden = (under: boolean) =>
  ({
    accessibilityElementsHidden: under,
    importantForAccessibility: under ? 'no-hide-descendants' : 'auto',
  }) as const;

function Starting() {
  const colors = useColors();
  const styles = useStyles();
  return (
    <View style={styles.starting}>
      <ActivityIndicator color={colors.primary} />
    </View>
  );
}

// The app's own frame is drawn above the palette's provider: its colour is given in place.
const styles = StyleSheet.create({ app: { flex: 1 } });

const useStyles = themed((colors) => ({
  starting: { flex: 1, justifyContent: 'center', backgroundColor: colors.background },
}));
