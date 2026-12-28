// A row of a space's tree (#1245, restyled for #1501): flat on the screen's
// background, with no card or divider. A folder shows its look and name,
// and how many pages are under it; on the space's own screen a tap opens or
// closes it in place, and on a folder's own screen it opens that folder's.
// A page shows its picture, or a page icon, and its title, with a Draft
// pill when nothing of it is published, a dot for changes readers don't
// see yet, and the marks for a public link and for a change waiting here,
// or stopped here until the person chooses.
import { Ionicons } from '@expo/vector-icons';
import type { SpaceId } from '@wikistow/contracts';
import { Platform, Pressable, Text, View } from 'react-native';
import { isolated, type NodeRow } from '../pages';
import type { TreeRow } from '../tree-rows';
import { space, themed, useColors } from '../theme';
import { filled } from '../words';
import type { MenuEntry } from '../header-menu';
import { heldRow, HoldMenu } from './context-menu';
import { usePageIcon } from './page-icon';
import type { PagesTools } from './PagesTab';
import { Picture, SymbolIcon } from './Picture';
import { PublicMarker } from './public-marker';

/** How far each level under an open folder is indented, as the web's tree indents. */
const INDENT = 20;
/** The most levels indented: deeper ones line up with the last. */
const MOST_INDENTS = 4;

export function TreeItem({
  tools,
  row,
  spaceId,
  inPlace,
  onPress,
  onLongPress,
  menu,
  publicLink = false,
}: {
  tools: PagesTools;
  row: TreeRow;
  /** The space it is in, whose tree a page's image icon is read for (#1440). */
  spaceId: SpaceId;
  /**
   * A folder opens and closes in place, as on the space's own screen
   * (#1501), rather than opening its own screen.
   */
  inPlace: boolean;
  onPress: () => void;
  /** Its sheet of actions (#1241), also a screen reader's action on the row. */
  onLongPress: () => void;
  /** The same actions as iOS's own menu (`HoldMenu`), which a press and hold opens there. */
  menu: () => readonly (readonly MenuEntry[])[];
  /** A page with a public link, which a globe marks (#1356). */
  publicLink?: boolean;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { words } = tools;
  const marks = words.treeExtras;
  const folder = row.kind === 'folder';
  const actionsLabel = filled(words.manage.actionsFor, { name: isolated(row.name) });
  return (
    <HoldMenu scope={row.id} sections={menu} open={onPress}>
      <Pressable
        testID={`${row.kind}-${row.id}`}
        accessibilityRole="button"
        accessibilityLabel={[
          row.name,
          ...(folder ? [filled(words.spaceHome.pageCount, { count: String(row.pages) })] : []),
          ...(publicLink ? [words.pageLinks.marker] : []),
          ...(row.stopped ? [words.edit.needsChoice] : row.onDevice ? [marks.onDevice] : []),
          ...(row.draft ? [words.pageView.draft] : row.unpublished ? [marks.unpublished] : []),
        ].join(', ')}
        {...(folder && inPlace && { accessibilityState: { expanded: row.open } })}
        // iOS reads an unlabelled `activate` out as an English action of its own:
        // there the row's press stays the press, and only the sheet is added.
        accessibilityActions={
          Platform.OS === 'ios'
            ? [{ name: 'longpress', label: actionsLabel }]
            : [{ name: 'activate' }, { name: 'longpress', label: actionsLabel }]
        }
        onAccessibilityAction={({ nativeEvent }) =>
          nativeEvent.actionName === 'longpress' ? onLongPress() : onPress()
        }
        onPress={onPress}
        onLongPress={heldRow(onLongPress)}
        style={({ pressed }) => [
          styles.row,
          // Under an open folder, as the web's tree indents it. Only so far,
          // so a page deep down still has room for its name.
          row.level > 0 && {
            paddingStart: space.medium + Math.min(row.level, MOST_INDENTS) * INDENT,
          },
          pressed && styles.pressed,
        ]}
      >
        <NodePicture tools={tools} spaceId={spaceId} row={row} />
        <View style={styles.title}>
          <Text style={[styles.name, folder && styles.folderName]} numberOfLines={2}>
            {row.name}
          </Text>
          {/* Nothing of it published yet, as the mockup's pill says (#1501). */}
          {row.draft && (
            <View testID={`draft-${row.id}`} style={styles.pill}>
              <Text style={styles.pillText}>{words.pageView.draft}</Text>
            </View>
          )}
        </View>
        {publicLink && <PublicMarker id={row.id} label={words.pageLinks.marker} />}
        {/* Saved on this phone, not sent yet, as the web's `OnDeviceMarker`;
            or stopped, until the person chooses (#1728). */}
        {row.stopped ? (
          <Ionicons
            testID={`needs-choice-${row.id}`}
            name="alert-circle-outline"
            size={18}
            color={colors.problem}
          />
        ) : (
          row.onDevice && (
            <Ionicons
              testID={`on-device-${row.id}`}
              name="cloud-upload-outline"
              size={16}
              color={colors.muted}
            />
          )
        )}
        {/* Published, with changes readers don't see yet: the web's draft dot. */}
        {row.unpublished && !row.draft && (
          <View testID={`unpublished-${row.id}`} style={styles.draftDot} />
        )}
        {folder && (
          <Text testID={`count-${row.id}`} style={styles.count}>
            {row.pages}
          </Text>
        )}
        {folder && !inPlace && <Ionicons name="chevron-forward" size={18} color={colors.muted} />}
      </Pressable>
    </HoldMenu>
  );
}

/** A folder's look on its tint, or a page's image, icon or emoji, else a page icon, as a row shows it. */
export function NodePicture({
  tools,
  spaceId,
  row,
}: {
  tools: PagesTools;
  spaceId: SpaceId;
  row: NodeRow;
}) {
  const colors = useColors();
  const styles = useStyles();
  // A page's own image, as the web's sidebar draws it (#1440).
  const pageImage = usePageIcon(
    tools,
    spaceId,
    row.kind === 'page' ? row.id : null,
    row.kind === 'page' ? row.icon : null,
  );
  return row.kind === 'folder' ? (
    <View style={[styles.folderTile, { backgroundColor: colors.folder[row.tint] }]}>
      <Picture
        image={row.image}
        symbol={row.symbol}
        size={18}
        emoji={<Text style={styles.folderEmoji}>{row.emoji}</Text>}
      />
    </View>
  ) : (
    <View style={styles.icon}>
      {/* A page's image in a badge of the emoji's size. */}
      <View style={pageImage !== null ? styles.pageImage : undefined}>
        <Picture
          image={pageImage}
          symbol={row.symbol}
          size={20}
          emoji={
            row.emoji ? (
              <Text style={styles.emoji}>{row.emoji}</Text>
            ) : (
              <SymbolIcon
                name="file-text"
                size={20}
                colour={colors.muted}
                fallback={<Ionicons name="document-text-outline" size={20} color={colors.muted} />}
              />
            )
          }
        />
      </View>
    </View>
  );
}

const useStyles = themed((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.small + 4,
    minHeight: 44,
    paddingHorizontal: space.medium,
    paddingVertical: 6,
    borderRadius: 10,
  },
  pressed: { backgroundColor: colors.card },
  folderTile: {
    width: 26,
    height: 26,
    borderRadius: 7,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  folderEmoji: { fontSize: 15 },
  icon: { width: 26, alignItems: 'center' },
  pageImage: { width: 22, height: 22, borderRadius: 4, overflow: 'hidden' },
  emoji: { fontSize: 18 },
  title: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: space.small,
  },
  name: { flexShrink: 1, fontSize: 16, color: colors.foreground },
  folderName: { fontWeight: '600' },
  pill: {
    paddingHorizontal: 7,
    paddingVertical: 1,
    borderRadius: 999,
    backgroundColor: colors.draft,
  },
  pillText: { fontSize: 12, fontWeight: '700', color: colors.onDraft },
  // The web's tree marker for unpublished changes (`--draft-dot`).
  draftDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.draftDot },
  count: { fontSize: 14, color: colors.muted, fontVariant: ['tabular-nums'] },
}));
