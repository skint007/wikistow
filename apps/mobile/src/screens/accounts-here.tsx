// The other accounts on this phone (#1866), as You, the locked screen and
// the sign-in screen list them: each with its server, and what waits in it.
// The app's root knows them and switches between them (`App.tsx`).
import { createContext, use } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { avatarAddress } from '../account-settings';
import type { ListedAccount } from '../accounts';
import type { Slot } from '../fresh-install';
import { isolated, shown } from '../pages';
import { space, themed, useColors } from '../theme';
import { filled, type Words } from '../words';
import { Avatar } from './AccountSettings';

export type AccountsHere = {
  /** Every account but the one open. */
  others: readonly ListedAccount[];
  /** The one being switched to, until it shows, or the person stays. */
  switching: Slot | null;
  /** Switch to it, or say what can be done with one that can't open. */
  press: (account: ListedAccount) => void;
  /** **Add an account**. */
  add: () => void;
  /** Read them again, as what waits in them may have changed. */
  refresh: () => void;
};

const Here = createContext<AccountsHere>({
  others: [],
  switching: null,
  press: () => {},
  add: () => {},
  refresh: () => {},
});
export const AccountsHereProvider = Here.Provider;
export const useAccountsHere = (): AccountsHere => use(Here);

/** A server's address as short as it can be said. */
export function hostOf(server: string): string {
  try {
    return new URL(server).host;
  } catch {
    return server;
  }
}

/** What an account is called: its name, or where it is. */
export const accountName = (
  words: Words,
  { name, server }: Pick<ListedAccount, 'name' | 'server'>,
) => (name ? isolated(shown(name)) : server ? hostOf(server) : words.accounts.unnamed);

/** The rows of the other accounts, for a card of rows. */
export function AccountRows({ words }: { words: Words }) {
  const colors = useColors();
  const styles = useStyles();
  const { others, switching, press } = useAccountsHere();
  const w = words.accounts;
  return others.map((account) => {
    const { slot, state, server, email, avatar, notSent } = account;
    const name = accountName(words, account);
    const where = [email && isolated(shown(email)), server && hostOf(server)].filter(Boolean);
    const waiting =
      notSent === null
        ? w.waitingUnknown
        : notSent > 0
          ? filled(w.waiting, { count: notSent.toLocaleString() })
          : null;
    const said = [
      state === 'signedOut' ? w.signedOut : state === 'unread' ? w.unread : null,
      // One that can't be read says so already.
      state === 'unread' ? null : waiting,
    ].filter(Boolean);
    return (
      <Pressable
        key={slot}
        testID={`account-${account.name ?? slot}`}
        accessibilityRole="button"
        accessibilityState={{ busy: switching === slot, disabled: switching !== null }}
        accessibilityLabel={[
          state === 'signedIn' ? filled(w.switchTo, { name }) : name,
          ...where,
          ...said,
        ].join(', ')}
        disabled={switching !== null}
        onPress={() => press(account)}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      >
        <Avatar
          name={account.name ?? ''}
          source={avatar && server ? avatarAddress(server, avatar) : null}
          size={40}
        />
        <View style={styles.text}>
          <Text style={styles.name}>{name}</Text>
          {where.map((line) => (
            <Text key={line} style={styles.detail}>
              {line}
            </Text>
          ))}
          {said.map((line) => (
            <Text key={line} style={[styles.detail, styles.said]}>
              {line}
            </Text>
          ))}
        </View>
        {switching === slot ? (
          <ActivityIndicator color={colors.muted} />
        ) : (
          <Ionicons name="chevron-forward" size={18} color={colors.muted} />
        )}
      </Pressable>
    );
  });
}

/** The other accounts on a card of their own, on a screen with none open. Nothing without any. */
export function AccountsCard({ words }: { words: Words }) {
  const styles = useStyles();
  if (useAccountsHere().others.length === 0) return null;
  return (
    <View style={styles.section} testID="other-accounts">
      <Text style={styles.title} accessibilityRole="header">
        {words.accounts.others}
      </Text>
      <View style={styles.card}>
        <AccountRows words={words} />
      </View>
    </View>
  );
}

const useStyles = themed((colors) => ({
  section: { gap: space.small },
  title: { fontSize: 13, fontWeight: '600', color: colors.muted, paddingHorizontal: space.medium },
  card: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  // Each row's line is over it, and the first's lies on the card's own edge.
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.medium,
    paddingHorizontal: space.medium,
    paddingVertical: 12,
    marginTop: -StyleSheet.hairlineWidth,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  pressed: { backgroundColor: colors.border },
  text: { flex: 1, gap: 1 },
  name: { fontSize: 17, fontWeight: '600', color: colors.foreground },
  detail: { fontSize: 14, lineHeight: 19, color: colors.muted },
  said: { color: colors.foreground },
}));
