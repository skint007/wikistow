// After replacing your keys, under You → Vault and keys → Replace my keys
// (#1262, #1265 part 2b), as the web's Settings row (`AfterRotation` in
// `packages/ui/src/settings/rotated-spaces.tsx`): how many shared folders
// still use keys the old key opens, and **Move them to your new keys**,
// never that all is done (the web's also names spaces waiting to add you
// again, which the phone leaves to Waiting for you and their owners),
// which opens Finish replacing your keys in the Pages tab. The same count
// as the spaces' Waiting for you card, read once per unlock.
import { useNavigation, type NavigationProp, type ParamListBase } from '@react-navigation/native';
import { useQuery } from '@tanstack/react-query';
import { leftToFinish } from '@wikistow/client/sharing-model';
import { View } from 'react-native';
import { filled, type Words } from '../words';
import { Button, Problem } from './parts';
import { Hint } from './settings-parts';
import type { RotationTools } from './VaultPanel';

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
  const w = words.ownerWork;
  const navigation = useNavigation<NavigationProp<ParamListBase>>();
  const finishing = useFinishing(rotation, online);
  const left = leftToFinish(finishing.data);
  const failed = finishing.data?.some((space) => space.failed.length > 0) ?? false;
  if (rotation.ctx.identity.public.keyVersion <= 1) return null;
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
          <Button
            testID="after-rotation-finish"
            label={w.afterFinish}
            onPress={() => {
              beforeLeaving?.();
              navigation.navigate('Pages', { screen: 'FinishRotation', initial: false });
            }}
          />
        </>
      )}
      {failed && <Problem>{w.afterFailed}</Problem>}
    </View>
  );
}
