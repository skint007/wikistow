// After replacing your keys, under You → Vault and keys → Replace my keys
// (#1262, #1265 part 2b), as the web's Settings row (`SpacesAfterRotation`
// in `packages/ui/src/settings/rotated-spaces.tsx`): how many shared
// folders still use keys the old key opens, and **Move them to your new
// keys**, never that all is done (the web's also names spaces waiting to add
// you again, which the phone leaves to Waiting for you and their owners),
// which opens Finish replacing your keys in the Pages tab. The same count
// as the spaces' Waiting for you card, read once per unlock. Then each
// space owned alone, with **Copy into a new space** (#1368), which opens
// the space's Copy in the Pages tab, into a new space.
import { useNavigation, type NavigationProp, type ParamListBase } from '@react-navigation/native';
import { useQuery } from '@tanstack/react-query';
import type { rotatedShareOperations } from '@wikistow/client';
import { leftToFinish, ownedGroups } from '@wikistow/client/sharing-model';
import { Alert, Text, View } from 'react-native';
import { editorOpen } from '../unsaved';
import { isolated, openedName, shown } from '../pages';
import { space, themed } from '../theme';
import { filled, type Words } from '../words';
import { Button, Problem } from './parts';
import { Hint } from './settings-parts';
import type { RotationTools } from './VaultPanel';

/** A space this person owns, named, and what replacing their keys does there. */
export type OwnedNamed = rotatedShareOperations.OwnedSpace & { name: string; sharing: boolean };

/** The spaces the person owns, and whether anyone else is in one owned alone. */
export function useOwned(rotation: RotationTools, words: Words, enabled = true) {
  const { ctx, client } = rotation;
  return useQuery({
    queryKey: ['rotation', 'owned', ctx.identity.public.keyVersion],
    enabled,
    queryFn: async (): Promise<OwnedNamed[]> => {
      // Names that fail to load leave each "A space": what is owned still shows.
      const [owned, spaces] = await Promise.all([
        client.ownedSpaces(ctx),
        client.loadSpaces(ctx).catch(() => []),
      ]);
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

/** What finishing has left, after replacing one's keys: read with the card's own key. */
export function useFinishing(rotation: RotationTools, enabled: boolean) {
  const { ctx, client } = rotation;
  const keyVersion = ctx.identity.public.keyVersion;
  return useQuery({
    queryKey: ['owner-work', 'finishing', keyVersion],
    queryFn: () => client.planFinishing(ctx),
    enabled: enabled && keyVersion > 1,
    staleTime: Infinity,
    retry: false,
  });
}

export function AfterRotation({
  words,
  rotation,
  online,
  beforeLeaving,
}: {
  words: Words;
  rotation: RotationTools;
  online: boolean;
  /** Called before going to the Pages tab, as to close a sheet this shows in. */
  beforeLeaving?: () => void;
}) {
  const navigation = useNavigation<NavigationProp<ParamListBase>>();
  const retired = rotation.ctx.identity.public.keyVersion > 1;
  const owned = useOwned(rotation, words, retired && online);
  // A space made since the rotation, at the new key, needs no copy.
  const toCopy = owned.data ? ownedGroups(owned.data).toCopy : [];
  if (!retired) return null;
  return (
    <View>
      <Finishing
        words={words}
        rotation={rotation}
        online={online}
        onFinish={() => {
          beforeLeaving?.();
          navigation.navigate('Pages', { screen: 'FinishRotation', initial: false });
        }}
      />
      {owned.isError && (
        <View>
          <Problem>{words.replaceKeys.beforeFailed}</Problem>
          <Button
            testID="rotation-owned-again"
            quiet
            label={words.replaceKeys.retry}
            busy={owned.isFetching}
            onPress={() => void owned.refetch()}
          />
        </View>
      )}
      {toCopy.length > 0 && (
        <CopyAlone
          words={words}
          spaces={toCopy}
          online={online}
          onCopy={(spaceId) => {
            beforeLeaving?.();
            // One editor at a time: the open one shows, to be left first, as Search does.
            if (editorOpen()) {
              navigation.navigate('Pages');
              Alert.alert(words.search.leaveEditor);
              return;
            }
            navigation.navigate('Pages', {
              screen: 'MoveSpace',
              params: { spaceId, copy: true, alone: true },
              initial: false,
            });
          }}
        />
      )}
    </View>
  );
}

/** The shared folders left to move to the new keys, with Move them to your new keys. */
function Finishing({
  words,
  rotation,
  online,
  onFinish,
}: {
  words: Words;
  rotation: RotationTools;
  online: boolean;
  onFinish: () => void;
}) {
  const w = words.ownerWork;
  const finishing = useFinishing(rotation, online);
  const left = leftToFinish(finishing.data);
  const failed = finishing.data?.some((space) => space.failed.length > 0) ?? false;
  if (finishing.isError) {
    return (
      <View>
        <Problem>{w.afterFailedCheck}</Problem>
        <Button
          testID="after-rotation-again"
          quiet
          label={w.tryAgain}
          busy={finishing.isFetching}
          onPress={() => void finishing.refetch()}
        />
      </View>
    );
  }
  if (left === null) return online ? <Hint>{w.afterChecking}</Hint> : null;
  // Nothing left here says nothing: a space owned with others may still wait
  // for another owner to add you again, which this count leaves out.
  return (
    <View>
      {left > 0 && (
        <>
          <Hint>{filled(w.toFinish, { count: String(left) })}</Hint>
          <Button testID="after-rotation-finish" label={w.afterFinish} onPress={onFinish} />
        </>
      )}
      {failed && <Problem>{w.afterFailed}</Problem>}
    </View>
  );
}

/**
 * Each space owned alone, which nobody can add the person to again, with
 * Copy into a new space, as the web's Settings lists them. It needs the server.
 */
function CopyAlone({
  words,
  spaces,
  online,
  onCopy,
}: {
  words: Words;
  spaces: readonly OwnedNamed[];
  online: boolean;
  onCopy: (spaceId: OwnedNamed['spaceId']) => void;
}) {
  const styles = useStyles();
  return (
    <View style={styles.block} testID="rotation-alone">
      <Hint>{words.spaceMoves.aloneIntro}</Hint>
      {spaces.map((each) => (
        <View key={each.spaceId} style={styles.row}>
          <Text style={styles.name}>{each.name}</Text>
          <Button
            testID={`copy-alone-${each.spaceId}`}
            quiet
            label={words.spaceMoves.copyAlone}
            disabled={!online}
            onPress={() => onCopy(each.spaceId)}
          />
        </View>
      ))}
    </View>
  );
}

const useStyles = themed((colors) => ({
  block: { gap: space.small, marginTop: space.small },
  row: { gap: 4 },
  name: { fontSize: 15, fontWeight: '600', color: colors.foreground },
}));
