// The workshop's people (#1272, part 2), as the web's (`packages/ui/src/
// workshop/drafts.tsx`, `share-draft.tsx`, `proposals.tsx`, and Publish in
// `workshop-preview.tsx`): sharing a draft, drafts shared with the person,
// proposing a copy back to its plugin's owner, reviewing proposals for the
// person's plugins, and publishing a version to the library. Drafts are
// plain text on the server, so sharing one seals no key to anyone.
import type {
  NativeStackNavigationProp,
  NativeStackScreenProps,
} from '@react-navigation/native-stack';
import { useNavigation } from '@react-navigation/native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@wikistow/client/api';
import { libraryRequest, platformWarnings } from '@wikistow/client/plugin-manage';
import type { Version, WorkshopModel, WorkshopState } from '@wikistow/client/workshop';
import {
  agoOf,
  draftToReplace,
  notOnServer,
  proposeOffer,
  startDraft,
  type DraftStart,
} from '@wikistow/client/workshop-drafts';
import { pluginDraftRoutes, pluginProposalRoutes, type pluginRoutes } from '@wikistow/contracts';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  approvalsOf,
  install,
  libraryOptions,
  onlyMeOptions,
  PLUGINS_KEY,
  workIn,
} from '../plugin-settings';
import { named } from '../sharing';
import { space } from '../theme';
import { filled, useShownLanguage } from '../words';
import type { WorkshopText } from '../workshop';
import { LineDiff } from './AssistantScreen';
import type { PagesTools } from './PagesTab';
import { Button, Problem } from './parts';
import { ApprovalSheet } from './plugin-parts';
import {
  Heading,
  Line,
  Note,
  PersonFinder,
  SmallButton,
  Status,
  useSheet,
  useStyles as useParts,
} from './sharing-parts';
import { useConfirm } from './WaitingChanges';
import { afresh, DRAFTS_KEY, signedIn, workshopMessage } from './workshop-parts';
import type { YouParams } from './YouTab';

type Screen<R extends keyof YouParams> = NativeStackScreenProps<YouParams, R> & {
  tools: PagesTools;
};
type DraftSummary = pluginDraftRoutes.DraftSummary;

/** What proposals' queries are kept under, as the web's `PROPOSALS_KEY`. */
const PROPOSALS_KEY = ['plugin-proposals'];
const SHARED_KEY = [...DRAFTS_KEY, 'shared'];
const sharesKey = (draftId: string) => [...DRAFTS_KEY, 'shares', draftId];

/** When something was sent, as a list says it: "just now", "5 min ago", "on 3 Dec 2026". */
function whenText(w: WorkshopText, iso: string, language: string) {
  const ago = agoOf(iso);
  if (ago.kind === 'justNow') return w.whenJustNow;
  if (ago.kind === 'on')
    return filled(w.whenOn, { date: new Date(ago.iso).toLocaleDateString(language) });
  const text = { minutes: w.whenMinutes, hours: w.whenHours, days: w.whenDays }[ago.kind];
  return filled(text, { count: String(ago.count) });
}

/** Whether the component is still drawn. */
function useMounted() {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}

/**
 * Make a draft and open it in the workshop, as the web's `useNewDraft`:
 * with 10 drafts already, the person is asked first whether to delete the
 * one changed longest ago, named, which the server deletes with the new one
 * made. `start` answers true once the workshop opens.
 */
export function useStartDraft(tools: PagesTools, open: (draft: DraftSummary) => void) {
  const queries = useQueryClient();
  const { words } = tools;
  const w = words.workshop;
  const [confirm, ask] = useConfirm(words);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useMounted();
  const start = async (from: DraftStart): Promise<boolean> => {
    setError(null);
    setBusy(true);
    try {
      const listed = await queries.fetchQuery({
        queryKey: DRAFTS_KEY,
        queryFn: () =>
          signedIn(
            tools,
            async () => (await tools.ctx.api.call(pluginDraftRoutes.listDrafts)).drafts,
          ),
        staleTime: 0,
      });
      const oldest = draftToReplace(listed);
      if (
        oldest &&
        !(await ask(
          w.draftsFullTitle,
          filled(w.draftsFullNote, {
            count: String(pluginDraftRoutes.MAX_DRAFTS),
            name: named(oldest.name),
          }),
          w.draftsDeleteAndStart,
          w.draftsCancel,
        ))
      )
        return false;
      const draft = await signedIn(tools, () => startDraft(tools.ctx.api, from, oldest?.id));
      if (mounted.current) open(draft);
      return true;
    } catch (failure) {
      if (mounted.current) setError(workshopMessage(words, failure));
      return false;
    } finally {
      if (mounted.current) setBusy(false);
      await afresh(queries, DRAFTS_KEY);
      // The list only: the review's own query would answer not-found while it closes.
      if ('proposal' in from) await afresh(queries, PROPOSALS_KEY, true);
    }
  };
  return { start, busy, error, clear: () => setError(null), confirm };
}

/**
 * Drafts other people shared with the person (#315), each with whose it
 * is, how long ago it changed, **Open** and **Leave**, as the web's
 * `SharedDraftsList`. Nothing shows without any, or on a server without them.
 */
export function SharedDraftsList({ tools }: { tools: PagesTools }) {
  const parts = useParts();
  const queries = useQueryClient();
  const navigation = useNavigation<NativeStackNavigationProp<YouParams>>();
  const language = useShownLanguage();
  const { words } = tools;
  const w = words.workshop;
  const shared = useQuery({
    queryKey: SHARED_KEY,
    // Read afresh on every screen, as the web reads it on every mount.
    staleTime: 0,
    queryFn: () =>
      signedIn(
        tools,
        async () => (await tools.ctx.api.call(pluginDraftRoutes.listSharedDrafts)).drafts,
      ),
    // A server from before shared drafts answers 404: there are none.
    retry: false,
  });
  const [confirm, ask] = useConfirm(words);
  const [error, setError] = useState<string | null>(null);
  if (!shared.data || shared.data.length === 0) return null;
  const leave = async (draft: DraftSummary) => {
    setError(null);
    const agreed = await ask(
      w.leaveTitle,
      filled(w.leaveNote, { name: named(draft.name) }),
      w.leave,
      w.draftsCancel,
    );
    if (!agreed) return;
    try {
      await signedIn(tools, () =>
        tools.ctx.api.call(pluginDraftRoutes.unshareDraft, {
          params: { draftId: draft.id, identityId: tools.ctx.identity.public.id },
        }),
      );
    } catch (failure) {
      setError(workshopMessage(words, failure));
    }
    await afresh(queries, SHARED_KEY);
  };
  return (
    <View style={parts.stack} testID="workshop-shared">
      <Heading>{w.sharedTitle}</Heading>
      {error ? <Problem>{error}</Problem> : null}
      {shared.data.map(({ draft, owner }) => (
        <View key={draft.id} style={parts.row} testID={`workshop-shared-${draft.id}`}>
          <View style={styles.grow}>
            <Line bold>{named(draft.name)}</Line>
            <Line muted>
              {filled(w.sharedBy, {
                name: named(owner.name),
                changed: changedLine(w, draft.updatedAt, language),
              })}
            </Line>
          </View>
          <SmallButton
            testID={`workshop-shared-open-${draft.id}`}
            label={w.draftsOpen}
            onPress={() =>
              navigation.navigate('WorkshopDraft', {
                draftId: draft.id,
                name: draft.name,
                sharedBy: owner.name,
              })
            }
          />
          <SmallButton
            testID={`workshop-leave-${draft.id}`}
            label={w.leave}
            warn
            onPress={() => void leave(draft)}
          />
        </View>
      ))}
      {confirm}
    </View>
  );
}

/** "Changed 5 min ago", as the drafts list says it. */
function changedLine(w: WorkshopText, iso: string, language: string) {
  const ago = agoOf(iso);
  if (ago.kind === 'justNow') return w.changedJustNow;
  if (ago.kind === 'on')
    return filled(w.changedOn, { date: new Date(ago.iso).toLocaleDateString(language) });
  const text = { minutes: w.changedMinutes, hours: w.changedHours, days: w.changedDays }[ago.kind];
  return filled(text, { count: String(ago.count) });
}

/**
 * **Share…** for one of the person's own drafts, as the web's `ShareDraft`:
 * whom it's shared with, each with **Remove**, and the people finder to add
 * someone. Nothing is sealed to them, so a changed key needs no review.
 */
export function WorkshopShareScreen({ tools, route, navigation }: Screen<'WorkshopShare'>) {
  const parts = useParts();
  const queries = useQueryClient();
  const { draftId, name } = route.params;
  const { words } = tools;
  const w = words.workshop;
  const [sheet, choose] = useSheet(words);
  const people = useQuery({
    queryKey: sharesKey(draftId),
    // Read afresh on every screen, as the web reads it on every mount.
    staleTime: 0,
    queryFn: () =>
      signedIn(
        tools,
        async () =>
          (await tools.ctx.api.call(pluginDraftRoutes.getDraftShares, { params: { draftId } }))
            .people,
      ),
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useMounted();
  useEffect(() => {
    navigation.setOptions({ title: filled(w.shareTitle, { name: named(name) }) });
  }, [navigation, w, name]);
  const change = async (send: () => Promise<unknown>) => {
    setError(null);
    setBusy(true);
    try {
      await signedIn(tools, send);
    } catch (failure) {
      if (mounted.current) setError(workshopMessage(words, failure));
    } finally {
      if (mounted.current) setBusy(false);
      await afresh(queries, sharesKey(draftId));
    }
  };
  // A server from before shared drafts has no route for them: it answers 404 for a draft listed here.
  const old = notOnServer(people.error);
  const shown =
    error ?? (old ? w.shareOldServer : people.error ? workshopMessage(words, people.error) : null);
  return (
    <ScrollView
      contentContainerStyle={parts.screen}
      keyboardShouldPersistTaps="handled"
      testID="workshop-share"
    >
      <Line>{w.shareNote}</Line>
      {!old && (
        <PersonFinder
          tools={tools}
          withAccess={false}
          submitLabel={w.shareShare}
          // Nothing is sealed to them, so a changed key needs no review.
          review={() => Promise.resolve('confirmed')}
          exclude={(person) =>
            people.data?.some((shared) => shared.identityId === person.id) ? w.shareAlready : null
          }
          onFound={({ person }) =>
            void change(() =>
              tools.ctx.api.call(pluginDraftRoutes.shareDraft, {
                params: { draftId },
                body: { identityId: person.id },
              }),
            )
          }
          sheet={choose}
        />
      )}
      {shown ? <Problem>{shown}</Problem> : null}
      {people.data && people.data.length > 0 && (
        <View style={parts.stack} accessibilityLabel={w.shareWith}>
          <Heading>{w.shareWith}</Heading>
          {people.data.map((person) => (
            <View key={person.identityId} style={parts.row}>
              <View style={styles.grow}>
                <Line>{named(person.name)}</Line>
              </View>
              <SmallButton
                testID={`workshop-unshare-${person.identityId}`}
                label={w.shareRemove}
                disabled={busy}
                onPress={() =>
                  void change(() =>
                    tools.ctx.api.call(pluginDraftRoutes.unshareDraft, {
                      params: { draftId, identityId: person.identityId },
                    }),
                  )
                }
              />
            </View>
          ))}
        </View>
      )}
      {people.data?.length === 0 && <Line muted>{w.shareNone}</Line>}
      {sheet}
    </ScrollView>
  );
}

/**
 * Proposals for the person's plugins (#315), each with **Review**, as the
 * web's `ProposalsList`. Nothing shows without any, or on a server without them.
 */
export function ProposalsList({ tools }: { tools: PagesTools }) {
  const parts = useParts();
  const navigation = useNavigation<NativeStackNavigationProp<YouParams>>();
  const language = useShownLanguage();
  const w = tools.words.workshop;
  const proposals = useQuery({
    queryKey: PROPOSALS_KEY,
    // Read afresh on every screen, as the web reads it on every mount.
    staleTime: 0,
    queryFn: () =>
      signedIn(
        tools,
        async () => (await tools.ctx.api.call(pluginProposalRoutes.listProposals)).proposals,
      ),
    retry: false,
  });
  if (!proposals.data || proposals.data.length === 0) return null;
  return (
    <View style={parts.stack} testID="workshop-proposals">
      <Heading>{w.proposalsTitle}</Heading>
      {proposals.data.map((proposal) => (
        <View key={proposal.id} style={parts.row} testID={`workshop-proposal-${proposal.id}`}>
          <View style={styles.grow}>
            <Line bold>{named(proposal.name)}</Line>
            <Line muted>
              {filled(w.proposalsFrom, {
                name: named(proposal.from.name),
                when: whenText(w, proposal.createdAt, language),
              })}
            </Line>
          </View>
          <SmallButton
            testID={`workshop-review-${proposal.id}`}
            label={w.proposalsReview}
            onPress={() =>
              navigation.navigate('WorkshopReview', {
                proposalId: proposal.id,
                name: proposal.name,
                from: proposal.from.name,
                pluginId: proposal.pluginId,
              })
            }
          />
        </View>
      ))}
    </View>
  );
}

/**
 * One proposal, as the web's `Review`: what changed by file against the
 * version it started from, and **Decline** or **Open as a draft**, which
 * opens the workshop on it as the person's own draft, asking first at 10.
 */
export function WorkshopReviewScreen({ tools, route, navigation }: Screen<'WorkshopReview'>) {
  const parts = useParts();
  const queries = useQueryClient();
  const { proposalId, name, from, pluginId } = route.params;
  const { words } = tools;
  const w = words.workshop;
  const proposal = useQuery({
    queryKey: [...PROPOSALS_KEY, 'one', proposalId],
    // Read afresh on every screen, as the web reads it on every mount.
    staleTime: 0,
    queryFn: () =>
      signedIn(tools, () =>
        tools.ctx.api.call(pluginProposalRoutes.getProposal, {
          params: { proposalId: proposalId as never },
        }),
      ),
    retry: false,
  });
  const newDraft = useStartDraft(tools, (draft) =>
    navigation.replace('WorkshopDraft', { draftId: draft.id, name: draft.name }),
  );
  const [declining, setDeclining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useMounted();
  useEffect(() => {
    navigation.setOptions({
      title: filled(w.reviewTitle, { plugin: named(name), name: named(from) }),
    });
  }, [navigation, w, name, from]);
  const busy = declining || newDraft.busy;
  const decline = async () => {
    setError(null);
    newDraft.clear();
    setDeclining(true);
    try {
      await signedIn(tools, () =>
        tools.ctx.api.call(pluginProposalRoutes.declineProposal, {
          params: { proposalId: proposalId as never },
        }),
      );
      if (mounted.current) navigation.goBack();
    } catch (failure) {
      if (mounted.current) setError(workshopMessage(words, failure));
    } finally {
      if (mounted.current) setDeclining(false);
      await afresh(queries, PROPOSALS_KEY, true);
    }
  };
  const data = proposal.data;
  const shown =
    newDraft.error ?? error ?? (proposal.error ? workshopMessage(words, proposal.error) : null);
  return (
    <ScrollView contentContainerStyle={parts.screen} testID="workshop-review">
      <Line>{filled(w.reviewNote, { plugin: pluginId })}</Line>
      {data && (
        <>
          <Line muted>
            {
              { newest: w.reviewBaseNewest, older: w.reviewBaseOlder, gone: w.reviewBaseGone }[
                data.base
              ]
            }
          </Line>
          {data.changes.length === 0 ? (
            <Line>{w.reviewNoChanges}</Line>
          ) : (
            <View style={parts.stack} accessibilityLabel={w.reviewChanged}>
              {data.changes.map((change) => (
                <FileChange
                  key={change.path}
                  tools={tools}
                  change={change}
                  open={data.changes.length <= 3}
                />
              ))}
            </View>
          )}
        </>
      )}
      {shown ? <Problem>{shown}</Problem> : null}
      <View style={parts.buttons}>
        <Button
          testID="workshop-decline"
          quiet
          label={w.reviewDecline}
          busy={declining}
          disabled={busy}
          onPress={() => void decline()}
        />
        <Button
          testID="workshop-open-proposal"
          label={w.reviewOpen}
          busy={newDraft.busy}
          disabled={busy || !data}
          onPress={() => {
            setError(null);
            void newDraft.start({ proposal: proposalId });
          }}
        />
      </View>
      {newDraft.confirm}
    </ScrollView>
  );
}

/** One file's change: a line diff of its text, its text whole, or a font or image's note. */
function FileChange({
  tools,
  change,
  open: openAtFirst,
}: {
  tools: PagesTools;
  change: pluginProposalRoutes.ProposalChange;
  open: boolean;
}) {
  const parts = useParts();
  const w = tools.words.workshop;
  const [open, setOpen] = useState(openAtFirst);
  const { before, after } = change;
  const label = { added: w.reviewAdded, changed: w.reviewChangedFile, removed: w.reviewRemoved }[
    change.change
  ];
  const text = after ?? before;
  return (
    <View style={parts.stack} testID={`workshop-change-${change.path}`}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
      >
        <Text style={parts.line}>
          <Text style={parts.mono}>{change.path}</Text> <Text style={parts.small}>{label}</Text>
        </Text>
      </Pressable>
      {open &&
        (before !== null && after !== null ? (
          <LineDiff tools={tools} before={before} after={after} />
        ) : text !== null ? (
          <ScrollView style={[parts.note, styles.box]} nestedScrollEnabled>
            <Text style={parts.mono} selectable>
              {text}
            </Text>
          </ScrollView>
        ) : (
          <Line muted>{w.reviewBinary}</Line>
        ))}
    </View>
  );
}

/**
 * **Propose to *owner*…** on a copy of someone else's plugin, as the web's
 * `Propose`: its files go to the plugin's owner, under its ID again, for
 * them to open and publish or decline.
 */
export function Propose({
  tools,
  workshop,
  state,
}: {
  tools: PagesTools;
  workshop: WorkshopModel;
  state: WorkshopState;
}) {
  const parts = useParts();
  const queries = useQueryClient();
  const language = useShownLanguage();
  const { words } = tools;
  const w = words.workshop;
  const key = [...PROPOSALS_KEY, 'draft', workshop.draftId];
  const asked = state.copy !== null && workshop.sharedBy === null;
  const answer = useQuery({
    queryKey: key,
    // Read afresh on every screen, as the web reads it on every mount.
    staleTime: 0,
    queryFn: () =>
      signedIn(tools, () =>
        tools.ctx.api.call(pluginProposalRoutes.getDraftProposal, {
          params: { draftId: workshop.draftId as never },
        }),
      ),
    // A server from before proposals answers 404: there's nothing to offer.
    retry: false,
    enabled: asked,
  });
  const [confirm, ask] = useConfirm(words);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const offer = proposeOffer(
    { copy: state.copy, sharedBy: workshop.sharedBy, phase: state.phase },
    answer.data,
  );
  if (!offer) return null;
  const values = { plugin: offer.from, name: named(offer.to) };
  const propose = async () => {
    setError(null);
    const agreed = await ask(
      filled(w.proposeTitle, values),
      filled(w.proposeNote, values),
      w.propose,
      w.proposeCancel,
    );
    if (!agreed) return;
    setBusy(true);
    try {
      await signedIn(tools, () =>
        tools.ctx.api.call(pluginProposalRoutes.proposeDraft, {
          params: { draftId: workshop.draftId as never },
          body: {},
        }),
      );
    } catch (failure) {
      setError(workshopMessage(words, failure));
    } finally {
      setBusy(false);
      await afresh(queries, key);
    }
  };
  return (
    <View style={parts.stack} testID="workshop-propose">
      <Line>
        {offer.sent
          ? filled(w.proposeSent, {
              ...values,
              when: whenText(w, offer.sent.createdAt, language),
            })
          : filled(w.proposeCopy, values)}
      </Line>
      {error ? <Problem>{error}</Problem> : null}
      <View style={parts.buttons}>
        <SmallButton
          testID="workshop-propose-button"
          label={offer.sent ? w.proposeAgain : filled(w.proposeTo, values)}
          disabled={busy}
          onPress={() => void propose()}
        />
      </View>
      {confirm}
    </View>
  );
}

/**
 * **Publish…** for the version in the preview, as the web's `Publish`: the
 * approval sheet for it, with Shared or Only me, then the upload, after
 * any upload this workshop is sending, which installs it for the person
 * on all their devices. Only the draft's owner publishes it.
 */
export function Publish({
  tools,
  workshop,
  version: running,
}: {
  tools: PagesTools;
  workshop: WorkshopModel;
  /** The version in the preview now: what Publish… offers. */
  version: Version;
}) {
  const parts = useParts();
  const queries = useQueryClient();
  const { words, ctx } = tools;
  const w = words.workshop;
  const library = useQuery({ ...libraryOptions(ctx), retry: false });
  const onlyMe = useQuery({ ...onlyMeOptions(ctx), retry: false });
  // The session's one change to plugins at a time, as every plugin screen's (`PluginWork`).
  const work = workIn(ctx);
  const changing = useSyncExternalStore(work.subscribe, work.busy);
  // The version the person chose to publish, as it was when they pressed
  // Publish…: the sheet and its confirmation stay on it, whatever the
  // assistant previews meanwhile.
  const [asked, setAsked] = useState<Version | null>(null);
  const asking = asked !== null;
  const setAsking = (on: false) => on || setAsked(null);
  const version = asked ?? running;
  const [choice, setChoice] = useState<pluginRoutes.PluginVisibility | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; failed: boolean } | null>(null);
  const mounted = useMounted();
  const manifest = version.plugin?.manifest;
  if (!manifest || version.hash === null) return null;
  const hash = version.hash;
  // As the web's `ConfirmUpload`: Shared until the server says, as on one
  // without the route (from before ADR 0004). What it has is checked again
  // as the upload goes (`uploadVersion`).
  const visibility = choice ?? (onlyMe.data?.has(manifest.id) ? 'private' : 'shared');
  const approved = approvalsOf(ctx).find((each) => each.id === manifest.id);
  const installed = library.data
    ?.find((plugin) => plugin.id === manifest.id)
    ?.versions.find((each) => each.hash === approved?.hash)?.manifest;
  const request = libraryRequest(
    { manifest, hash },
    installed && approved?.hash !== hash ? installed : null,
  );
  // Where its devices contradict its code, as the web's upload warns (`platformWarnings`).
  const warnings = (() => {
    try {
      const { files } = workshop.versionFiles(version.version);
      return platformWarnings(manifest, new Map(files.map(({ path, data }) => [path, data])));
    } catch {
      return [];
    }
  })();
  const publish = async () => {
    setBusy(true);
    setNotice(null);
    const ran = await work.run('publish', async () => {
      try {
        const { uploadVersion, OtherFiles, OtherVisibility } =
          await import('@wikistow/client/workshop');
        const { files } = workshop.versionFiles(version.version);
        try {
          await workshop.oneLargeUpload(() =>
            signedIn(tools, () =>
              uploadVersion(
                ctx.api,
                { pluginId: manifest.id, files, hash },
                { visibility, chosen: choice !== null },
              ),
            ),
          );
        } catch (error) {
          if (error instanceof OtherFiles) throw new Error(w.otherFiles);
          if (error instanceof OtherVisibility) {
            const who = error.visibility === 'private' ? w.onlyMe : w.shared;
            throw new Error(filled(w.otherVisibility, { who }));
          }
          throw error;
        }
        await signedIn(tools, () => install(ctx, request));
        if (mounted.current)
          setNotice({
            text: filled(w.published, { name: manifest.name, version: manifest.version }),
            failed: false,
          });
      } catch (failure) {
        if (mounted.current)
          setNotice({
            // The app's words for a refusal hide this one, which the person can fix.
            text:
              failure instanceof ApiError && failure.code === 'forbidden'
                ? filled(w.idTaken, { id: manifest.id })
                : workshopMessage(words, failure),
            failed: true,
          });
      } finally {
        tools.plugins?.changed();
        await afresh(queries, PLUGINS_KEY);
      }
    });
    // Another change began first: nothing was sent, and the sheet stays to try again.
    if (!ran) {
      if (mounted.current) setBusy(false);
      return;
    }
    if (mounted.current) {
      setBusy(false);
      setAsking(false);
    }
  };
  return (
    <>
      <SmallButton
        testID="workshop-publish"
        label={w.publish}
        onPress={() => {
          setNotice(null);
          setChoice(null);
          setAsked(running);
        }}
      />
      {notice &&
        (notice.failed ? (
          <Problem>{notice.text}</Problem>
        ) : (
          <Status testID="workshop-published">{notice.text}</Status>
        ))}
      {asking && (
        <ApprovalSheet
          w={words.plugins}
          request={request}
          catalog={undefined}
          catalogFailed={false}
          busy={busy || changing !== null}
          onCancel={() => setAsking(false)}
          onApprove={() => void publish()}
          publish={{ title: w.publishTitle, verb: w.publishVerb }}
        >
          {warnings.map((warning) => (
            <Problem key={warning}>{warning}</Problem>
          ))}
          <Heading>{w.whoSees}</Heading>
          <View style={parts.buttons}>
            {(['shared', 'private'] as const).map((each) => (
              <SmallButton
                key={each}
                testID={`workshop-visibility-${each}`}
                label={`${visibility === each ? '● ' : ''}${each === 'shared' ? w.shared : w.onlyMe}`}
                disabled={busy}
                onPress={() => setChoice(each)}
              />
            ))}
          </View>
          <Line muted>{visibility === 'shared' ? w.sharedNote : w.onlyMeNote}</Line>
          <Note>{`${w.plainText} ${filled(w.installs, { id: manifest.id })}`}</Note>
        </ApprovalSheet>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  box: { maxHeight: 320, padding: space.small },
});
