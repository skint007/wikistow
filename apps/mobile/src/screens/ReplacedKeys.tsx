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
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Modal, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { isolated, openedName, shown } from '../pages';
import { colors, space } from '../theme';
import { filled, type Words } from '../words';
import { Button, Problem } from './parts';
import { Hint, SettingRow } from './settings-parts';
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
const followsQuery = ({ ctx, client }: RotationTools) => ({
  queryKey: FOLLOWS,
  queryFn: () => client.followsOf(ctx),
  // What lookups follow lands in the session's record as it goes.
  refetchInterval: 3_000,
});

/** The review row: none while nobody is left to check. */
export function ReplacedKeysRow({
  words,
  rotation,
  openInBrowser,
  server,
}: {
  words: Words;
  rotation: RotationTools;
  openInBrowser: (url: string) => Promise<void>;
  server: string;
}) {
  const w = words.replacedKeys;
  const { ctx, client } = rotation;
  const { data: follows } = useQuery(followsQuery(rotation));
  // The follow on screen stays there, through a decline that takes it out of
  // the record, until the person closes it.
  const [open, setOpen] = useState<FollowedEntry | null>(null);
  return (
    <>
      {follows && follows.length > 0 && (
        <SettingRow
          name={w.name}
          state={filled(w.toCheck, { count: follows.length.toLocaleString() })}
          testID="row-replaced-keys"
          openLabel={words.security.open}
          closeLabel={words.security.close}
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
          openInBrowser={openInBrowser}
          server={server}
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
  openInBrowser,
  server,
  onDone,
}: {
  words: Words;
  rotation: RotationTools;
  follow: FollowedEntry;
  openInBrowser: (url: string) => Promise<void>;
  server: string;
  onDone: () => void;
}) {
  const w = words.replacedKeys;
  const { ctx, client } = rotation;
  const { fingerprint } = client;
  const insets = useSafeAreaInsets();
  const queries = useQueryClient();
  const [step, setStep] = useState<'notice' | 'decline'>('notice');
  const [warnings, setWarnings] = useState<followOperations.DeclinedOwnerSpace[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Once declined, closing starts the open app afresh, on You, so nothing
  // it loaded under the key declined stays, the search index included.
  const [declined, setDeclined] = useState(false);
  const done = () => {
    onDone();
    if (declined) rotation.trustChanged();
  };
  const id = follow.from.identity.id;
  const name = personName(client, ctx, id, words);
  const current = ctx.trust.pinOf(id)?.identity ?? null;
  const settle = () => queries.invalidateQueries({ queryKey: FOLLOWS });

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
    try {
      const spaces = await client.declineFollow(ctx, follow);
      setDeclined(true);
      setWarnings(spaces);
      // What was opened under the key declined is read again under the
      // changed pins, as the web's `refreshAccess`: the pages, trees,
      // spaces and search, as the tabs load them.
      ctx.revisions.clear();
      await queries.cancelQueries();
      await queries.invalidateQueries();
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
        if (!busy) done();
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
        {warnings !== null ? (
          <DeclinedWarnings
            words={words}
            rotation={rotation}
            name={name}
            spaces={warnings}
            openInBrowser={openInBrowser}
            server={server}
            onDone={done}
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

function DeclinedWarnings({
  words,
  rotation,
  name,
  spaces,
  openInBrowser,
  server,
  onDone,
}: {
  words: Words;
  rotation: RotationTools;
  name: string;
  spaces: readonly followOperations.DeclinedOwnerSpace[];
  openInBrowser: (url: string) => Promise<void>;
  server: string;
  onDone: () => void;
}) {
  const w = words.replacedKeys;
  const { ctx, client } = rotation;
  const names = useQuery({
    queryKey: ['declined', 'space-names'],
    queryFn: () => client.loadSpaces(ctx),
    enabled: spaces.length > 0,
  });
  const spaceName = (spaceId: string) => {
    const metadata = names.data?.find((space) => space.id === spaceId)?.metadata ?? null;
    const named = metadata && openedName(metadata);
    return named ? isolated(shown(named)) : w.unnamedSpace;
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
      <Text style={styles.body}>{spaces.length > 0 ? w.declinedAboutSpaces : w.declinedAbout}</Text>
      {spaces.map((space) => (
        <View key={space.spaceId} style={styles.space}>
          <Text style={styles.label}>{spaceName(space.spaceId)}</Text>
          <Text style={styles.body}>{`${whoText(space)} ${whatText(space)}`}</Text>
          {space.owner !== false && space.stillOwner !== false && (
            // The space's people aren't on the phone yet (#1261): in the browser.
            <Button
              quiet
              label={w.openPeople}
              onPress={() =>
                void openInBrowser(`${server}/s/${space.spaceId}/members`).catch(() => {})
              }
            />
          )}
        </View>
      ))}
      <Button testID="follow-done" label={w.done} onPress={onDone} />
    </>
  );
}

const styles = StyleSheet.create({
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
});
