// **Finish replacing your keys** on the phone (#1262, #1265 part 2b), as the
// web's `FinishRotationDialog` (`packages/ui/src/sharing/finish-rotation.tsx`,
// protocol section 4.6): one screen for every share left, showing who keeps
// each. Members who got their access only through the person's earlier key
// are listed unticked: ticked, they keep it, as readers unless raised; left
// so, they wait. One confirm rotates every share in turn.
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQueryClient } from '@tanstack/react-query';
import type { SpaceId } from '@wikistow/client';
import { useCallback, useRef, useState, type ComponentRef } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { finishingLabel, finishingRotations, type FinishingPlans } from '../owner-work';
import type { Tree } from '../pages';
import { listed, named, nameOf, shareNameById } from '../sharing';
import { filled } from '../words';
import { OfflineNote, treeOptions, type PagesParams, type PagesTools } from './PagesTab';
import {
  Line,
  refreshAccess,
  RotationConfirm,
  useStyles,
  ToTop,
  useHoldScreen,
  useKeyReview,
  useTicks,
  type LabelledPlan,
} from './sharing-parts';

type Props = NativeStackScreenProps<PagesParams, 'FinishRotation'> & { tools: PagesTools };

/** What finishing worked out: the plans, each named, and where new keys couldn't be worked out. */
type Made = { finishing: FinishingPlans; plans: LabelledPlan[]; failed: string[] };

export function FinishRotationScreen({ navigation, tools }: Props) {
  const styles = useStyles();
  const { words, ctx, library } = tools;
  const w = words.ownerWork;
  const queries = useQueryClient();
  const { hold, whenFree } = useHoldScreen();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const toTop = useCallback(() => scroll.current?.scrollTo({ y: 0, animated: false }), []);
  const { panel, review } = useKeyReview(tools, null, hold, toTop);
  const { ticks, onTick, chosen } = useTicks(tools);
  // The owners the server lists in each space, shown as owners in its plans.
  const [owners, setOwners] = useState<ReadonlyMap<string, ReadonlySet<string>>>(new Map());

  const make = async (): Promise<Made> => {
    const finishing = await library.owner.planFinishing(ctx);
    const owners = new Map<string, ReadonlySet<string>>();
    // Only to mark owners in the list: a space that can't be read is named among the failures.
    for (const { spaceId, rotations } of finishing) {
      if (rotations.length === 0) continue;
      const here = new Set<string>([ctx.identity.public.id]);
      try {
        const keys = await library.sharing.spaceKeys(ctx, spaceId);
        for (const { identity } of keys.listed) here.add(identity.id);
      } catch {
        // Its rotations show without its other owners marked.
      }
      owners.set(spaceId, here);
    }
    setOwners(owners);
    const spaces = await library.loadSpaces(ctx);
    const spaceName = (spaceId: SpaceId) =>
      nameOf(spaces.find((s) => s.id === spaceId)?.metadata) ?? w.aSpace;
    const treeOf = (spaceId: SpaceId): Promise<Tree | undefined> =>
      queries.fetchQuery(treeOptions(tools, spaceId)).catch(() => undefined);
    const plans: LabelledPlan[] = [];
    const failed: string[] = [];
    for (const { spaceId, rotations, failed: missed } of finishing) {
      const space = spaceName(spaceId);
      const tree = rotations.length + missed.length > 0 ? await treeOf(spaceId) : undefined;
      for (const planned of rotations) {
        const folder = shareNameById(words.sharing, tree, planned.plan.shareId);
        plans.push({ label: finishingLabel(w, space, folder), plan: planned.plan });
      }
      for (const { shareId } of missed) {
        failed.push(
          named(
            shareId === null
              ? space
              : finishingLabel(w, space, shareNameById(words.sharing, tree, shareId)),
          ),
        );
      }
    }
    return { finishing, plans, failed };
  };

  const apply = async ({ finishing }: Made) => {
    const all = finishingRotations(finishing);
    const tick = chosen(all);
    for (const planned of all) {
      await library.owner.applyWithTicks(ctx, planned, tick.get(planned.plan.shareId) ?? []);
    }
    // What the phone keeps of each follows the new keys.
    for (const { spaceId } of finishing) tools.keepSpace(spaceId);
  };

  return (
    <ToTop value={toTop}>
      <ScrollView
        ref={scroll}
        testID="finish-rotation"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.screen}
      >
        <OfflineNote />
        {panel}
        <View style={[styles.stack, panel !== null && { display: 'none' }]}>
          <Line muted>{w.finishAbout}</Line>
          <RotationConfirm
            tools={tools}
            title={words.sharing.whoKeeps}
            intro={w.finishIntro}
            confirmLabel={w.rotateKeys}
            // Where some couldn't be worked out, some are left.
            none={({ failed }) => (failed.length > 0 ? null : w.finishNone)}
            make={make}
            plansOf={(made) => made.plans}
            summary={({ failed }) =>
              failed.length > 0 && (
                <Text style={[styles.line, styles.destructive]}>
                  {filled(w.finishFailed, { names: listed(words.sharing, failed) })}
                </Text>
              )
            }
            apply={apply}
            ownerIds={(spaceId) => owners.get(spaceId) ?? new Set([ctx.identity.public.id])}
            review={review}
            ticks={ticks}
            onTick={onTick}
            onCancel={() => navigation.goBack()}
            onDone={async () => {
              await queries.invalidateQueries({ queryKey: ['owner-work', 'finishing'] });
              await refreshAccess(queries, tools, null);
              whenFree(() => navigation.goBack());
            }}
            onBusy={hold}
          />
        </View>
      </ScrollView>
    </ToTop>
  );
}
