// Confirming who added you as an owner, on the phone (#1262), as the web's
// `OwnerConfirm` (`packages/ui/src/sharing/owner-confirm.tsx`, protocol
// section 6.5): "<label> added you as an owner of <space>", with their key's
// fingerprint and how long they've been in your contacts. Confirming
// accepts the adder, and through them the other owners, and names the adder
// back. Until then the phone takes no owner action in the space.
import { usePreventRemove } from '@react-navigation/native';
import { useQueryClient } from '@tanstack/react-query';
import type { ClientContext, SpaceId } from '@wikistow/client';
import { noAnswer } from '@wikistow/client/api';
import { useEffect, useSyncExternalStore } from 'react';
import { Text, View } from 'react-native';
import type { Tree } from '../pages';
import { named, shareName, sharingMessage } from '../sharing';
import { filled } from '../words';
import { Button, Problem } from './parts';
import type { PagesTools } from './PagesTab';
import { dayTime } from './RestoreNotice';
import {
  Heading,
  Line,
  NewMark,
  Note,
  refreshAccess,
  SmallButton,
  useStyles,
  useAction,
  usePeople,
  useSpaceKeys,
} from './sharing-parts';

// Spaces whose confirmation the person put off, per session: asked again
// after the next unlock, or sooner when they ask for it (`askAgain`), as the
// web's `putOffConfirming`.
const putOff = new WeakMap<ClientContext, ReadonlySet<SpaceId>>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
function setPutOff(ctx: ClientContext, spaceId: SpaceId, later: boolean) {
  const spaces = new Set(putOff.get(ctx));
  if (later) spaces.add(spaceId);
  else spaces.delete(spaceId);
  putOff.set(ctx, spaces);
  for (const listener of listeners) listener();
}

/** Whether the person put off confirming who added them to this space, in this unlock. */
export const usePutOff = (ctx: ClientContext, spaceId: SpaceId): boolean =>
  useSyncExternalStore(subscribe, () => putOff.get(ctx)?.has(spaceId) ?? false);

/** Ask who added them again now, without locking first. */
export const askAgain = (ctx: ClientContext, spaceId: SpaceId) => setPutOff(ctx, spaceId, false);

/**
 * The question, where the space shows owner controls: at the top of its
 * tree and on its sharing screens. Nothing while there is nothing to ask,
 * or once put off with **Not now** until the next unlock or `askAgain`.
 * With no answer from the server it isn't asked: offline, owner actions
 * wait anyway, and it is checked again once back.
 */
export function OwnerConfirm({
  tools,
  spaceId,
  tree,
  atTop = false,
  onBusy,
}: {
  tools: PagesTools;
  spaceId: SpaceId;
  tree: Tree | undefined;
  /**
   * At the top of the space's tree, where once put off it leaves a way to
   * ask again, as the web's space heading does.
   */
  atTop?: boolean;
  /**
   * Told while it confirms, so a screen that can show another place where
   * this was (the Pages tab's, #1501) holds it here meanwhile, as leaving is held.
   */
  onBusy?: (busy: boolean) => void;
}) {
  const styles = useStyles();
  const { words, ctx, library } = tools;
  const w = words.ownerWork;
  const queries = useQueryClient();
  const owner = tree?.space?.role === 'owner';
  // The owner check's own read, which the screen's `useOwnerStanding` makes:
  // only looked at here, so this showing and going again, as a failed check
  // retried, never reads it again by itself. **Try again** reads it.
  const check = useSpaceKeys(tools, spaceId, owner, { observeOnly: true });
  const adder = check.data ? library.sharing.adderToConfirm(ctx, check.data) : null;
  const person = usePeople(tools, adder ? [adder.id] : []);
  const later = usePutOff(ctx, spaceId);
  const { busy, error, run } = useAction(tools);
  // The screen stays while confirming, as the web's dialog is locked, so a
  // failure is said where it was asked.
  usePreventRemove(busy, () => {});
  useEffect(() => {
    onBusy?.(busy);
  }, [busy, onBusy]);
  // Gone, it holds nothing.
  useEffect(() => () => onBusy?.(false), [onBusy]);
  const close = () => setPutOff(ctx, spaceId, true);
  const failed = !!check.error && !noAnswer(check.error);
  if (!owner) return null;
  if (later) {
    return atTop && (adder || failed) ? (
      <View style={styles.buttons}>
        <SmallButton
          testID="owner-confirm-ask"
          label={w.confirmAdder}
          onPress={() => askAgain(ctx, spaceId)}
        />
      </View>
    ) : null;
  }
  if (failed) {
    return (
      <View style={styles.note} testID="owner-check-failed">
        <View style={styles.stack}>
          <Heading>{w.checkFailed}</Heading>
          <Line muted>{w.checkFailedAbout}</Line>
          <Problem>{sharingMessage(words.sharing, check.error, library.sharing)}</Problem>
          <View style={styles.buttons}>
            <Button
              testID="owner-check-again"
              label={w.tryAgain}
              busy={check.isFetching}
              onPress={() => void check.refetch()}
            />
            <Button testID="owner-check-later" quiet label={words.sharing.notNow} onPress={close} />
          </View>
        </View>
      </View>
    );
  }
  if (!adder) return null;
  const who = person(adder.id);
  const space = tree?.space?.metadata ? shareName(words.sharing, tree, null) : null;
  const values = { name: named(who.name) };
  return (
    <View style={styles.note} testID="owner-confirm">
      <View style={styles.stack}>
        <Heading>
          {space
            ? filled(w.confirmTitle, { ...values, space: named(space) })
            : filled(w.confirmTitleNoSpace, values)}
        </Heading>
        <Line muted>{filled(w.confirmAbout, values)}</Line>
        {who.email ? (
          <>
            <Text style={styles.bold}>{words.sharing.email}</Text>
            <Text style={styles.line}>{named(who.email)}</Text>
          </>
        ) : null}
        <Text style={styles.bold}>{w.theirKey}</Text>
        <Text style={styles.mono} selectable testID="owner-confirm-fingerprint">
          {library.sharing.fingerprint(adder)}
        </Text>
        <Text style={styles.bold}>{w.inContacts}</Text>
        {who.pinned ? (
          <Line>
            {filled(who.pinned.checked ? w.sinceChecked : w.sinceUnchecked, {
              when: dayTime(who.pinned.at),
            })}
          </Line>
        ) : (
          <View style={styles.buttons}>
            <NewMark words={words} />
            <Line>{w.neverSeen}</Line>
          </View>
        )}
        <Line muted>{w.confirmLater}</Line>
        {error && <Problem>{error}</Problem>}
        <View style={styles.buttons}>
          <Button
            testID="owner-confirm-go"
            label={w.confirm}
            busy={busy}
            onPress={() =>
              void run(async () => {
                await library.owner.confirmOwner(ctx, { spaceId, adder });
                await refreshAccess(queries, tools, spaceId);
              })
            }
          />
          <Button
            testID="owner-confirm-later"
            quiet
            disabled={busy}
            label={words.sharing.notNow}
            onPress={close}
          />
        </View>
      </View>
    </View>
  );
}

/**
 * Where a sharing screen says the person hasn't confirmed who added them:
 * the question itself, or, once put off, the note with **Confirm who added
 * you**, which asks it again, as the web's Members page does.
 */
export function ConfirmFirst({
  tools,
  spaceId,
  tree,
  note,
}: {
  tools: PagesTools;
  spaceId: SpaceId;
  tree: Tree | undefined;
  /** What the screen waits on, as "Confirm who made you an owner … before managing its groups". */
  note: string;
}) {
  const styles = useStyles();
  const later = usePutOff(tools.ctx, spaceId);
  if (!later) return <OwnerConfirm tools={tools} spaceId={spaceId} tree={tree} />;
  return (
    <View style={styles.stack}>
      <Note>{note}</Note>
      <View style={styles.buttons}>
        <Button
          testID="owner-confirm-ask"
          quiet
          label={tools.words.ownerWork.confirmAdder}
          onPress={() => askAgain(tools.ctx, spaceId)}
        />
      </View>
    </View>
  );
}
