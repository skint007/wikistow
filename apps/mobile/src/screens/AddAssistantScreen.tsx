// Add a chat assistant (#1274), from the assistant's screen, as the web's
// `AddAgentDialog` does with `inApp` (protocol section 9.2, local
// approval): the same enrollment as a CLI's, with both sides on this phone
// (`beginLocalEnrollment`), so there is no code to type and no fingerprint
// to compare. The person names it and picks its folders, then it is made
// behind a recent sign-in. If approving fails, the enrollment is turned
// down, and an agent the server made anyway is revoked; a failure after
// it, before its keys are kept, revokes it too. If the phone locks or the app
// closes meanwhile, the next unlock takes it back (`PendingOwnerWork`,
// #1419). Done starts a chat with it.
import { useIsFocused, useNavigation } from '@react-navigation/native';
import { useHeaderHeight } from '@react-navigation/elements';
import { useQueryClient } from '@tanstack/react-query';
import {
  checkAgentName,
  listedAgents,
  MAX_AGENT_NAME,
  withPick,
} from '@wikistow/client/agent-model';
import { accessOf } from '@wikistow/client/sharing-model';
import type { IdentityId } from '@wikistow/contracts';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import {
  agentAccessLabel,
  approvalStepText,
  PartlyDone,
  partlyDoneText,
  pickPath,
  type ApprovalStep,
} from '../agents';
import { assistantStore } from '../assistant';
import { shown } from '../pages';
import { filled } from '../words';
import { refreshAgents, useAgentAction, useAgentTools } from './agent-parts';
import { PickForm, type ChosenPick } from './AgentPickForm';
import { startChat } from './AssistantScreen';
import { Button, Problem } from './parts';
import { LabelledField } from './settings-parts';
import {
  Heading,
  Line,
  SmallButton,
  Status,
  useHolding,
  useHoldScreen,
  useSheet,
  useStyles as useParts,
} from './sharing-parts';
import { useReauth } from './SignInSettings';

export function AddAssistantScreen() {
  const parts = useParts();
  const { pages: tools, you } = useAgentTools();
  const navigation = useNavigation();
  const headerHeight = useHeaderHeight();
  const queries = useQueryClient();
  const { withReauth, prompt } = useReauth(you.security);
  // The prompt is drawn only while this screen is shown.
  const focused = useIsFocused();
  const { hold, whenFree } = useHoldScreen();
  const { ctx, library, words } = tools;
  const w = words.agents;
  const wa = words.assistant;
  const [name, setName] = useState('');
  const [picks, setPicks] = useState<ChosenPick[]>([]);
  const [merged, setMerged] = useState<{ inner: ChosenPick; outer: ChosenPick } | null>(null);
  const [addingPick, setAddingPick] = useState(false);
  const [step, setStep] = useState<ApprovalStep | null>(null);
  const [approved, setApproved] = useState<{
    name: string;
    warning: string | null;
    agentId: IdentityId;
  } | null>(null);
  const { busy, error, run } = useAgentAction(tools);
  useHolding(hold, busy);
  const [sheetElement, sheet] = useSheet(words);
  const trimmed = name.trim();
  const check = checkAgentName(trimmed, listedAgents(ctx.contacts.book.payloads.shared));

  const create = () =>
    void run(async () => {
      try {
        await withReauth(async () => {
          setStep({ kind: 'approving' });
          const lib = library.assistant;
          const enrollment = await lib.beginLocalEnrollment(ctx);
          const { claim } = enrollment;
          let warning: string | null = null;
          try {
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
                inApp: true,
              },
              { onStep: setStep },
            );
            if (failed.length > 0)
              throw new PartlyDone(partlyDoneText(words, cause, library.sharing), agentId, failed);
          } catch (caught) {
            if (!(caught instanceof PartlyDone)) {
              await lib.abandonLocalEnrollment(ctx, enrollment).catch(() => {});
              throw caught;
            }
            warning = caught.message;
          }
          await lib.finishLocalEnrollment(ctx, enrollment);
          setApproved({ name: trimmed, warning, agentId: claim.agent.id });
        });
      } finally {
        setStep(null);
        await refreshAgents(
          queries,
          tools,
          picks.map((pick) => pick.spaceId),
        );
      }
    });

  // Once the person has read how it went, talk to the new one, as the web does.
  const done = () =>
    whenFree(() => {
      const agent = approved
        ? library.assistant
            .listAppAgents(ctx.contacts.book.payloads)
            .find((each) => each.agentId === approved.agentId)
        : undefined;
      if (agent) {
        const { chat, ended } = startChat(tools, agent, queries);
        assistantStore.start(ctx, chat, ended);
      }
      navigation.goBack();
    });

  const stepText = approvalStepText(
    w,
    step,
    picks.map((pick) => ({ ...pick, path: pick.path.map(shown) })),
  );

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={headerHeight}
    >
      <ScrollView
        contentContainerStyle={parts.screen}
        keyboardShouldPersistTaps="handled"
        testID="assistant-add-screen"
      >
        {approved ? (
          <View style={parts.stack} testID="assistant-approved">
            <Heading>{filled(w.approvedTitle, { name: shown(approved.name) })}</Heading>
            <Line>{wa.approvedInApp}</Line>
            {approved.warning && <Problem>{approved.warning}</Problem>}
            <Button testID="assistant-approved-done" label={w.revokeDone} onPress={done} />
          </View>
        ) : (
          <View style={parts.stack}>
            <Heading>{wa.inAppTitle}</Heading>
            <Line muted>{wa.inAppDescription}</Line>
            <LabelledField
              testID="assistant-name"
              label={w.addName}
              value={name}
              onChangeText={setName}
              maxLength={MAX_AGENT_NAME}
              placeholder={wa.inAppPlaceholder}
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
                    style={parts.row}
                    testID={`assistant-chosen-${pick.folderId ?? pick.spaceId}`}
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
                <SmallButton label={words.edit.cancel} onPress={() => setAddingPick(false)} />
              </View>
            ) : (
              <SmallButton
                testID="assistant-add-folder"
                label={w.cardAddFolder}
                disabled={busy}
                onPress={() => setAddingPick(true)}
              />
            )}
            <Line muted>{w.addNever}</Line>
            {stepText && <Status>{stepText}</Status>}
            {error && <Problem>{error}</Problem>}
            <Button
              testID="assistant-create"
              label={wa.inAppAdd}
              busy={busy && step !== null}
              disabled={busy || !trimmed || check.kind === 'taken'}
              onPress={create}
            />
          </View>
        )}
        {focused ? prompt : null}
      </ScrollView>
      {sheetElement}
    </KeyboardAvoidingView>
  );
}
