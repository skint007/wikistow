// Agents → Add an agent (#1266), as the web's `AddAgentDialog` for a CLI
// (protocol section 9.2): enter the code the CLI shows, compare the
// fingerprint both sides show and type one group of it back, name the
// agent and pick its folders, then approve behind a recent sign-in.
// Leaving before approving turns the enrollment down, so the CLI stops
// waiting.
import { useIsFocused, useNavigation } from '@react-navigation/native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  checkAgentName,
  checkGroup,
  enrollmentPoll,
  fingerprintGroups,
  GROUP_ORDINALS,
  listedAgents,
  lookupCodeInput,
  MAX_AGENT_NAME,
  withPick,
} from '@wikistow/client/agent-model';
import { accessOf } from '@wikistow/client/sharing-model';
import * as Clipboard from 'expo-clipboard';
import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { useHeaderHeight } from '@react-navigation/elements';
import {
  agentAccessLabel,
  agentMessage,
  approvalStepText,
  endedNote,
  enrollCommand,
  groupOrdinal,
  PartlyDone,
  partlyDoneText,
  pickPath,
  type ApprovalStep,
  type Claim,
} from '../agents';
import { shown } from '../pages';
import { space, themed } from '../theme';
import { filled } from '../words';
import { agentRead, refreshAgents, useAgentAction, useAgentTools, useCopied } from './agent-parts';
import { PickForm, type ChosenPick } from './AgentPickForm';
import { Button, Problem } from './parts';
import type { PagesTools } from './PagesTab';
import { LabelledField } from './settings-parts';
import {
  Heading,
  Line,
  SmallButton,
  Status,
  useStyles as useParts,
  useHolding,
  useHoldScreen,
  useSheet,
} from './sharing-parts';
import { useReauth } from './SignInSettings';

type Claimed = { claim: Claim; code: string };

export function AddAgentScreen() {
  const styles = useStyles();
  const parts = useParts();
  const { pages: tools, you } = useAgentTools();
  const navigation = useNavigation();
  const headerHeight = useHeaderHeight();
  const { withReauth, prompt } = useReauth(you.security);
  // The prompt is drawn only while this screen is shown: one asked for while
  // another tab is shows when the person comes back, never over that tab.
  const focused = useIsFocused();
  const { hold, whenFree } = useHoldScreen();
  const [claimed, setClaimed] = useState<Claimed | null>(null);
  const [approved, setApproved] = useState<{ name: string; warning: string | null } | null>(null);
  // Leaving before approving turns the claim down, unless the person already did.
  const pending = useRef<{ claim: Claim; done: boolean } | null>(null);
  const { ctx, library } = tools;
  useEffect(
    () => () => {
      const left = pending.current;
      if (left && !left.done) void library.agents.rejectEnrollment(ctx, left.claim).catch(() => {});
    },
    [ctx, library],
  );
  const close = () => whenFree(() => navigation.goBack());

  return (
    <KeyboardAvoidingView
      style={styles.fill}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={headerHeight}
    >
      {claimed && !approved ? (
        <View style={styles.fill} testID="agent-add-screen">
          <Compare
            tools={tools}
            {...claimed}
            withReauth={withReauth}
            hold={hold}
            onApproved={(done) => {
              if (pending.current) pending.current.done = true;
              setApproved(done);
            }}
            onRejected={() => {
              if (pending.current) pending.current.done = true;
              close();
            }}
            onClose={close}
          />
          {focused ? prompt : null}
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={parts.screen}
          keyboardShouldPersistTaps="handled"
          testID="agent-add-screen"
        >
          {approved ? (
            <Approved tools={tools} {...approved} onClose={close} />
          ) : (
            <EnterCode
              tools={tools}
              withReauth={withReauth}
              hold={hold}
              onClaim={(next) => {
                pending.current = { claim: next.claim, done: false };
                setClaimed(next);
              }}
            />
          )}
          {focused ? prompt : null}
        </ScrollView>
      )}
    </KeyboardAvoidingView>
  );
}

type Reauth = <T>(action: () => Promise<T>) => Promise<T>;

/** What starts an enrollment against this server, with a button that copies it. */
function EnrollCommand({ tools }: { tools: PagesTools }) {
  const styles = useStyles();
  const parts = useParts();
  const w = tools.words.agents;
  // The server names its own origin, as the web's `EnrollCommand` asks it.
  const origin = useQuery({
    queryKey: ['agents', 'origin'],
    queryFn: () => tools.library.links.origin(tools.ctx),
    staleTime: Number.POSITIVE_INFINITY,
  });
  const command = enrollCommand(origin.data ?? tools.server);
  const [copied, setCopied] = useCopied();
  return (
    <View style={[parts.note, styles.command]}>
      <Text selectable style={[parts.mono, styles.commandText]} testID="enroll-command">
        {command}
      </Text>
      <SmallButton
        testID="enroll-copy"
        label={copied ? w.enrollCopied : w.enrollCopy}
        onPress={() =>
          void Clipboard.setStringAsync(command).then(
            () => setCopied(true),
            () => setCopied(false),
          )
        }
      />
    </View>
  );
}

/** The code the CLI shows, claimed behind a recent sign-in. */
function EnterCode({
  tools,
  withReauth,
  hold,
  onClaim,
}: {
  tools: PagesTools;
  withReauth: Reauth;
  hold: (on: boolean) => void;
  onClaim: (claimed: Claimed) => void;
}) {
  const styles = useStyles();
  const parts = useParts();
  const w = tools.words.agents;
  const navigation = useNavigation();
  const [typed, setTyped] = useState('');
  const { busy, error, run } = useAgentAction(tools);
  useHolding(hold, busy);
  const code = lookupCodeInput(typed);
  const next = () => {
    if (!code) return;
    void run(async () => {
      const claim = await withReauth(() => tools.library.agents.claimEnrollment(tools.ctx, code));
      onClaim({ claim, code });
    });
  };
  return (
    <View style={parts.stack}>
      <Heading>{w.addTitle}</Heading>
      <Line>{w.addIntro}</Line>
      <EnrollCommand tools={tools} />
      <SmallButton
        testID="agent-add-guide"
        label={w.addGuide}
        onPress={() => (navigation as { navigate: (to: string) => void }).navigate('AgentGuide')}
      />
      <LabelledField
        testID="lookup-code"
        label={w.addCode}
        value={typed}
        onChangeText={setTyped}
        placeholder="XXXX-XXXX"
        autoCapitalize="characters"
        maxLength={32}
        editable={!busy}
        onSubmitEditing={next}
        style={[parts.mono, styles.code]}
      />
      {error && <Problem>{error}</Problem>}
      <Button
        testID="lookup-next"
        label={busy ? w.addLookingUp : w.addNext}
        busy={busy}
        disabled={!code}
        onPress={next}
      />
    </View>
  );
}

/**
 * The fingerprint to compare next to the lookup code, while the CLI's user
 * confirms theirs; the agent's name and picks; then approve, or say they
 * don't match. The CLI's yes is only the server's report, so approving
 * also takes one group of the fingerprint, picked at random, typed back.
 */
function Compare({
  tools,
  claim,
  code,
  withReauth,
  hold,
  onApproved,
  onRejected,
  onClose,
}: {
  tools: PagesTools;
  claim: Claim;
  code: string;
  withReauth: Reauth;
  hold: (on: boolean) => void;
  onApproved: (done: { name: string; warning: string | null }) => void;
  onRejected: () => void;
  onClose: () => void;
}) {
  const styles = useStyles();
  const parts = useParts();
  const { words, ctx, library } = tools;
  const w = words.agents;
  const queries = useQueryClient();
  const focused = useIsFocused();
  const readState = agentRead(tools, () => library.agents.enrollmentState(ctx, claim));
  const state = useQuery({
    queryKey: ['agents', 'enrollment', claim.enrollmentId],
    queryFn: readState,
    // Read only while the screen is shown, and afresh on coming back to it.
    enabled: focused,
    refetchInterval: (query) => enrollmentPoll(query.state.data),
    staleTime: 0,
    gcTime: 0,
  });
  const [name, setName] = useState('');
  const [picks, setPicks] = useState<ChosenPick[]>([]);
  const [merged, setMerged] = useState<{ inner: ChosenPick; outer: ChosenPick } | null>(null);
  const [addingPick, setAddingPick] = useState(false);
  const [step, setStep] = useState<ApprovalStep | null>(null);
  // Which group to ask for, fixed for this claim, so it can't be guessed ahead.
  const [asked] = useState(
    () => (crypto.getRandomValues(new Uint32Array(1))[0] ?? 0) % GROUP_ORDINALS.length,
  );
  const [typedGroup, setTypedGroup] = useState('');
  const group = checkGroup(claim.fingerprint, asked, typedGroup);
  const { busy, error, run } = useAgentAction(tools);
  useHolding(hold, busy);
  const [sheetElement, sheet] = useSheet(words);
  const trimmed = name.trim();
  const check = checkAgentName(trimmed, listedAgents(ctx.contacts.book.payloads.shared));
  const cliSaidYes = state.data === 'cli-confirmed';
  const ended = endedNote(w, state.data);
  const ordinal = groupOrdinal(w, asked);
  const until = claim.deadline.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });

  const approve = () =>
    void run(async () => {
      try {
        await withReauth(async () => {
          const { agentId, failed, cause } = await library.agents.approveWithPicks(
            ctx,
            {
              claim,
              comparedFingerprint: claim.fingerprint,
              name: trimmed,
              renameRevoked:
                check.kind === 'revoked'
                  ? { agentId: check.agentId as typeof claim.agent.id, name: check.rename }
                  : null,
              picks,
            },
            { onStep: setStep },
          );
          if (failed.length > 0)
            throw new PartlyDone(partlyDoneText(words, cause, library.sharing), agentId, failed);
        });
        onApproved({ name: trimmed, warning: null });
      } catch (caught) {
        if (!(caught instanceof PartlyDone)) throw caught;
        onApproved({ name: trimmed, warning: caught.message });
      } finally {
        setStep(null);
        await refreshAgents(
          queries,
          tools,
          picks.map((pick) => pick.spaceId),
        );
      }
    });
  const reject = () =>
    void run(async () => {
      await library.agents.rejectEnrollment(ctx, claim);
      onRejected();
    });
  const stepText = approvalStepText(
    w,
    step,
    picks.map((pick) => ({ ...pick, path: pick.path.map(shown) })),
  );

  // The fingerprint stays in view above the rest, which scrolls under it, so
  // it is on screen whenever Approve is (protocol section 9.2, step 5).
  return (
    <View style={styles.fill}>
      <View style={[parts.stack, styles.fixedTop]}>
        <View
          style={[parts.note, styles.fingerprint]}
          accessible
          accessibilityLabel={filled(w.fingerprint, { value: claim.fingerprint })}
          testID="enrollment-fingerprint"
        >
          {fingerprintGroups(claim.fingerprint).map((part, index) => (
            // Each group on one line, and the text grows only so far, so the
            // fixed fingerprint never takes the screen at the largest text.
            <Text
              key={index}
              style={styles.group}
              numberOfLines={1}
              adjustsFontSizeToFit
              maxFontSizeMultiplier={1.5}
            >
              {part}
            </Text>
          ))}
        </View>
      </View>
      <ScrollView
        style={styles.fill}
        contentContainerStyle={[parts.stack, styles.scrolled]}
        keyboardShouldPersistTaps="handled"
      >
        <Heading>{w.compareTitle}</Heading>
        <Status testID="enrollment-state">
          {ended ??
            (state.error
              ? filled(w.compareCheckFailed, {
                  error: agentMessage(words, state.error, library.sharing),
                })
              : cliSaidYes
                ? w.compareCliYes
                : w.compareWaiting)}
        </Status>
        <Line muted>{filled(w.compareDescription, { until })}</Line>
        <Line muted>{filled(w.compareForCode, { code })}</Line>
        {!ended && (
          <LabelledField
            testID="fingerprint-group"
            label={filled(w.compareTypeGroup, { ordinal })}
            value={typedGroup}
            onChangeText={setTypedGroup}
            maxLength={9}
            editable={!busy}
            problem={group === 'mismatch' ? filled(w.compareGroupMismatch, { ordinal }) : null}
            style={[parts.mono, styles.code]}
          />
        )}
        {!ended && group !== 'mismatch' && <Line muted>{w.compareGroupNote}</Line>}
        {!ended && (
          <>
            <LabelledField
              testID="agent-name"
              label={w.addName}
              value={name}
              onChangeText={setName}
              maxLength={MAX_AGENT_NAME}
              placeholder={w.addPlaceholder}
              autoCapitalize="sentences"
              editable={!busy}
              problem={trimmed && check.kind === 'taken' ? w.addTaken : null}
            />
            {trimmed && check.kind === 'revoked' && (
              <Line muted>{filled(w.addRevokedName, { name: shown(check.rename) })}</Line>
            )}
            <Text style={[parts.line, parts.bold]}>{w.addReach}</Text>
            {picks.length === 0 ? (
              <Line muted>{w.addNoPicks}</Line>
            ) : (
              picks.map((pick) => {
                const label = shown(pickPath(w, pick));
                return (
                  <View
                    key={`${pick.spaceId}:${pick.folderId ?? ''}`}
                    style={[parts.row, styles.pick]}
                    testID={`agent-chosen-${pick.folderId ?? pick.spaceId}`}
                  >
                    <View style={parts.rowText}>
                      <Text style={parts.name}>
                        {label}
                        {pick.newShare ? (
                          <Text style={parts.muted}>{` ${w.addBecomesShare}`}</Text>
                        ) : null}
                      </Text>
                      <Text style={parts.muted}>{agentAccessLabel(w, accessOf(pick))}</Text>
                    </View>
                    <SmallButton
                      testID={`agent-chosen-remove-${pick.folderId ?? pick.spaceId}`}
                      label={words.sharing.remove}
                      accessibilityLabel={filled(w.addRemove, { label })}
                      disabled={busy}
                      onPress={() => {
                        setPicks((all) => all.filter((p) => p !== pick));
                        setMerged(null);
                      }}
                    />
                  </View>
                );
              })
            )}
            {merged && (
              <Status>
                {filled(w.addMerged, {
                  inner: shown(pickPath(w, merged.inner)),
                  outer: shown(pickPath(w, merged.outer)),
                  access: agentAccessLabel(w, accessOf(merged.outer)),
                })}
              </Status>
            )}
            {addingPick ? (
              <View style={parts.stack}>
                <PickForm
                  tools={tools}
                  sheet={sheet}
                  disabled={busy}
                  onPick={(pick) => {
                    const next = withPick(picks, pick);
                    setPicks(next.picks);
                    setMerged(next.merged);
                    setAddingPick(false);
                  }}
                />
                <SmallButton
                  testID="agent-pick-cancel"
                  label={words.edit.cancel}
                  onPress={() => setAddingPick(false)}
                />
              </View>
            ) : (
              <SmallButton
                testID="agent-add-folder"
                label={w.cardAddFolder}
                disabled={busy}
                onPress={() => setAddingPick(true)}
              />
            )}
            <Line muted>{w.addNever}</Line>
          </>
        )}
        {stepText && <Status>{stepText}</Status>}
        {error && <Problem>{error}</Problem>}
        {!ended && (
          <Button
            testID="agent-approve"
            label={w.compareApprove}
            busy={busy && step !== null}
            disabled={
              busy || !cliSaidYes || group !== 'match' || !trimmed || check.kind === 'taken'
            }
            onPress={approve}
          />
        )}
        <Button
          testID={ended ? 'agent-close' : 'agent-no-match'}
          quiet
          label={ended ? words.agents.revokeDone : w.compareNoMatch}
          disabled={busy}
          onPress={ended ? onClose : reject}
        />
      </ScrollView>
      {sheetElement}
    </View>
  );
}

function Approved({
  tools,
  name,
  warning,
  onClose,
}: {
  tools: PagesTools;
  name: string;
  warning: string | null;
  onClose: () => void;
}) {
  const parts = useParts();
  const w = tools.words.agents;
  return (
    <View style={parts.stack} testID="agent-approved">
      <Heading>{filled(w.approvedTitle, { name: shown(name) })}</Heading>
      <Line>{w.approvedCli}</Line>
      {warning && <Problem>{warning}</Problem>}
      <Button testID="agent-approved-done" label={w.revokeDone} onPress={onClose} />
    </View>
  );
}

const useStyles = themed((colors) => ({
  fill: { flex: 1 },
  command: { flexDirection: 'row', alignItems: 'center', gap: space.small },
  // A long server address wraps, leaving Copy room beside it.
  commandText: { flex: 1 },
  // The compare step: the fingerprint stays above; everything else scrolls under it.
  fixedTop: {
    paddingHorizontal: space.medium,
    paddingTop: space.medium,
    paddingBottom: space.small,
  },
  scrolled: { paddingHorizontal: space.medium, paddingVertical: space.small },
  code: { fontSize: 20, letterSpacing: 2 },
  fingerprint: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    columnGap: space.medium,
    rowGap: space.small,
  },
  group: {
    width: '16%',
    minWidth: 52,
    textAlign: 'center',
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 18,
    fontWeight: '700',
    color: colors.foreground,
  },
  pick: { paddingHorizontal: 0 },
}));
