// The one-time notice that a contact replaced their keys, on the phone
// (#1262), as the web's `FollowNotice` (`packages/ui/src/sharing/
// follow-notice.tsx`, protocol section 8.4): the phone followed a chain of
// statements, signed with the key it had, to their new key, unchecked. It
// says so over the tabs, once on every device, until the person says OK in
// its details (`FollowDetails`, #1265: the key they had and the new one, and
// **Not them?**, which declines the new key). Put away, it comes back when
// the vault next opens. Shown again from where the person appears
// (`showFollow`). A banner rather than a sheet of its own: iOS shows one
// sheet at a time, and refuses one that opens by itself over another (as a
// page's menu), so the details open only when asked for.
import type { FollowedEntry, IdentityId } from '@wikistow/client';
import { nextFollow, shortName } from '../owner-work';
import { followKey } from '@wikistow/client/sharing-model';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { space, themed, useColors } from '../theme';
import { filled, type Words } from '../words';
import { Button } from './parts';
import { FollowDetails, followsQuery, OwedDeclineNotice, personName } from './ReplacedKeys';
import type { RotationTools } from './VaultPanel';

// The follow someone asked to see again, from where that person appears.
let asked: IdentityId | null = null;
const listeners = new Set<() => void>();
const setAsked = (id: IdentityId | null) => {
  asked = id;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Show again the details of a follow of `id`: both keys, and **Not them?** */
export const showFollow = (id: IdentityId) => setAsked(id);

export function FollowNotice({
  words,
  rotation,
  held,
  openInBrowser,
  server,
}: {
  words: Words;
  rotation: RotationTools;
  /** A decline's owed warnings show, or may yet: this waits for them. */
  held: boolean;
  openInBrowser: (url: string) => Promise<void>;
  server: string;
}) {
  const styles = useBannerStyles();
  const colors = useColors();
  const { ctx, client } = rotation;
  const insets = useSafeAreaInsets();
  const { data: follows } = useQuery(followsQuery(rotation));
  const again = useSyncExternalStore(subscribe, () => asked);
  // The details on screen stay there, through a decline that takes the
  // follow out of the record, until the person closes them.
  const [open, setOpen] = useState<FollowedEntry | null>(null);
  // Notices put away in this session, until the record says they were seen;
  // one closed without OK comes back once the vault opens again.
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  // Asked for from where the person appears: their details, at once, from
  // the record as it is now, which a lookup may have followed them in since
  // the last read.
  useEffect(() => {
    if (!again) return;
    const entry = nextFollow(client.followsOf(ctx), again, new Set());
    if (entry && entry.from.identity.id === again) setOpen((now) => now ?? entry);
    setAsked(null);
  }, [again, client, ctx]);
  const close = (entry: FollowedEntry) =>
    setClosed((before) => new Set(before).add(followKey(entry)));
  if (open) {
    return (
      <FollowDetails
        key={followKey(open)}
        words={words}
        rotation={rotation}
        follow={open}
        openInBrowser={openInBrowser}
        server={server}
        onDone={() => {
          close(open);
          setOpen(null);
        }}
      />
    );
  }
  const next = held ? null : nextFollow(follows, null, closed);
  if (!next) return null;
  // A long name is cut here, so the sentence still shows; Details has it whole.
  const name = shortName(personName(client, ctx, next.from.identity.id, words));
  return (
    <View
      testID="follow-notice"
      style={[styles.bar, { top: insets.top + space.small }]}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
    >
      <Ionicons name="key-outline" size={20} color={colors.primary} />
      {/* Kept short, so Details and × stay in reach at any text size. */}
      <Text style={styles.text} numberOfLines={3}>
        {filled(words.replacedKeys.title, { name })}
      </Text>
      <Button
        testID="follow-notice-details"
        quiet
        label={words.replacedKeys.details}
        onPress={() => setOpen(next)}
      />
      <Pressable
        testID="follow-notice-dismiss"
        accessibilityRole="button"
        accessibilityLabel={words.ownerWork.dismiss}
        onPress={() => close(next)}
        hitSlop={12}
      >
        <Ionicons name="close" size={20} color={colors.muted} />
      </Pressable>
    </View>
  );
}

/**
 * The notices about keys shown over the tabs: a decline's owed warnings
 * first (#1265), then the one-time notices of keys replaced, one at a time.
 */
export function KeyNotices({
  words,
  rotation,
  confirmed,
  openInBrowser,
  server,
}: {
  words: Words;
  rotation: RotationTools;
  confirmed: boolean;
  openInBrowser: (url: string) => Promise<void>;
  server: string;
}) {
  const [owedShowing, setOwedShowing] = useState(false);
  return (
    <>
      <OwedDeclineNotice
        words={words}
        ctx={rotation.ctx}
        client={rotation.client}
        declined={rotation.declined}
        confirmed={confirmed}
        openInBrowser={openInBrowser}
        server={server}
        onShowing={setOwedShowing}
      />
      <FollowNotice
        words={words}
        rotation={rotation}
        held={owedShowing}
        openInBrowser={openInBrowser}
        server={server}
      />
    </>
  );
}

const useBannerStyles = themed((colors) => ({
  bar: {
    position: 'absolute',
    left: space.medium,
    right: space.medium,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.small,
    padding: space.medium,
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    elevation: 4,
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
  },
  text: { flex: 1, fontSize: 15, fontWeight: '600', color: colors.foreground },
}));
