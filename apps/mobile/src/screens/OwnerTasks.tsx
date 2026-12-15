// Ownership work on the Members screen (#1262), as the web's `OwnerTasks`,
// `RenewKeys` (`owner-dialog.tsx`), `RotateKeysDialog` and `AddAgainDialog`
// (`packages/ui/src/sharing`): an owner removal that didn't go through, the
// key renewal a new owner owes after a transfer, new keys for a folder an
// agent kept the keys of, and adding again a co-owner who replaced their
// keys. Each shows who keeps access first, and sends nothing until the
// owner confirms.
import { useQueryClient } from '@tanstack/react-query';
import type {
  DirectoryEntry,
  IdentityId,
  Person,
  ShareId,
  SpaceId,
  SpaceKeys,
} from '@wikistow/client';
import { useState } from 'react';
import { Text, View } from 'react-native';
import type { Tree } from '../pages';
import { named, shareNameById, sharingMessage } from '../sharing';
import { filled } from '../words';
import { Button, Problem } from './parts';
import type { PagesTools } from './PagesTab';
import {
  Heading,
  Line,
  refreshAccess,
  RotationConfirm,
  Status,
  useStyles,
  useAction,
  useHolding,
  usePeople,
  type KeyOutcome,
} from './sharing-parts';

/**
 * What this app started as an owner and must finish (protocol section
 * 7.6), from the space's keys: an owner removal that didn't go through,
 * which blocks every other owner action here until it does, and the key
 * renewal a new owner owes after a transfer.
 */
export function OwnerTasks({
  tools,
  keys,
  onRetryRemoval,
  onRenew,
}: {
  tools: PagesTools;
  keys: SpaceKeys;
  onRetryRemoval: (ownerId: IdentityId) => void;
  onRenew: (previousOwner: IdentityId) => void;
}) {
  const styles = useStyles();
  const { words, ctx, library } = tools;
  const w = words.ownerWork;
  const removing = library.owner.removalPending(ctx, keys);
  const handedBy = library.owner.transferPending(ctx, keys);
  const person = usePeople(tools, [
    ...removing.map((o) => o.id),
    ...(handedBy ? [handedBy.id] : []),
  ]);
  // Named as the directory lists them, or as "An owner" until it answers.
  const name = (id: string) => {
    const who = person(id);
    return who.entry || who.status === 'pinned' ? who.name : w.anOwner;
  };
  return (
    <>
      {removing.map((owner) => (
        <View key={owner.id} style={styles.note} testID={`owner-task-removing-${owner.id}`}>
          <View style={styles.stack}>
            <Text style={[styles.line, styles.bold]} accessibilityRole="alert">
              {filled(w.removing, { name: named(name(owner.id)) })}
            </Text>
            <Line>{w.removingWait}</Line>
            <View style={styles.buttons}>
              <Button
                testID={`owner-task-finish-removing-${owner.id}`}
                label={w.finishRemoving}
                onPress={() => onRetryRemoval(owner.id as IdentityId)}
              />
            </View>
          </View>
        </View>
      ))}
      {handedBy && (
        <View style={styles.note} testID="owner-task-handed">
          <View style={styles.stack}>
            <Text style={[styles.line, styles.bold]} accessibilityRole="alert">
              {filled(w.handed, { name: named(name(handedBy.id)) })}
            </Text>
            <Line>{w.handedAbout}</Line>
            <View style={styles.buttons}>
              <Button
                testID="owner-task-renew"
                label={w.renew}
                onPress={() => onRenew(handedBy.id as IdentityId)}
              />
            </View>
          </View>
        </View>
      )}
    </>
  );
}

/** What the owner steps take from the Members screen. */
type Here = {
  tools: PagesTools;
  spaceId: SpaceId;
  tree: Tree | undefined;
  review: (person: Person) => Promise<KeyOutcome>;
  onBusy: (busy: boolean) => void;
};

/**
 * Finish a transfer (section 7.6): renew every share the previous owner
 * still knows the keys of, once the new owner has seen who keeps each, as
 * the web's `RenewKeys`.
 */
export function RenewKeys({
  previousOwner,
  ownerIds,
  onClose,
  ...here
}: Here & {
  previousOwner: IdentityId;
  ownerIds: ReadonlySet<string>;
  onClose: (message: string | null) => void;
}) {
  const styles = useStyles();
  const { tools, spaceId, tree, review, onBusy } = here;
  const { words, ctx, library } = tools;
  const w = words.ownerWork;
  const queries = useQueryClient();
  return (
    <View style={styles.stack} testID="renew-keys">
      <Heading>{w.renewTitle}</Heading>
      <Line muted>{w.renewAbout}</Line>
      <RotationConfirm
        tools={tools}
        title={words.sharing.whoKeeps}
        confirmLabel={w.renew}
        none={w.renewNone}
        confirmNone
        make={() => library.owner.planTransferRenewal(ctx, { spaceId, previousOwner })}
        plansOf={(renewal) =>
          renewal.rotations.map(({ plan }) => ({
            label: shareNameById(words.sharing, tree, plan.shareId),
            plan,
          }))
        }
        apply={(renewal) => library.owner.finishTransfer(ctx, renewal)}
        ownerIds={ownerIds}
        review={review}
        onCancel={() => onClose(null)}
        onDone={async () => {
          await refreshAccess(queries, tools, spaceId);
          onClose(null);
        }}
        onBusy={onBusy}
      />
    </View>
  );
}

/**
 * New keys for one share, nobody removed (protocol sections 7.5 and 9.7),
 * for an agent that was revoked, lost its pick, or was made a reader, and
 * still holds the keys, as the web's `RotateKeysDialog`. Everyone with
 * access keeps it.
 */
export function RotateKeys({
  shareId,
  ownerIds,
  onClose,
  ...here
}: Here & {
  shareId: ShareId;
  ownerIds: ReadonlySet<string>;
  onClose: (message: string | null) => void;
}) {
  const styles = useStyles();
  const { tools, spaceId, tree, review, onBusy } = here;
  const { words, ctx, library } = tools;
  const w = words.ownerWork;
  const queries = useQueryClient();
  const label = shareNameById(words.sharing, tree, shareId);
  return (
    <View style={styles.stack} testID="rotate-keys">
      <Heading>{filled(w.rotateTitle, { name: named(label) })}</Heading>
      <Line muted>{w.rotateAbout}</Line>
      <RotationConfirm
        tools={tools}
        title={words.sharing.whoKeeps}
        confirmLabel={w.rotateKeys}
        none={words.sharing.rotateNone}
        make={() => library.sharing.planShareRotation(ctx, { spaceId, shareId })}
        plansOf={(planned) => [{ label, plan: planned.plan }]}
        apply={async (planned) => {
          await library.sharing.applyShareRotation(ctx, planned);
        }}
        ownerIds={ownerIds}
        review={review}
        onCancel={() => onClose(null)}
        onDone={async () => {
          await refreshAccess(queries, tools, spaceId);
          onClose(words.sharing.doneNewKeys);
        }}
        onBusy={onBusy}
      />
    </View>
  );
}

/**
 * Add a co-owner again after they replaced their keys (protocol sections
 * 4.6 and 7.6), as the web's `AddAgainDialog`: every key of the space
 * sealed to their new key, and an owner statement naming it, once the owner
 * has checked its fingerprint with them. **Remove them instead** goes to
 * removing them as an owner.
 */
export function AddAgain({
  owner,
  spaceName,
  onRemove,
  onClose,
  ...here
}: Here & {
  /** The owner at the new key the app followed, as the directory lists them. */
  owner: DirectoryEntry;
  spaceName: string;
  onRemove: () => void;
  onClose: (message: string | null) => void;
}) {
  const styles = useStyles();
  const { tools, spaceId, onBusy } = here;
  const { words, ctx, library } = tools;
  const w = words.ownerWork;
  const queries = useQueryClient();
  const person = usePeople(tools, [owner.identity.id]);
  // As this person's contacts name them, even before the directory answers (section 8.2).
  const name = person(owner.identity.id).name;
  // A folder still at keys only their old key made can't be passed on to
  // their new key: their own app moves it when they finish (section 4.6).
  const { busy, error, run } = useAction(tools, (caught) =>
    caught instanceof library.sharing.CryptoError && caught.code === 'key-version'
      ? filled(w.oldKeyFolder, { name: named(name) })
      : sharingMessage(words.sharing, caught, library.sharing),
  );
  useHolding(onBusy, busy);
  // The Members screen shows it only once the owner check came back with
  // nobody to confirm, so Add again never waits on that check (#1144).
  const [progress, setProgress] = useState<string | null>(null);
  const values = { name: named(name), space: named(spaceName) };
  const add = () =>
    run(async () => {
      try {
        await library.sharing.addCoOwner(ctx, {
          spaceId,
          person: { ...owner, foundBy: null },
          onProgress: ({ records, total }) =>
            setProgress(filled(w.sealing, { records: String(records), total: String(total) })),
        });
      } finally {
        setProgress(null);
      }
      await refreshAccess(queries, tools, spaceId);
      onClose(null);
    });
  return (
    <View style={styles.stack} testID="add-again">
      <Heading>{filled(w.addAgainTitle, values)}</Heading>
      <Line muted>{filled(w.addAgainAbout, values)}</Line>
      <Line>{w.addAgainCheck}</Line>
      <Text style={styles.mono} selectable testID="add-again-fingerprint">
        {library.sharing.fingerprint(owner.identity)}
      </Text>
      <Line>{w.addAgainWarning}</Line>
      {progress && busy && <Status>{progress}</Status>}
      {error && <Problem>{error}</Problem>}
      <View style={styles.buttons}>
        <Button testID="add-again-go" label={w.addAgain} busy={busy} onPress={() => void add()} />
        <Button
          testID="add-again-remove"
          quiet
          disabled={busy}
          label={w.removeInstead}
          onPress={onRemove}
        />
        <Button
          testID="add-again-later"
          quiet
          disabled={busy}
          label={words.sharing.notNow}
          onPress={() => onClose(null)}
        />
      </View>
    </View>
  );
}
