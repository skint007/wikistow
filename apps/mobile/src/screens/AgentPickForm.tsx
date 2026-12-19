// Picking a folder, or a space, for an agent (#1266), as the web's
// `PickForm`: a space, then a place in it, then the access, never more than
// the person's own there. A place in the owner region is explained as
// becoming a share.
import { Ionicons } from '@expo/vector-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { accessUpTo, ancestorsOf, placesIn, type Place } from '@wikistow/client/agent-model';
import { grantOf, type Access } from '@wikistow/client/sharing-model';
import type { FolderId, ShareId, SpaceId } from '@wikistow/contracts';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { agentAccessLabel, placeLabel, spaceChoices } from '../agents';
import { openedName, shown } from '../pages';
import { useColors } from '../theme';
import { filled } from '../words';
import { Button, Problem } from './parts';
import { sharedOptions, spacesOptions, treeOptions, type PagesTools } from './PagesTab';
import { Line, Note, useStyles, useOwnerStanding, type Choice } from './sharing-parts';

/** A folder or space picked for an agent, with its access, and how it is named on screen. */
export type ChosenPick = {
  spaceId: SpaceId;
  folderId: FolderId | null;
  role: 'reader' | 'editor';
  canPublish: boolean;
  newShare: boolean;
  /** The share it is in; null for a new share. One pick per share. */
  shareId: ShareId | null;
  path: string[];
  /** The folders above it, for telling nested picks apart (`withPick`). */
  ancestors: FolderId[];
};

type Sheet = (title: string, choices: Choice[]) => void;

/** A value to change from a sheet of choices, as the web's pickers. */
export function SheetChoice({
  label,
  value,
  disabled = false,
  testID,
  onPress,
}: {
  label: string;
  value: string;
  disabled?: boolean;
  testID: string;
  onPress: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <View style={styles.stack}>
      <Text style={[styles.line, styles.bold]}>{label}</Text>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${value}`}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onPress}
        style={({ pressed }) => [styles.access, (pressed || disabled) && styles.dimmed]}
      >
        <Text style={[styles.accessLabel, styles.shrink]}>{value}</Text>
        <Ionicons name="chevron-down" size={14} color={colors.primary} />
      </Pressable>
    </View>
  );
}

/**
 * The spaces this person can pick in, each named so two can be told apart
 * (`spaceChoices`), with the lists they come from.
 */
export function useSpaceChoices(tools: PagesTools) {
  const { words } = tools;
  const w = words.agents;
  const queries = useQueryClient();
  const spaces = useQuery(spacesOptions(tools, queries));
  const shared = useQuery(sharedOptions(tools));
  const options = useMemo(
    () =>
      spaceChoices(
        w,
        words.sharing.listSeparator,
        (spaces.data ?? []).map((space) => ({
          id: space.id,
          name: openedName(space.metadata),
        })),
        (shared.data ?? []).map((item) => ({
          spaceId: item.share.spaceId,
          shareId: item.share.shareId,
          root: openedName(item.root),
          by: item.sharedBy?.label ?? null,
        })),
      ).map((option) => ({ ...option, name: shown(option.name) })),
    [spaces.data, shared.data, w, words.sharing.listSeparator],
  );
  return { options, spaces, shared };
}

/** Offer `allowed` accesses in a sheet, as the web's `AgentAccessPicker`. */
export function accessSheet(
  tools: PagesTools,
  sheet: Sheet,
  title: string,
  value: Access,
  allowed: readonly Access[],
  onChange: (access: Access) => void,
  testID: string,
) {
  const w = tools.words.agents;
  sheet(
    title,
    allowed.map((access) => ({
      id: `${testID}-${access}`,
      label: access === value ? `✓ ${agentAccessLabel(w, access)}` : agentAccessLabel(w, access),
      run: () => onChange(access),
    })),
  );
}

export function PickForm({
  tools,
  sheet,
  submitLabel,
  disabled = false,
  onPick,
}: {
  tools: PagesTools;
  sheet: Sheet;
  submitLabel?: string;
  disabled?: boolean;
  onPick: (pick: ChosenPick) => void;
}) {
  const styles = useStyles();
  const { words } = tools;
  const w = words.agents;
  const { options, spaces, shared } = useSpaceChoices(tools);
  // The space picked, by ID: until the person picks, the first shown once
  // both lists are in, kept once shown, so a space added meanwhile doesn't
  // take its place. If a refetch no longer lists it, nothing is picked.
  const [spaceId, setSpaceId] = useState<SpaceId | null>(null);
  const first = spaces.isPending || shared.isPending ? undefined : options[0];
  useEffect(() => {
    if (spaceId === null && first) setSpaceId(first.spaceId as SpaceId);
  }, [spaceId, first]);
  const chosen = options.find((s) => s.spaceId === spaceId) ?? null;
  // The folder picked, and the access, kept here so they outlast the space
  // going from the list and coming back.
  const [picked, setPicked] = useState<FolderId | null | undefined>(undefined);
  const [access, setAccess] = useState<Access>('reader');
  const settled = (list: typeof spaces | typeof shared) => list.data !== undefined || list.isError;
  const nowhere = settled(spaces) && settled(shared) && options.length === 0;
  const failed = spaces.isError || shared.isError;

  return (
    <View style={[styles.note, styles.stack]} testID="agent-pick-form">
      {nowhere && !failed && <Line muted>{w.pickNowhere}</Line>}
      {failed && <Problem>{w.pickSpacesFailed}</Problem>}
      {!nowhere && (
        <SheetChoice
          testID="agent-pick-space"
          label={w.pickSpace}
          value={chosen?.name ?? w.pickChooseSpace}
          disabled={disabled || spaceId === null}
          onPress={() =>
            sheet(
              w.pickSpace,
              options.map((option) => ({
                id: `space-${option.spaceId}`,
                label: option.spaceId === spaceId ? `✓ ${option.name}` : option.name,
                run: () => {
                  // The space already chosen keeps its folder and access, as on the web.
                  if (option.spaceId === spaceId) return;
                  setSpaceId(option.spaceId as SpaceId);
                  setPicked(undefined);
                  setAccess('reader');
                },
              })),
            )
          }
        />
      )}
      {spaceId !== null && !chosen && <Problem>{w.pickSpaceGone}</Problem>}
      {chosen && (
        <PlaceInSpace
          key={chosen.spaceId}
          tools={tools}
          sheet={sheet}
          spaceId={chosen.spaceId as SpaceId}
          picked={picked}
          onPicked={setPicked}
          access={access}
          onAccess={setAccess}
          submitLabel={submitLabel ?? w.pickAdd}
          disabled={disabled}
          onPick={onPick}
        />
      )}
    </View>
  );
}

function PlaceInSpace({
  tools,
  sheet,
  spaceId,
  picked,
  onPicked,
  access,
  onAccess,
  submitLabel,
  disabled,
  onPick,
}: {
  tools: PagesTools;
  sheet: Sheet;
  spaceId: SpaceId;
  /** The folder picked, by ID (null for the whole space); undefined until something is shown picked. */
  picked: FolderId | null | undefined;
  onPicked: (folderId: FolderId | null) => void;
  access: Access;
  onAccess: (access: Access) => void;
  submitLabel: string;
  disabled: boolean;
  onPick: (pick: ChosenPick) => void;
}) {
  const w = tools.words.agents;
  const treeLoad = useQuery(treeOptions(tools, spaceId));
  const tree = treeLoad.data;
  const standing = useOwnerStanding(tools, spaceId, tree);
  const found = useMemo(
    () =>
      tree
        ? placesIn(
            {
              shares: tree.shares,
              folders: tree.folders.map((f) => ({
                id: f.id,
                parentId: f.parentId,
                name: openedName(f.metadata),
              })),
            },
            {
              owner: standing === 'owner',
              spaceName: openedName(tree.space?.metadata ?? null),
              spaceOpened: !!tree.space?.metadata,
            },
          )
        : null,
    [tree, standing],
  );
  // The folder picked, by ID: until the person picks, the first shown, kept
  // once shown. If a refetch no longer offers it, nothing is picked: the
  // first place may be the whole space, a far wider grant.
  const first = standing === 'owner' || standing === null ? found?.places[0] : undefined;
  useEffect(() => {
    if (picked === undefined && first) onPicked(first.folderId);
  }, [picked, first, onPicked]);
  if (treeLoad.isError) return <Problem>{w.pickFoldersFailed}</Problem>;
  if (standing === 'checking' || !found) return <Line muted>{w.pickLooking}</Line>;
  if (standing === 'unconfirmed') return <Line muted>{w.pickUnconfirmed}</Line>;
  const { places, unpickable } = found;
  if (places.length === 0) return <Line muted>{w.pickNothing}</Line>;
  const place: Place<FolderId> | undefined =
    picked === undefined ? places[0] : places.find((p) => p.folderId === picked);
  // While nothing is picked, the access shows as chosen, so it can't come back changed.
  const allowed = accessUpTo(place?.max ?? 'publisher');
  const shownAccess = allowed.includes(access) ? access : 'reader';
  const label = (p: { folderId: string | null; path: readonly string[]; newShare: boolean }) =>
    shown(placeLabel(w, p));
  const plainPath = (p: { path: readonly string[] }) =>
    p.path.length === 0 ? w.pickEverything : shown(p.path.join(' › '));

  return (
    <>
      <SheetChoice
        testID="agent-pick-place"
        label={w.pickFolder}
        value={place ? label(place) : w.pickChooseFolder}
        disabled={disabled}
        onPress={() =>
          sheet(
            w.pickFolder,
            places.map((p) => ({
              id: `place-${p.folderId ?? 'space'}`,
              label: p === place ? `✓ ${label(p)}` : label(p),
              run: () => onPicked(p.folderId),
            })),
          )
        }
      />
      {!place && <Problem>{w.pickFolderGone}</Problem>}
      {place?.newShare && (
        <Note>
          {filled(w.pickNewShare, {
            name: place.path.length > 0 ? shown(place.path.at(-1) ?? '') : w.pickThisSpace,
          })}
        </Note>
      )}
      {unpickable.length > 0 && (
        <Line muted>
          {filled(w.pickUnpickable, {
            places: unpickable
              .map((u) => (u.folderId === null ? w.pickTheWholeSpace : plainPath(u)))
              .join(tools.words.sharing.listSeparator),
          })}
        </Line>
      )}
      <SheetChoice
        testID="agent-pick-access"
        label={w.pickAccess}
        value={agentAccessLabel(w, shownAccess)}
        disabled={disabled || !place}
        onPress={() =>
          accessSheet(tools, sheet, w.pickAccess, shownAccess, allowed, onAccess, 'agent-pick')
        }
      />
      <Line muted>{place?.newShare === false ? w.pickAccessNoteShared : w.pickAccessNote}</Line>
      {place && place.max !== 'publisher' && (
        <Line muted>{place.max === 'reader' ? w.pickMaxReader : w.pickMaxEditor}</Line>
      )}
      <Button
        testID="agent-pick-add"
        quiet
        label={submitLabel}
        disabled={disabled || !place}
        onPress={() =>
          place &&
          tree &&
          onPick({
            spaceId,
            folderId: place.folderId,
            ...grantOf(shownAccess),
            newShare: place.newShare,
            shareId: place.shareId as ShareId | null,
            path: place.path,
            ancestors: ancestorsOf(tree.folders, place.folderId),
          })
        }
      />
    </>
  );
}
