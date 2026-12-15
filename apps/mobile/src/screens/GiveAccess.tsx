// Give access on the phone (#1262), as the web's `GiveAccessDialog`
// (`packages/ui/src/sharing/give-access-dialog.tsx`) and the access panel's
// Give access: the people waiting for keys in a space the owner owns, with
// the folders each waits for and the access they would get. Someone whose
// key changed has it checked first; someone who replaced their keys gets a
// rotation (protocol section 4.6). Nothing is sealed until the owner
// confirms what they get.
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { groupOperations, Person, SpaceId } from '@wikistow/client';
import { accessOf } from '@wikistow/client/sharing-model';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { ScrollView, View } from 'react-native';
import { waitingShareLine } from '../owner-work';
import type { Tree } from '../pages';
import { accessLabel, named, shareName, shareNameById, sharingMessage } from '../sharing';
import { filled } from '../words';
import { Button, Problem } from './parts';
import { ConfirmFirst } from './OwnerConfirm';
import { OfflineNote, treeOptions, type PagesParams, type PagesTools } from './PagesTab';
import {
  ChangeReview,
  describer,
  GrantConfirm,
  Heading,
  Line,
  needsKeyReview,
  PersonRow,
  refreshAccess,
  RotationConfirm,
  SmallButton,
  Status,
  useStyles,
  ToTop,
  useHoldScreen,
  useKeyReview,
  useLive,
  useOwnerStanding,
  usePeople,
  useSharingQuery,
  useSignedOutOn,
  useSpaceKeys,
  useTicks,
  Working,
  type KeyOutcome,
} from './sharing-parts';

type Props = NativeStackScreenProps<PagesParams, 'GiveAccess'> & { tools: PagesTools };

/** Who waits for keys in the spaces this person owns, as the server lists them now. */
export function useWaiting(tools: PagesTools, enabled: boolean) {
  const online = useLive(tools);
  return useSharingQuery(tools, {
    queryKey: ['sharing', 'waiting'],
    queryFn: () => tools.library.owner.loadWaiting(tools.ctx),
    enabled: enabled && online,
  });
}

/**
 * Give access, for one space (`spaceId`), or for one person there
 * (`personId`), as the web's group page opens it: everywhere in the space
 * they wait, as Give access gives it all at once. The list is read afresh
 * when the screen shows and after each change.
 */
export function GiveAccessScreen({ route, navigation, tools }: Props) {
  const styles = useStyles();
  const { words } = tools;
  const w = words.ownerWork;
  const { spaceId, personId } = route.params;
  const treeQuery = useQuery(treeOptions(tools, spaceId));
  useSignedOutOn(tools, treeQuery.error);
  const tree = treeQuery.data;
  const standing = useOwnerStanding(tools, spaceId, tree);
  const owner = standing === 'owner';
  const waitingQuery = useWaiting(tools, owner);
  const waiting =
    waitingQuery.data?.filter(
      (entry) =>
        entry.spaceId === spaceId &&
        (personId === undefined || entry.person.identity.id === personId),
    ) ?? [];
  const person = usePeople(
    tools,
    waiting.map((entry) => entry.person.identity.id),
  );
  const { hold } = useHoldScreen();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const toTop = useCallback(() => scroll.current?.scrollTo({ y: 0, animated: false }), []);
  const { panel, review } = useKeyReview(tools, spaceId, hold, toTop);
  const queries = useQueryClient();
  const [giving, setGiving] = useState<{ who: Person; replaced: boolean } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const spaceName = shareName(words.sharing, tree, null);
  useEffect(() => {
    navigation.setOptions({ title: w.give });
  }, [navigation, w]);
  const describe = describer(tools);
  // As the directory lists them now, or until it answers, as the server's list does.
  const who = (entry: groupOperations.Waiting): Person => {
    const found = person(entry.person.identity.id);
    return found.entry ? found : describe(entry.person.identity.id, entry.person);
  };

  const body = () => {
    if (giving) {
      return (
        <GiveTo
          tools={tools}
          spaceId={spaceId}
          tree={tree}
          person={giving.who}
          replaced={giving.replaced}
          review={review}
          onBusy={hold}
          onCancel={() => setGiving(null)}
          onDone={(message) => {
            setGiving(null);
            setDone(message);
          }}
        />
      );
    }
    return (
      <>
        <Line muted>{filled(w.giveAbout, { space: named(spaceName) })}</Line>
        {done && <Status testID="give-access-done">{done}</Status>}
        {waitingQuery.error && (
          <Problem>
            {sharingMessage(words.sharing, waitingQuery.error, tools.library.sharing)}
          </Problem>
        )}
        {!waitingQuery.data && !waitingQuery.error && <Working label={words.sharing.loading} />}
        {waitingQuery.data && waiting.length === 0 && <Line muted>{w.noneWaiting}</Line>}
        {waiting.map((entry) => {
          const shown = who(entry);
          const keyChanged = entry.keyChanged || needsKeyReview(shown);
          const replaced = tools.library.owner.replacedKeys(entry);
          const lines = [
            ...(replaced && !keyChanged ? [w.replaced] : []),
            ...entry.shares.map((share) =>
              waitingShareLine(words, tree, share, accessLabel(words.sharing, accessOf(share))),
            ),
          ];
          return (
            <PersonRow
              key={shown.id}
              words={words}
              person={shown}
              testID={`waiting-${shown.id}`}
              detail={lines.join('\n')}
            >
              {keyChanged ? (
                <SmallButton
                  testID={`waiting-key-${shown.id}`}
                  warn
                  label={words.sharing.keyChanged}
                  onPress={() =>
                    void review(shown).then(() => refreshAccess(queries, tools, spaceId))
                  }
                />
              ) : (
                <SmallButton
                  testID={`waiting-give-${shown.id}`}
                  label={replaced ? w.rotateAndGive : w.give}
                  onPress={() => {
                    setDone(null);
                    setGiving({ who: shown, replaced });
                  }}
                />
              )}
            </PersonRow>
          );
        })}
      </>
    );
  };

  return (
    <ToTop value={toTop}>
      <ScrollView
        ref={scroll}
        testID="give-access"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.screen}
        keyboardShouldPersistTaps="handled"
      >
        <OfflineNote />
        {panel}
        {/* Kept under the key-change warning, so what was being done survives it. */}
        <View style={[styles.stack, panel !== null && { display: 'none' }]}>
          {/* The space's tree names it and its folders: loading, or why it didn't. */}
          {!tree && !treeQuery.error && <Working label={words.sharing.loading} />}
          {!tree && treeQuery.error && (
            <>
              <Problem>
                {sharingMessage(words.sharing, treeQuery.error, tools.library.sharing)}
              </Problem>
              <View style={styles.buttons}>
                <Button
                  testID="give-access-again"
                  label={w.tryAgain}
                  busy={treeQuery.isFetching}
                  onPress={() => void treeQuery.refetch()}
                />
              </View>
            </>
          )}
          {standing === null && tree && <Line muted>{words.sharing.ownersOnly}</Line>}
          {standing === 'unconfirmed' && (
            <ConfirmFirst
              tools={tools}
              spaceId={spaceId}
              tree={tree}
              note={words.sharing.confirmFirst}
            />
          )}
          {standing === 'checking' && <Working label={words.sharing.loading} />}
          {owner && body()}
        </View>
      </ScrollView>
    </ToTop>
  );
}

/**
 * Give one person waiting their keys, as the web's Give access confirms it:
 * what they get, sealed once the owner confirms; or, for someone who
 * replaced their keys (`replaced`), **Rotate keys and give access**, a
 * rotation of each share they wait in, with the others only an earlier key
 * gave access kept where the owner ticks them (section 4.6).
 */
export function GiveTo({
  tools,
  spaceId,
  tree,
  person,
  replaced,
  review,
  onBusy,
  onCancel,
  onDone,
}: {
  tools: PagesTools;
  spaceId: SpaceId;
  tree: Tree | undefined;
  person: Person;
  replaced: boolean;
  review: (person: Person) => Promise<KeyOutcome>;
  onBusy: (busy: boolean) => void;
  onCancel: () => void;
  /** Sent: what to say. */
  onDone: (message: string) => void;
}) {
  const styles = useStyles();
  const { words, ctx, library } = tools;
  const w = words.ownerWork;
  const queries = useQueryClient();
  const keys = useSpaceKeys(tools, spaceId, true);
  const { ticks, onTick, chosen } = useTicks(tools);
  const { entry } = person;
  const values = { name: named(person.name) };
  if (!entry) return <Problem>{words.sharing.refusedNotFound}</Problem>;
  if (replaced) {
    // Asked in plain words, in the step's own title and description (#771).
    return (
      <View style={styles.stack} testID="give-rekey">
        <Heading>{filled(w.rekeyTitle, values)}</Heading>
        <Line muted>{filled(w.rekeyAbout, values)}</Line>
        <RotationConfirm
          tools={tools}
          plain
          confirmLabel={w.give}
          none={w.waitNone}
          make={() => library.owner.planRekey(ctx, { spaceId, person: entry })}
          plansOf={(plans) =>
            plans.map(({ plan }) => ({
              label: shareNameById(words.sharing, tree, plan.shareId),
              plan,
            }))
          }
          apply={async (confirmed) => {
            // Others only an earlier key gave access, kept where the owner ticked them.
            const plans = await library.sharing.withTicks(confirmed, chosen(confirmed), (tick) =>
              library.owner.planRekey(ctx, { spaceId, person: entry, tick }),
            );
            await library.owner.applyRekey(ctx, plans);
          }}
          ticks={ticks}
          onTick={onTick}
          ownerIds={new Set(keys.data?.listed.map((o) => o.identity.id))}
          review={review}
          onCancel={onCancel}
          onDone={async () => {
            await refreshAccess(queries, tools, spaceId);
            onDone(filled(w.givenNewKey, values));
          }}
          onBusy={onBusy}
        />
      </View>
    );
  }
  return (
    <GrantConfirm
      tools={tools}
      title={filled(w.giveTitle, values)}
      confirmLabel={w.give}
      make={() => library.owner.planGiveAccess(ctx, { spaceId, person: entry })}
      review={(change) => (
        <ChangeReview
          tools={tools}
          tree={tree}
          change={change}
          shareIds={change.seals.flatMap((s) => s.shares.map((h) => h.shareId))}
          personIds={[person.id]}
        />
      )}
      apply={(change) => library.sharing.applyGroupChange(ctx, change)}
      onCancel={onCancel}
      onDone={async () => {
        await refreshAccess(queries, tools, spaceId);
        onDone(filled(w.given, values));
      }}
      onBusy={onBusy}
    />
  );
}
