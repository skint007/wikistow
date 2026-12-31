import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator,
  Appearance,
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
import type { OpenAccount } from './src/accounts';
import { AccountScreen } from './src/screens/AccountScreen';
import { RecoveryScreen } from './src/screens/RecoveryScreen';
import { ChecksScreen } from './src/screens/ChecksScreen';
import { SignInScreen } from './src/screens/SignInScreen';
import type { Session } from './src/session';
import { isReturnLink } from './src/sign-in';
import type { PhoneTools } from './src/screens/VaultPanel';
import { ready } from './src/sodium';
import { Look } from './src/look';
import { ColorsContext, PALETTES, paletteFor, themed, useColors } from './src/theme';
import { catalogFor, ShownLanguage, wordsFor } from './src/words';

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
  | { screen: 'sign-in'; look: Look; notice?: 'signedOut' | 'expired' }
  /** `id` names the screen: a session whose cookie the server replaced is still the same one. */
  | { screen: 'account'; open: OpenAccount; id: number };

export default function App() {
  const [showing, setShowing] = useState<Showing>({ screen: 'starting' });
  const screens = useRef(0);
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

  /** `open`'s screen, once its own language and palette are read: the first draw is in them. */
  const showAccount = useCallback(async (open: OpenAccount, from: (now: Showing) => boolean) => {
    await open.stores.look.read;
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
      if (open) return showAccount(open, starting);
      // Opened by a sign-in link, with no sign-in here to take it.
      const expired = opened !== null && isReturnLink(opened);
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
    // Both are made once, so this runs once.
  }, [first, showAccount]);

  const keep = useCallback(
    async (session: Session) => {
      const placed = await accounts.place(session);
      // From the sign-in screen only: the checks may have been opened meanwhile.
      await showAccount(placed, (now) => now.screen === 'sign-in');
    },
    [showAccount],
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
      const next = await accounts.start(open.stores.slot).catch(() => null);
      if (next) return showAccount(next, here);
      // As the account left showed it.
      const look = new Look(shownLook);
      await look.read;
      setShowing((now) =>
        here(now)
          ? { screen: 'sign-in', look, ...(byServer && { notice: 'signedOut' as const }) }
          : now,
      );
    },
    [showAccount],
  );

  // Made once a session: the account screen's work starts again when these
  // change, and the app draws again whenever the language or palette does.
  const accountLeaving = useMemo(() => {
    if (showing.screen !== 'account') return null;
    const { open } = showing;
    return {
      signedOut: (byServer: boolean) => void signedOut(open, byServer),
      noteSignedOut: () => accounts.noteLeaving(open, true),
      moved: async () =>
        showAccount(
          await accounts.moved(open),
          (now) => now.screen === 'account' && now.open === open,
        ),
    };
  }, [showing, signedOut, showAccount]);

  return (
    <ColorsContext value={colors}>
      <ShownLanguage value={language}>
        <SafeAreaProvider style={[styles.app, { backgroundColor: colors.background }]}>
          {showing.screen === 'starting' && <Starting />}
          {showing.screen === 'checks' && (
            <ChecksScreen key={showing.run} meaning={showing.meaning} />
          )}
          {showing.screen === 'sign-in' && (
            <SignInScreen
              words={words}
              tools={signInTools}
              keep={keep}
              closeBrowser={closeBrowser}
              onLink={onLink}
              openInBrowser={openInBrowser}
              {...(showing.notice && { notice: { why: showing.notice } })}
            />
          )}
          {showing.screen === 'account' && accountLeaving && (
            <AccountScreen
              // A new session is a new screen: nothing of the last one's carries over.
              key={showing.id}
              words={words}
              session={showing.open.session}
              stores={showing.open.stores}
              send={send}
              signedOut={accountLeaving.signedOut}
              noteSignedOut={accountLeaving.noteSignedOut}
              moved={accountLeaving.moved}
              onReturn={onReturn}
              phone={PHONE}
              pagesLibrary={pagesLibrary}
              phoneLanguage={phone}
            />
          )}
          {/* Over everything: what couldn't be saved, until copied or discarded. */}
          <RecoveryScreen words={words} />
          <StatusBar style={colors.scheme === 'dark' ? 'light' : 'dark'} />
        </SafeAreaProvider>
      </ShownLanguage>
    </ColorsContext>
  );
}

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
