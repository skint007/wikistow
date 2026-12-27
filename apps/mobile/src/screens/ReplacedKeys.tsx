// You → Vault and keys → People who replaced their keys (#1265 part 2), as
// the web's Settings row (`ReplacedKeysRow` in `packages/ui/src/sharing/
// follow-notice.tsx`): the people this app followed to a new key that
// nobody has confirmed or declined yet, each with their details (both keys,
// and **Not them?**, which declines the new key). The details screen is its
// own, so the notice the app shows by itself (#1262) can use it too.
// Types only from the client library: its calls come from `rotation.client`,
// loaded once libsodium is ready, as this module is loaded before.
import type { ClientContext, FollowedEntry, followOperations, IdentityId } from '@wikistow/client';
import type { KeysLibrary } from '../unlock';
import type { RotationTools } from './VaultPanel';
import { useNavigation, type NavigationProp, type ParamListBase } from '@react-navigation/native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import {
  declineAndRefresh,
  declineLanded,
  nextOwed,
  type DeclineAccount,
  type OwedDecline,
  type OwedDeclines,
} from '../declined';
import { useAccessChanged } from './access-changed';
import { Modal, Platform, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { namedSpaces } from '../agents';
import { isolated, shown } from '../pages';
import { space, themed } from '../theme';
import { filled, type Words } from '../words';
import { Button, Problem } from './parts';
import { Hint, SettingRow, useLeaveEmpty } from './settings-parts';
import { securityMessage } from './SignInSettings';

/** How the phone names someone: their label in the person's own record, else by fingerprint. */
export function personName(
  { fingerprint, pinLabel }: Pick<KeysLibrary, 'fingerprint' | 'pinLabel'>,
  ctx: ClientContext,
  id: string,
  words: Words,
): string {
  if (id === ctx.identity.public.id) return words.replacedKeys.you;
  const { shared, private: own } = ctx.contacts.book.payloads;
  const pin = shared.contacts.find((contact) => contact.identity.id === id) ?? null;
  const label = pin ? pinLabel(pin, own.labels) : null;
  // Isolated, as every name set in a sentence (protocol section 3.3).
  if (label) return isolated(shown(label.name));
  return isolated(
    filled(words.replacedKeys.unnamed, {
      fingerprint: pin ? fingerprint(pin.identity).slice(0, 14) : id.slice(0, 14),
    }),
  );
}

/** The follows the person's record holds, read again every few seconds, as the web reads them. */
const FOLLOWS = ['follows'];
export const followsQuery = ({ ctx, client }: RotationTools) => ({
  queryKey: FOLLOWS,
  queryFn: () => client.followsOf(ctx),
  // What lookups follow lands in the session's record as it goes.
  refetchInterval: 3_000,
});

/** The review row: none while nobody is left to check. */
export function ReplacedKeysRow({ words, rotation }: { words: Words; rotation: RotationTools }) {
  const styles = useStyles();
  const w = words.replacedKeys;
  const { ctx, client } = rotation;
  const { data: follows } = useQuery(followsQuery(rotation));
  // The follow on screen stays there, through a decline that takes it out of
  // the record, until the person closes it.
  const [open, setOpen] = useState<FollowedEntry | null>(null);
  // The last one seen, there is nothing more on the row's screen.
  useLeaveEmpty('row-replaced-keys', follows?.length === 0 && open === null);
  return (
    <>
      {follows && follows.length > 0 && (
        <SettingRow
          name={w.name}
          state={filled(w.toCheck, { count: follows.length.toLocaleString() })}
          testID="row-replaced-keys"
        >
          <Hint>{w.explanation}</Hint>
          <View accessibilityLabel={w.peopleLabel} style={styles.list}>
            {follows.map((entry) => {
              const id = entry.from.identity.id;
              return (
                <View key={`${id} ${entry.to.keyHash}`} style={styles.person}>
                  <Text style={styles.personName}>{personName(client, ctx, id, words)}</Text>
                  <Button
                    testID={`follow-details-${id}`}
                    quiet
                    label={w.details}
                    onPress={() => setOpen(entry)}
                  />
                </View>
              );
            })}
          </View>
        </SettingRow>
      )}
      {open && (
        <FollowDetails
          words={words}
          rotation={rotation}
          follow={open}
          onDone={() => setOpen(null)}
        />
      )}
    </>
  );
}

/**
 * One follow's details, as the web's `FollowDialog`: the key the person had
 * for them and the new one; OK, which marks it seen; or **Not them?**, which
 * declines the new key, and then names any space where an owner accepted it.
 */
export function FollowDetails({
  words,
  rotation,
  follow,
  onDone,
}: {
  words: Words;
  rotation: RotationTools;
  follow: FollowedEntry;
  onDone: () => void;
}) {
  const styles = useStyles();
  const w = words.replacedKeys;
  const { ctx, client, declined } = rotation;
  const { fingerprint } = client;
  const insets = useSafeAreaInsets();
  const queries = useQueryClient();
  const accessChanged = useAccessChanged();
  const [step, setStep] = useState<'notice' | 'decline'>('notice');
  // Once declined: the warnings, as the decline's reads found them (null to read them again).
  const [declinedNow, setDeclinedNow] = useState<{
    spaces: followOperations.DeclinedOwnerSpace[] | null;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const done = onDone;
  const id = follow.from.identity.id;
  const name = personName(client, ctx, id, words);
  const current = ctx.trust.pinOf(id)?.identity ?? null;
  const owed: OwedDecline = { id, keyHash: follow.to.keyHash };
  const settle = () => queries.invalidateQueries({ queryKey: FOLLOWS });
  // What was opened under the key declined is read again under the changed
  // pins, as the web's `refreshAccess`: the revisions, Search's index, what's
  // kept, and the tabs' lists.
  const refresh = () => {
    if (accessChanged) accessChanged();
    else {
      ctx.revisions.clear();
      void queries.cancelQueries().then(() => queries.invalidateQueries());
    }
  };

  // OK is seeing it; only closing isn't.
  const ok = () => {
    if (busy) return;
    if (!follow.seen)
      void client
        .seeFollow(ctx, follow)
        .then(settle)
        .catch(() => {});
    onDone();
  };
  const decline = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    // Owed with the account before it goes: a lock while the warnings are
    // read, or shown, leaves them to the next unlock (`OwedDeclineNotice`).
    // Not declined unless that could be noted: the warnings could be lost.
    try {
      await declined.owed.note(declined.account, owed);
    } catch {
      setProblem(w.notNoted);
      setBusy(false);
      return;
    }
    try {
      // Null once the decline's write landed, and only reading the spaces
      // failed: declined all the same, so the warnings are read again.
      const spaces = await declineAndRefresh({
        decline: (landed) => client.declineFollow(ctx, follow, { landed }),
        landed: () => declineLanded(ctx.contacts.book.payloads.shared.removed, owed),
        refresh,
      });
      setDeclinedNow({ spaces });
    } catch (error) {
      setProblem(securityMessage(words, error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      visible
      animationType="slide"
      statusBarTranslucent
      // Back closes it, as the web's close button does: not seen, so it stays to check.
      onRequestClose={() => {
        if (!busy && declinedNow === null) done();
      }}
    >
      <ScrollView
        testID="follow-details"
        style={styles.screen}
        contentContainerStyle={[
          styles.inside,
          { paddingTop: insets.top + space.medium, paddingBottom: insets.bottom + space.large },
        ]}
      >
        {declinedNow !== null ? (
          <DeclinedWarnings
            words={words}
            ctx={ctx}
            client={client}
            id={id}
            name={name}
            found={declinedNow.spaces}
            onDone={() => {
              void declined.owed.seen(declined.account, owed).catch(() => {});
              done();
            }}
            onLater={done}
          />
        ) : step === 'notice' ? (
          <>
            <Text style={styles.title} accessibilityRole="header">
              {filled(w.title, { name })}
            </Text>
            <Text style={styles.body}>{filled(w.about, { name })}</Text>
            <View style={styles.keys}>
              <Text style={styles.label}>{w.keyYouHad}</Text>
              <Text testID="earlier-fingerprint" style={styles.mono} selectable>
                {fingerprint(follow.from.identity)}
              </Text>
              {current && (
                <>
                  <Text style={styles.label}>{w.newKey}</Text>
                  <Text testID="new-fingerprint" style={styles.mono} selectable>
                    {fingerprint(current)}
                  </Text>
                </>
              )}
            </View>
            {problem && <Problem>{problem}</Problem>}
            <Button testID="follow-ok" label={w.ok} disabled={busy} onPress={ok} />
            <Button
              testID="follow-not-them"
              quiet
              label={w.notThem}
              disabled={busy}
              onPress={() => setStep('decline')}
            />
            {/* Closing isn't seeing it: it stays to check. iOS has no Back for it. */}
            <Button
              testID="follow-close"
              quiet
              label={words.security.close}
              disabled={busy}
              onPress={onDone}
            />
          </>
        ) : (
          <>
            <Text style={styles.title} accessibilityRole="header">
              {filled(w.declineTitle, { name })}
            </Text>
            <Text style={styles.body}>{filled(w.declineAbout, { name })}</Text>
            {problem && <Problem>{problem}</Problem>}
            <Button
              testID="follow-decline"
              label={w.decline}
              busy={busy}
              onPress={() => void decline()}
            />
            <Button
              testID="follow-back"
              quiet
              label={w.back}
              disabled={busy}
              onPress={() => setStep('notice')}
            />
          </>
        )}
      </ScrollView>
    </Modal>
  );
}

/**
 * The spaces where an owner accepted a key the person declined, read again
 * when not given (`found`), as after a lock: the warnings a decline owes.
 */
function useDeclinedSpaces(
  ctx: ClientContext,
  client: KeysLibrary,
  id: string,
  found: followOperations.DeclinedOwnerSpace[] | null,
) {
  const [spaces, setSpaces] = useState(found);
  // What the last read found: one it confirmed stays, if it can't be read again.
  const before = useRef(found ?? []);
  const [failed, setFailed] = useState<unknown>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (spaces !== null) return;
    let over = false;
    setFailed(null);
    client.declinedOwnerSpaces(ctx, id as IdentityId, before.current).then(
      (read) => {
        if (over) return;
        before.current = read;
        setSpaces(read);
      },
      (error: unknown) => {
        if (!over) setFailed(error);
      },
    );
    return () => {
      over = true;
    };
  }, [ctx, client, id, spaces, tries]);
  return {
    spaces,
    failed,
    /** Read them again, after a failure or for those that couldn't be checked. */
    retry: () => {
      setSpaces(null);
      setTries((count) => count + 1);
    },
  };
}

/**
 * The spaces' names, for the warnings, one held through shared folders by
 * those (`namedSpaces`): read once. What keeps a space from being checked
 * may keep a list from loading, so then it is as the phone kept it (#1349);
 * without either a space is named as unknown.
 */
function useSpaceNames(ctx: ClientContext, client: KeysLibrary, words: Words, wanted: boolean) {
  const [spaces, setSpaces] = useState<Awaited<ReturnType<KeysLibrary['loadSpaces']>>>([]);
  const [shared, setShared] = useState<Awaited<ReturnType<KeysLibrary['sharedWithMe']>>>([]);
  useEffect(() => {
    if (!wanted) return;
    let over = false;
    const kept = () => {
      try {
        return client.keptSpaceList(ctx);
      } catch {
        return null;
      }
    };
    // Each as it comes: one that takes long holds up no other's names. With
    // no answer and none kept, the names shown stay.
    void client
      .loadSpaces(ctx)
      .catch(() => kept()?.spaces)
      .then((read) => {
        if (!over && read) setSpaces(read);
      });
    void client
      .sharedWithMe(ctx)
      .catch(() => kept()?.shared)
      .then((read) => {
        if (!over && read) setShared(read);
      });
    return () => {
      over = true;
    };
  }, [ctx, client, wanted]);
  return namedSpaces(words, spaces, shared);
}

// Each Members route the warnings open, told apart (`opened`).
let membersOpened = 0;

/**
 * Opens a space's Members, the Pages tab's screen (#1261), from wherever the
 * warnings show: a screen of the You tab, or over the tabs, which falls back
 * to the tabs' own navigation. Always a new route, over any Members screen
 * already open there, which keeps its own unfinished work.
 */
function useOpenMembers() {
  const navigation = useNavigation<NavigationProp<ParamListBase>>();
  return (spaceId: string) => {
    membersOpened += 1;
    navigation.navigate('Pages', {
      screen: 'Members',
      params: { spaceId, opened: `warning-${membersOpened}` },
      initial: false,
    });
  };
}

function DeclinedWarnings({
  words,
  ctx,
  client,
  id,
  name,
  found,
  onDone,
  onLater,
}: {
  words: Words;
  ctx: ClientContext;
  client: KeysLibrary;
  id: string;
  name: string;
  /** The spaces, as the decline read them; null to read them now. */
  found: followOperations.DeclinedOwnerSpace[] | null;
  /** The person saw them: nothing is owed any more. */
  onDone: () => void;
  /** Closed before they could be read: still owed, for the next unlock. */
  onLater: () => void;
}) {
  const styles = useStyles();
  const w = words.replacedKeys;
  const { spaces: all, failed, retry } = useDeclinedSpaces(ctx, client, id, found);
  const spaces = all && all.filter((space) => !space.unchecked);
  // Those the app couldn't check (#1349): until it can, the warnings stay owed.
  const unchecked = (all ?? []).filter((space) => space.unchecked);
  const finish = all === null || unchecked.length > 0 ? onLater : onDone;
  const openMembers = useOpenMembers();
  const names = useSpaceNames(ctx, client, words, (all?.length ?? 0) > 0);
  const spaceName = (spaceId: string) => {
    const name = names.find((space) => space.spaceId === spaceId)?.name;
    return name === undefined ? w.unnamedSpace : isolated(name);
  };
  const whoText = (space: followOperations.DeclinedOwnerSpace) =>
    !space.known
      ? w.unknownAdder
      : space.addedBy.length > 0
        ? filled(w.acceptedBy, {
            names: space.addedBy
              .map((by: IdentityId) => personName(client, ctx, by, words))
              .join(', '),
          })
        : w.firstSeen;
  const whatText = (space: followOperations.DeclinedOwnerSpace) =>
    filled(
      space.stillOwner === false
        ? w.noLongerOwner
        : space.owner === true
          ? w.youCanRemove
          : space.owner === false
            ? w.askOwners
            : w.ifOwner,
      { name },
    );
  return (
    <>
      <Text style={styles.title} accessibilityRole="header">
        {filled(w.declinedTitle, { name })}
      </Text>
      {spaces === null ? (
        failed !== null ? (
          <>
            <Problem>{securityMessage(words, failed)}</Problem>
            <Button testID="declined-retry" quiet label={words.replaceKeys.retry} onPress={retry} />
          </>
        ) : (
          <Hint>{w.declinedChecking}</Hint>
        )
      ) : (
        <>
          <Text style={styles.body}>
            {spaces.length > 0 ? w.declinedAboutSpaces : w.declinedAbout}
          </Text>
          {spaces.map((space) => (
            <View key={space.spaceId} style={styles.space}>
              <Text style={styles.label}>{spaceName(space.spaceId)}</Text>
              <Text style={styles.body}>{`${whoText(space)} ${whatText(space)}`}</Text>
              {space.owner !== false && space.stillOwner !== false && (
                // As the web's link: seen, then the space's Members (#1379).
                <Button
                  testID={`declined-people-${space.spaceId}`}
                  quiet
                  label={w.openPeople}
                  onPress={() => {
                    finish();
                    openMembers(space.spaceId);
                  }}
                />
              )}
            </View>
          ))}
          {unchecked.length > 0 && (
            <>
              <Text testID="declined-unchecked" style={styles.body}>
                {filled(w.notChecked, {
                  names: unchecked.map((space) => spaceName(space.spaceId)).join(', '),
                })}
              </Text>
              <Button
                testID="declined-check-again"
                quiet
                label={words.replaceKeys.retry}
                onPress={retry}
              />
            </>
          )}
        </>
      )}
      {/* Seen only once all of them could be read: until then they stay owed. */}
      <Button testID="follow-done" label={w.done} onPress={finish} />
    </>
  );
}

/**
 * The warnings a decline still owes, as after a lock dropped them (#1265):
 * shown once the vault is open again and the server answers, one decline
 * at a time, built again from the record. A decline the record doesn't
 * hold never landed, and is dropped quietly: its person is still listed
 * to check.
 */
export function OwedDeclineNotice({
  words,
  ctx,
  client,
  declined,
  confirmed,
  onShowing,
}: {
  words: Words;
  ctx: ClientContext;
  client: KeysLibrary;
  declined: { owed: OwedDeclines; account: DeclineAccount };
  /** Whether the session is confirmed: offline, nothing is read yet. */
  confirmed: boolean;
  /**
   * Hears whether warnings show, or may yet: until the owed ones are looked
   * at, and while one shows, so another notice waits for them (#1262).
   */
  onShowing?: (showing: boolean) => void;
}) {
  const styles = useStyles();
  const [showing, setShowing] = useState<OwedDecline | null>(null);
  // Whether the owed declines were looked at and none is left to show.
  const [looked, setLooked] = useState(false);
  useEffect(() => {
    onShowing?.(showing !== null || !looked);
  }, [showing, looked, onShowing]);
  const insets = useSafeAreaInsets();
  const accessChanged = useAccessChanged();
  const { owed, account } = declined;
  // The declines owed as this unlock began, read once it is confirmed: only
  // these are looked at here. One started in this unlock has its own screen,
  // and its record may not show it yet if its answer was lost.
  const carried = useRef<Promise<OwedDecline[]> | null>(null);
  // Seen, dropped, or put off until the next unlock, in this one.
  const handled = useRef(new Set<string>());
  useEffect(() => {
    // One at a time: the next is looked for once the one shown is done.
    if (!confirmed || showing) return;
    let over = false;
    // A store that can't be read now owes nothing in this unlock: the next reads it again.
    carried.current ??= owed.owed(account).catch(() => []);
    void carried.current.then(async (all) => {
      if (over) return;
      const { show, drop } = nextOwed(
        all,
        handled.current,
        ctx.contacts.book.payloads.shared.removed,
      );
      for (const each of drop) {
        handled.current.add(each.keyHash);
        await owed.seen(account, each).catch(() => {});
      }
      if (over) return;
      if (!show) {
        setLooked(true);
        return;
      }
      // Landed, perhaps with its answer lost in an unlock before: what was
      // read under the key declined, as by an index built offline, goes as
      // after any decline.
      accessChanged?.();
      setShowing(show);
    });
    return () => {
      over = true;
    };
    // `account` is made afresh on each draw, with the same values.
  }, [ctx, owed, account.server, account.accountId, confirmed, showing, accessChanged]);
  if (!showing) return null;
  const finish = (seen: boolean) => {
    handled.current.add(showing.keyHash);
    if (seen) void owed.seen(account, showing).catch(() => {});
    setShowing(null);
  };
  return (
    <Modal visible animationType="slide" statusBarTranslucent onRequestClose={() => {}}>
      <ScrollView
        testID="owed-decline"
        style={styles.screen}
        contentContainerStyle={[
          styles.inside,
          { paddingTop: insets.top + space.medium, paddingBottom: insets.bottom + space.large },
        ]}
      >
        <DeclinedWarnings
          words={words}
          ctx={ctx}
          client={client}
          id={showing.id}
          name={personName(client, ctx, showing.id, words)}
          found={null}
          onDone={() => finish(true)}
          onLater={() => finish(false)}
        />
      </ScrollView>
    </Modal>
  );
}

const useStyles = themed((colors) => ({
  screen: { flex: 1, backgroundColor: colors.background },
  inside: { paddingHorizontal: space.edge, gap: space.medium },
  title: { color: colors.foreground, fontSize: 22, fontWeight: '700' },
  body: { fontSize: 15, lineHeight: 21, color: colors.foreground },
  label: { fontSize: 15, fontWeight: '700', color: colors.foreground },
  mono: {
    fontSize: 14,
    lineHeight: 20,
    color: colors.foreground,
    fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
  },
  keys: { gap: space.small, backgroundColor: colors.card, borderRadius: 12, padding: space.medium },
  space: {
    gap: space.small,
    backgroundColor: colors.card,
    borderRadius: 12,
    padding: space.medium,
  },
  list: { gap: space.small },
  person: { flexDirection: 'row', alignItems: 'center', gap: space.small },
  personName: { flex: 1, fontSize: 15, color: colors.foreground },
}));
