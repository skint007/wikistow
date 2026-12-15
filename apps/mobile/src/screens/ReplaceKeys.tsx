// You → Vault and keys → Replace my keys (#1265 part 2), as the web's
// Settings → Vault and keys → Replace my keys (`packages/ui/src/settings/
// replace-keys.tsx`, `rotated-spaces.tsx`): new identity keys at the next
// key version, a new vault, passphrase and recovery key, and the agents the
// person ticks kept at the new key. On a screen of its own that only its
// Close button closes, as the web's dialog. What it does is the vault
// panel's (`RotationTools`): this asks, and says what came of it.
// Types only from the client library: its calls come from `rotation.client`,
// loaded once libsodium is ready, as this module is loaded before.
import type { rotatedShareOperations } from '@wikistow/client';
import { systemRoutes } from '@wikistow/contracts';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { isolated, openedName, shown } from '../pages';
import { groupsTyped, pickGroups, type RotationOutcome } from '../replace-keys';
import { colors, space } from '../theme';
import { filled, type Words } from '../words';
import { Button, Problem } from './parts';
import { dayOf, Hint, LabelledField, Notice, SettingRow } from './settings-parts';
import { securityMessage } from './SignInSettings';
import type { RotationTools } from './VaultPanel';

/** The Replace my keys row, where the server lets people replace their keys, or the person did. */
export function ReplaceKeysRow({
  words,
  rotation,
  online,
  openInBrowser,
  server,
}: {
  words: Words;
  rotation: RotationTools;
  online: boolean;
  openInBrowser: (url: string) => Promise<void>;
  server: string;
}) {
  const w = words.replaceKeys;
  const { ctx } = rotation;
  const installation = useQuery({
    queryKey: ['installation'],
    queryFn: () => ctx.api.call(systemRoutes.installation),
    enabled: online,
  });
  const canRotate = installation.data?.identityRotation === true;
  // Past key version 1, the person replaced their keys: shown even with rotation off.
  const retired = rotation.vault.identity.public.keyVersion > 1;
  // Open again on its end after the tabs started afresh on the new vault.
  const [shownNow, setShownNow] = useState(() => {
    const finished = rotation.finished();
    return finished !== null && !finished.seen;
  });
  const close = () => {
    const finished = rotation.finished();
    if (finished) finished.seen = true;
    setShownNow(false);
  };
  if (!canRotate && !retired && !shownNow) return null;
  return (
    <>
      <SettingRow
        name={w.name}
        state={retired ? w.stateReplaced : w.stateReady}
        testID="row-replace-keys"
        openLabel={words.security.open}
        closeLabel={words.security.close}
      >
        <Hint>{w.explanation}</Hint>
        {!online && <Hint>{filled(words.vaultKeys.offline, { server })}</Hint>}
        <Button
          testID="replace-keys-start"
          label={w.start}
          // What it changes is the server's: offline it waits.
          disabled={!online}
          onPress={() => setShownNow(true)}
        />
      </SettingRow>
      {shownNow && (
        <ReplaceKeysScreen
          words={words}
          rotation={rotation}
          canRotate={canRotate}
          openInBrowser={openInBrowser}
          server={server}
          onClose={close}
        />
      )}
    </>
  );
}

type Step = 'choose' | 'save' | 'done';

/** Where the screen starts: after a rotation that landed, on its end; with one held, on saving its key. */
const stepOf = (rotation: RotationTools): Step => {
  if (rotation.finished()) return 'done';
  const held = rotation.held();
  return held && held.ended === null ? 'save' : 'choose';
};

function ReplaceKeysScreen({
  words,
  rotation,
  canRotate,
  openInBrowser,
  server,
  onClose,
}: {
  words: Words;
  rotation: RotationTools;
  canRotate: boolean;
  openInBrowser: (url: string) => Promise<void>;
  server: string;
  onClose: () => void;
}) {
  const w = words.replaceKeys;
  const insets = useSafeAreaInsets();
  const [step, setStep] = useState<Step>(() => stepOf(rotation));
  const retired = rotation.vault.identity.public.keyVersion > 1;
  // While this is shown, the recent-sign-in prompt is drawn in it.
  const { screenShown } = rotation;
  useEffect(() => {
    screenShown(true);
    return () => screenShown(false);
  }, [screenShown]);
  return (
    <Modal
      visible
      animationType="slide"
      statusBarTranslucent
      // Many steps, and a recovery key to save: only Close closes it.
      onRequestClose={() => {}}
    >
      <KeyboardAvoidingView
        style={styles.screen}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <ScrollView
          testID="replace-keys"
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[
            styles.inside,
            { paddingTop: insets.top + space.medium, paddingBottom: insets.bottom + space.large },
          ]}
        >
          <View style={styles.header}>
            <Text style={styles.title} accessibilityRole="header">
              {w.name}
            </Text>
            <Button
              testID="replace-keys-close"
              quiet
              label={words.security.close}
              onPress={onClose}
            />
          </View>
          <Hint>{w.description}</Hint>
          {step === 'done' ? (
            <Replaced
              words={words}
              password={rotation.finished()?.password ?? false}
              onClose={onClose}
              onBrowser={() => void openInBrowser(`${server}/settings/vault`).catch(() => {})}
            />
          ) : step === 'save' ? (
            <SaveAndSend
              words={words}
              rotation={rotation}
              onSent={() => setStep('done')}
              onRestart={() => {
                rotation.restart();
                setStep('choose');
              }}
            />
          ) : canRotate ? (
            <Choose words={words} rotation={rotation} onPrepared={() => setStep('save')} />
          ) : (
            <Hint>{w.off}</Hint>
          )}
          {retired && step !== 'done' && (
            <FinishInBrowser
              words={words}
              onBrowser={() => void openInBrowser(`${server}/settings/vault`).catch(() => {})}
            />
          )}
        </ScrollView>
      </KeyboardAvoidingView>
      {rotation.prompt}
    </Modal>
  );
}

/** Shared folders still at the earlier keys are moved in the browser, for now. */
function FinishInBrowser({ words, onBrowser }: { words: Words; onBrowser: () => void }) {
  return (
    <View style={styles.block}>
      <Text style={styles.body}>{words.replaceKeys.finishInBrowser}</Text>
      <Button
        testID="replace-keys-browser"
        quiet
        label={words.unlock.openBrowser}
        onPress={onBrowser}
      />
    </View>
  );
}

/** A space this person owns, named, and what replacing their keys does there. */
type OwnedNamed = rotatedShareOperations.OwnedSpace & { name: string; sharing: boolean };

/** The spaces the person owns, and whether anyone else is in one owned alone. */
function useOwned(rotation: RotationTools, words: Words) {
  const { ctx, client } = rotation;
  return useQuery({
    queryKey: ['rotation', 'owned', ctx.identity.public.keyVersion],
    queryFn: async (): Promise<OwnedNamed[]> => {
      const [owned, spaces] = await Promise.all([client.ownedSpaces(ctx), client.loadSpaces(ctx)]);
      return Promise.all(
        owned.map(async (space) => {
          // Unknown counts as shared: named, never hidden.
          let sharing = true;
          try {
            const shares = await client.listShares(ctx, space.spaceId);
            sharing = !space.alone || shares.some((share) => share.members.length > 0);
          } catch {
            // Left as unknown.
          }
          const metadata = spaces.find((s) => s.id === space.spaceId)?.metadata ?? null;
          const name = (metadata && openedName(metadata)) ?? words.replaceKeys.aSpace;
          return { ...space, name: isolated(shown(name)), sharing };
        }),
      );
    },
  });
}

const listed = (spaces: readonly OwnedNamed[]) => spaces.map((space) => space.name).join(', ');

/**
 * Before the person confirms: what happens in each space they own. A
 * rotation doesn't carry ownership, so co-owners add them again; where they
 * own a space alone nobody can, and its members open nothing new.
 */
function SpacesBefore({ words, rotation }: { words: Words; rotation: RotationTools }) {
  const w = words.replaceKeys;
  const owned = useOwned(rotation, words);
  if (owned.isPending) return <Hint>{w.beforeChecking}</Hint>;
  if (owned.isError)
    return (
      <View style={styles.block}>
        <Problem>{w.beforeFailed}</Problem>
        <Button quiet label={w.retry} onPress={() => void owned.refetch()} />
      </View>
    );
  const all = owned.data;
  const alone = all.filter((space) => space.checked && space.alone && space.sharing);
  const shared = all.filter((space) => space.checked && !space.alone);
  const unchecked = all.filter((space) => !space.checked);
  if (alone.length + shared.length + unchecked.length === 0) return null;
  return (
    <View style={styles.block} testID="rotation-spaces">
      <Text style={styles.name}>{w.beforeTitle}</Text>
      <Text style={styles.body}>{w.beforeIntro}</Text>
      {shared.length > 0 && (
        <Text style={styles.body}>{filled(w.beforeShared, { spaces: listed(shared) })}</Text>
      )}
      {alone.length > 0 && (
        <Text style={styles.body}>{filled(w.beforeAlone, { spaces: listed(alone) })}</Text>
      )}
      {unchecked.length > 0 && (
        <Text style={styles.body}>{filled(w.beforeUnchecked, { spaces: listed(unchecked) })}</Text>
      )}
    </View>
  );
}

function Choose({
  words,
  rotation,
  onPrepared,
}: {
  words: Words;
  rotation: RotationTools;
  onPrepared: () => void;
}) {
  const w = words.replaceKeys;
  const v = words.vaultKeys;
  const { ctx, client } = rotation;
  const owned = useOwned(rotation, words);
  // From the record as the server has it now, as preparing reads it.
  const agents = useQuery({
    queryKey: ['rotation', 'agents', ctx.identity.public.keyVersion],
    queryFn: async () => {
      const book = await client.readContacts(
        { api: ctx.api, installationId: ctx.installationId, identity: ctx.identity },
        ctx.contacts.book.mark,
      );
      const keepable = await client.keepableAgents(ctx, book.payloads);
      const ids = new Set<string>(keepable.map((agent) => agent.agentId));
      // Every other live agent is revoked: listed too, as the server names it.
      const others = (await client.listAgents(ctx)).filter(
        (agent) => agent.revokedAt === null && !ids.has(agent.agentId),
      );
      return { keepable, others };
    },
  });
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  const [password, setPassword] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [repeat, setRepeat] = useState('');
  const [accountPassword, setAccountPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // A preparation still running when this screen closes is kept by nobody.
  const { cancelPreparing } = rotation;
  useEffect(() => cancelPreparing, [cancelPreparing]);

  const toggle = (agentId: string, on: boolean) =>
    setKept((was) => {
      const next = new Set(was);
      if (on) next.add(agentId);
      else next.delete(agentId);
      return next;
    });

  const make = async () => {
    if (busy || !agents.data) return;
    setBusy(true);
    setProblem(null);
    const keepable: string[] = agents.data.keepable.map((agent) => agent.agentId);
    const others = agents.data.others.map((agent) => agent.agentId);
    try {
      const refused = await rotation.prepare({
        fields: { passphrase, repeat, accountPassword },
        keep: [...kept].filter((id) => keepable.includes(id)),
        shown: { live: [...keepable, ...others], keepable },
        password,
      });
      if (refused) {
        setProblem(refused);
        // The list again, to choose from, when it changed on another device.
        if (refused === w.listChanged || refused === w.agentRevoked) {
          const { data } = await agents.refetch();
          const still = new Set<string>(data?.keepable.map((agent) => agent.agentId) ?? []);
          setKept((was) => new Set([...was].filter((id) => still.has(id))));
        }
        return;
      }
      // Nothing typed stays once it is taken.
      setPassphrase('');
      setRepeat('');
      setAccountPassword('');
      if (rotation.held()) onPrepared();
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.block}>
      <Text style={styles.body}>{w.introWhat}</Text>
      <Text style={styles.body}>{w.introShared}</Text>
      <Text style={styles.body}>{w.introUpdate}</Text>
      <Text style={styles.body}>{w.browserNote}</Text>
      <SpacesBefore words={words} rotation={rotation} />
      <View style={styles.block}>
        <Text style={styles.name}>{w.agentsLegend}</Text>
        {agents.isPending ? (
          <Hint>{w.agentsLoading}</Hint>
        ) : agents.isError ? (
          <Problem>{securityMessage(words, agents.error)}</Problem>
        ) : (
          <>
            <Hint>{agents.data.keepable.length === 0 ? w.agentsNone : w.agentsCheck}</Hint>
            {agents.data.keepable.map((agent) => (
              <Toggle
                key={agent.agentId}
                testID={`keep-agent-${agent.agentId}`}
                label={filled(w.agentsEnrolled, {
                  name: isolated(shown(agent.name)),
                  day: dayOf(agent.enrolledAt),
                })}
                detail={agent.agentId}
                value={kept.has(agent.agentId)}
                disabled={busy}
                onChange={(on) => toggle(agent.agentId, on)}
              />
            ))}
            {agents.data.others.length > 0 && (
              <>
                <Hint>{w.agentsOthers}</Hint>
                {agents.data.others.map((agent) => (
                  <View key={agent.agentId}>
                    <Text style={styles.body}>
                      {filled(w.agentsEnrolled, {
                        name: isolated(shown(agent.name)),
                        day: dayOf(agent.enrolledAt),
                      })}
                    </Text>
                    <Text style={styles.mono} selectable>
                      {agent.agentId}
                    </Text>
                  </View>
                ))}
              </>
            )}
          </>
        )}
        <Hint>{w.agentsChat}</Hint>
      </View>
      <Toggle
        testID="replace-keys-password"
        label={w.password}
        value={password}
        disabled={busy}
        onChange={setPassword}
      />
      <LabelledField
        testID="replace-keys-passphrase"
        label={v.newPassphrase}
        value={passphrase}
        onChangeText={setPassphrase}
        secureTextEntry
        textContentType="newPassword"
        autoComplete="new-password"
        editable={!busy}
      />
      <LabelledField
        testID="replace-keys-repeat"
        label={v.repeat}
        value={repeat}
        onChangeText={setRepeat}
        secureTextEntry
        textContentType="newPassword"
        autoComplete="new-password"
        editable={!busy}
      />
      <LabelledField
        testID="replace-keys-account-password"
        label={v.accountPassword}
        value={accountPassword}
        onChangeText={setAccountPassword}
        secureTextEntry
        textContentType="password"
        autoComplete="current-password"
        editable={!busy}
      />
      {problem && <Problem>{problem}</Problem>}
      <Button
        testID="replace-keys-make"
        label={busy ? w.making : w.make}
        busy={busy}
        // Not before the spaces the person owns are named, as on the web.
        disabled={agents.isPending || agents.isError || !owned.isSuccess}
        onPress={() => void make()}
      />
    </View>
  );
}

/** What a send's end says, when it isn't done. */
function outcomeText(words: Words, outcome: RotationOutcome): string {
  const w = words.replaceKeys;
  if (outcome.kind === 'notOpened') return words.replaceKeys.replacedNotOpened;
  if (outcome.kind === 'dropped') {
    if (outcome.why === 'locked') return w.lockedMeanwhile;
    if (outcome.why === 'exists') return w.exists;
    if (outcome.why === 'stale') return w.stalePrepared;
    return filled(w.refused, { error: securityMessage(words, outcome.error) });
  }
  if (outcome.kind === 'again') {
    if (outcome.why === 'notSent') return w.notSent;
    if (outcome.why === 'notKept') return w.notKept;
    if (outcome.why === 'reauth') return words.authErrors['reauth-required'];
    return w.noAnswer;
  }
  return '';
}

function SaveAndSend({
  words,
  rotation,
  onSent,
  onRestart,
}: {
  words: Words;
  rotation: RotationTools;
  onSent: () => void;
  onRestart: () => void;
}) {
  const w = words.replaceKeys;
  const [held] = useState(() => rotation.held());
  const groups = held?.prepared.recoveryKey.split('-') ?? [];
  const [asked] = useState(() => pickGroups(Math.max(groups.length, 2)));
  const [typed, setTyped] = useState<[string, string]>(['', '']);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Landed or dropped: never sent again from here.
  const [dropped, setDropped] = useState(false);

  const show = (outcome: RotationOutcome) => {
    setBusy(false);
    if (outcome.kind === 'done') return onSent();
    if (outcome.kind !== 'again') setDropped(true);
    setProblem(outcomeText(words, outcome));
  };
  // A send this screen didn't start, as before it was closed and opened again.
  useEffect(() => {
    if (!held?.running) return;
    setBusy(true);
    void held.running.then(show, () => setBusy(false));
    // Once, for the send under way as the screen opens.
  }, []);

  if (!held)
    return (
      <View style={styles.block}>
        <Text style={styles.body}>{w.lockedBefore}</Text>
        <Button label={w.again} onPress={onRestart} />
      </View>
    );

  const submit = async () => {
    if (busy || dropped) return;
    if (!groupsTyped(groups, asked, typed)) return setProblem(w.saveMismatch);
    setBusy(true);
    setProblem(null);
    try {
      show(await rotation.send(held));
    } catch (error) {
      setBusy(false);
      setProblem(securityMessage(words, error));
    }
  };

  return (
    <View style={styles.block}>
      <Text style={styles.name}>{w.saveTitle}</Text>
      <Text style={styles.body}>{w.saveWarning}</Text>
      <View style={styles.key}>
        <Text testID="rotation-recovery-key" style={styles.keyText} selectable>
          {groups.join(' ')}
        </Text>
      </View>
      <Text style={styles.body}>{w.saveConfirm}</Text>
      {asked.map((index, i) => (
        <LabelledField
          key={index}
          testID={`rotation-group-${i}`}
          label={filled(w.saveGroup, { number: (index + 1).toLocaleString() })}
          value={typed[i]}
          onChangeText={(text) =>
            setTyped((was) => (i === 0 ? [text, was[1]] : [was[0], text]) as [string, string])
          }
          editable={!busy && !dropped}
        />
      ))}
      {problem && <Problem>{problem}</Problem>}
      <Button
        testID="rotation-send"
        label={busy ? w.replacing : w.name}
        busy={busy}
        disabled={dropped}
        onPress={() => void submit()}
      />
      {dropped && <Button testID="rotation-again" quiet label={w.again} onPress={onRestart} />}
    </View>
  );
}

function Replaced({
  words,
  password,
  onClose,
  onBrowser,
}: {
  words: Words;
  password: boolean;
  onClose: () => void;
  onBrowser: () => void;
}) {
  const w = words.replaceKeys;
  return (
    <View style={styles.block} accessibilityLiveRegion="polite">
      <Notice testID="rotation-done">{w.doneTitle}</Notice>
      <Text style={styles.body}>{w.doneDevices}</Text>
      {password && (
        // Password is under Sign-in, below on You.
        <Button testID="rotation-password" label={w.donePassword} onPress={onClose} />
      )}
      <FinishInBrowser words={words} onBrowser={onBrowser} />
    </View>
  );
}

function Toggle({
  label,
  detail,
  value,
  disabled,
  onChange,
  testID,
}: {
  label: string;
  detail?: string;
  value: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
  testID: string;
}) {
  return (
    <View style={styles.toggle}>
      <View style={styles.toggleText}>
        <Text style={styles.body}>{label}</Text>
        {detail && (
          <Text style={styles.mono} selectable>
            {detail}
          </Text>
        )}
      </View>
      <Switch
        testID={testID}
        accessibilityLabel={label}
        value={value}
        disabled={disabled}
        onValueChange={onChange}
        trackColor={{ true: colors.primary, false: colors.border }}
        {...(Platform.OS === 'android' && { thumbColor: colors.card })}
      />
    </View>
  );
}

const mono = Platform.select({ ios: 'Menlo', default: 'monospace' });

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  inside: { paddingHorizontal: space.edge, gap: space.medium },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.small },
  title: { flex: 1, color: colors.foreground, fontSize: 22, fontWeight: '700' },
  block: { gap: space.small },
  name: { fontSize: 16, fontWeight: '700', color: colors.foreground },
  body: { fontSize: 15, lineHeight: 21, color: colors.foreground },
  mono: { fontSize: 13, color: colors.muted, fontFamily: mono },
  key: { backgroundColor: colors.card, borderRadius: 12, padding: space.medium },
  keyText: { fontSize: 16, lineHeight: 24, color: colors.foreground, fontFamily: mono },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: space.small },
  toggleText: { flex: 1, gap: 2 },
});
