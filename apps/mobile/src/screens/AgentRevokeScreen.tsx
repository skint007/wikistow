// Agents → Revoke (#1266), as the web's `RevokeDialog` (protocol section
// 9.7): what revoking means first, then, once revoked, each share it could
// read: one in a space this person owns gets new keys here (Rotate keys,
// `AgentKeysScreen`); the owners of any other are offered them.
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { IdentityId, ShareId, SpaceId } from '@wikistow/contracts';
import { useCallback, useRef, useState, type ComponentRef } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { assistantStore } from '../assistant';
import { shown } from '../pages';
import { shareNameById } from '../sharing';
import { filled } from '../words';
import {
  agentGroupsQuery,
  agentsQuery,
  refreshAgents,
  sharesOfAgent,
  useAgentAction,
  useAgentGroups,
  useAgents,
  useAgentTools,
  useRotated,
} from './agent-parts';
import { Button, Problem } from './parts';
import { treeOptions, type PagesTools } from './PagesTab';
import {
  Heading,
  Line,
  SmallButton,
  Status,
  useStyles as useParts,
  useHolding,
  useHoldScreen,
  useOwnerStanding,
  useKeyReview,
  useSpaceKeys,
  RotationConfirm,
  ToTop,
} from './sharing-parts';
import type { YouParams } from './YouTab';

type ShareRef = { spaceId: SpaceId; shareId: ShareId };

export function AgentRevokeScreen({
  route,
  navigation,
}: NativeStackScreenProps<YouParams, 'AgentRevoke'>) {
  const parts = useParts();
  const { pages: tools } = useAgentTools();
  const { words, ctx, library } = tools;
  const w = words.agents;
  const { agentId, name } = route.params;
  const queries = useQueryClient();
  // This revocation's own name, for its marks of shares given new keys.
  const [revocation] = useState(() => `${agentId} ${Date.now()} ${Math.random()}`);
  // The shares it could read, as the lists say now; once revoking starts, as
  // they were read afresh just before, since the server then stops listing
  // a revoked agent's groups.
  const agents = useAgents(tools);
  const groups = useAgentGroups(tools);
  const [held, setHeld] = useState<ShareRef[] | null>(null);
  const listed = agents.data?.find((agent) => agent.agentId === agentId);
  const shares = held ?? (listed && groups.data ? sharesOfAgent(tools, listed, groups.data) : []);
  const [revoked, setRevoked] = useState(false);
  const { busy, error, run } = useAgentAction(tools);
  const { hold, whenFree } = useHoldScreen();
  useHolding(hold, busy);
  const rotated = useRotated();

  const revoke = () =>
    void run(async () => {
      // Read here, not through the screen's lists, so a read that began
      // earlier can't stand in for this one.
      const [fresh, freshGroups] = await Promise.all([
        agentsQuery(tools).queryFn(),
        agentGroupsQuery(tools).queryFn(),
      ]);
      const agent = fresh.find((each) => each.agentId === agentId);
      // Revoked already, as when the answer to a first try was lost: the
      // shares read before it stand, as the server no longer lists its groups.
      const already = agent !== undefined && agent.revokedAt !== null;
      const before = already && held ? held : agent ? sharesOfAgent(tools, agent, freshGroups) : [];
      setHeld(before);
      if (!already) await library.agents.revokeAgent(ctx, agentId as IdentityId);
      // A chat with it ends at once (#1274), as the web's does.
      assistantStore.agentRevoked(ctx, agentId);
      setRevoked(true);
      await refreshAgents(
        queries,
        tools,
        before.map((share) => share.spaceId),
      );
    });

  return (
    <ScrollView contentContainerStyle={parts.screen} testID="agent-revoke-screen">
      <Heading>{filled(revoked ? w.revokeRevokedTitle : w.revokeTitle, { name })}</Heading>
      <Line muted>{revoked ? w.revokeRevokedNote : w.revokeNote}</Line>
      {shares.length > 0 && (
        <View style={parts.stack}>
          <Text style={[parts.line, parts.bold]}>{w.revokeFolders}</Text>
          <Line>{revoked ? w.revokeKeysAfter : w.revokeKeysBefore}</Line>
          {shares.map((share) => (
            <ShareRow
              key={share.shareId}
              tools={tools}
              share={share}
              revoked={revoked}
              rotated={rotated.has(revocation, share.shareId)}
              onRotate={() => navigation.push('AgentKeys', { ...share, revocation })}
            />
          ))}
        </View>
      )}
      {busy && <Status>{w.revokeRevoking}</Status>}
      {error && <Problem>{error}</Problem>}
      {revoked ? (
        <Button
          testID="agent-revoke-done"
          label={w.revokeDone}
          onPress={() => whenFree(() => navigation.goBack())}
        />
      ) : (
        <View style={parts.buttons}>
          <Button
            testID="agent-revoke-confirm"
            label={w.cardRevoke}
            busy={busy}
            // Reads what it could reach afresh first; a failed read says so, and
            // tapping again tries again.
            onPress={revoke}
          />
          <Button
            testID="agent-revoke-cancel"
            quiet
            label={words.edit.cancel}
            disabled={busy}
            onPress={() => navigation.goBack()}
          />
        </View>
      )}
    </ScrollView>
  );
}

/** A share the agent could read: new keys here if this person may, else its owners will be asked. */
function ShareRow({
  tools,
  share,
  revoked,
  rotated,
  onRotate,
}: {
  tools: PagesTools;
  share: ShareRef;
  revoked: boolean;
  rotated: boolean;
  onRotate: () => void;
}) {
  const parts = useParts();
  const { words } = tools;
  const w = words.agents;
  const treeQuery = useQuery(treeOptions(tools, share.spaceId));
  const tree = treeQuery.data;
  const standing = useOwnerStanding(tools, share.spaceId, tree);
  return (
    <View style={parts.row} testID={`agent-revoke-share-${share.shareId}`}>
      <Text style={[parts.name, parts.rowText]}>
        {shown(shareNameById(words.sharing, tree, share.shareId))}
      </Text>
      {rotated ? (
        <Text style={parts.small}>{w.revokeRotated}</Text>
      ) : standing === 'owner' ? (
        revoked && (
          <SmallButton
            testID={`agent-revoke-rotate-${share.shareId}`}
            label={w.cardRotate}
            onPress={onRotate}
          />
        )
      ) : standing === 'unconfirmed' ? (
        <Text style={parts.small}>{w.revokeUnconfirmed}</Text>
      ) : standing === 'checking' ? null : tree ? (
        <Text style={parts.small}>{w.revokeOwners}</Text>
      ) : treeQuery.isError ? (
        // Who owns it is known from the space's tree: without it, nothing is said yet.
        <SmallButton
          testID={`agent-revoke-retry-${share.shareId}`}
          label={words.account.retry}
          onPress={() => void treeQuery.refetch()}
        />
      ) : null}
    </View>
  );
}

/**
 * New keys for one share, nobody removed (protocol sections 7.5 and 9.7),
 * as the web's `RotateKeysDialog`: for an agent that was revoked, lost its
 * pick, or was made a reader, and still holds the keys. Everyone with
 * access keeps it; agents get the new keys from their own people's apps.
 */
export function AgentKeysScreen({
  route,
  navigation,
}: NativeStackScreenProps<YouParams, 'AgentKeys'>) {
  const parts = useParts();
  const { pages: tools } = useAgentTools();
  const { words, ctx, library } = tools;
  const w = words.agents;
  const { spaceId, shareId, revocation } = route.params;
  const queries = useQueryClient();
  const treeQuery = useQuery(treeOptions(tools, spaceId));
  const tree = treeQuery.data;
  const standing = useOwnerStanding(tools, spaceId, tree);
  const keys = useSpaceKeys(tools, spaceId, standing === 'owner');
  const { hold, whenFree } = useHoldScreen();
  // The warning and a plan worked out again show at the top: brought into view.
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const toTop = useCallback(() => scroll.current?.scrollTo({ y: 0, animated: false }), []);
  const { panel, review } = useKeyReview(tools, spaceId, hold, toTop);
  const rotated = useRotated();
  const label = shown(shareNameById(words.sharing, tree, shareId));
  return (
    <ToTop value={toTop}>
      <ScrollView ref={scroll} contentContainerStyle={parts.screen} testID="agent-keys-screen">
        {panel}
        <View style={[parts.stack, panel !== null && hidden]}>
          <Heading>{filled(w.rotateTitle, { name: label })}</Heading>
          <Line muted>{w.rotateAbout}</Line>
          {standing === 'owner' && keys.data ? (
            <RotationConfirm
              tools={tools}
              title={w.rotateWhoKeeps}
              confirmLabel={w.cardRotate}
              none={w.rotateNone}
              make={() => library.sharing.planShareRotation(ctx, { spaceId, shareId })}
              plansOf={(planned) => [{ label, plan: planned.plan }]}
              apply={async (planned) => {
                await library.sharing.applyShareRotation(ctx, planned);
              }}
              ownerIds={new Set(keys.data.listed.map((owner) => owner.identity.id))}
              review={review}
              onCancel={() => whenFree(() => navigation.goBack())}
              onDone={async () => {
                await refreshAgents(queries, tools, [spaceId]);
                if (revocation !== undefined) rotated.add(revocation, shareId);
                // Once the confirmation lets the screen go.
                whenFree(() => navigation.goBack());
              }}
              onBusy={hold}
            />
          ) : // A failed read of the keys is said first: it can look like an owner unconfirmed.
          keys.error || (!tree && treeQuery.isError) ? (
            <View style={parts.stack}>
              <Problem>{words.sharing.failed}</Problem>
              <SmallButton
                testID="agent-keys-retry"
                label={words.account.retry}
                onPress={() => {
                  void treeQuery.refetch();
                  void keys.refetch();
                }}
              />
            </View>
          ) : standing === 'unconfirmed' ? (
            <Line muted>{w.revokeUnconfirmed}</Line>
          ) : standing === null && tree ? (
            <Line muted>{w.revokeOwners}</Line>
          ) : (
            <Line muted>{words.sharing.loading}</Line>
          )}
        </View>
      </ScrollView>
    </ToTop>
  );
}

const hidden = { display: 'none' } as const;
