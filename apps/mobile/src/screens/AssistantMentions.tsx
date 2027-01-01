// Pages and folders referred to with `@` in the assistant (#1982), as the
// web's page chat has them: the list over the message box, the badges over
// it of those chosen, and the badges in a message sent. The phone's text
// box can't hold a badge, so there each is its name in the text, colored,
// which the client library keeps whole (`MentionDraft`).
import type { Mention } from '@wikistow/client/assistant';
import { useEffect } from 'react';
import { AccessibilityInfo, Alert, Pressable, ScrollView, Text, View } from 'react-native';
import { mentionPath, mentionRow } from '../assistant';
import { isolated } from '../pages';
import { space, themed } from '../theme';
import type { Words } from '../words';
import type { PagesTools } from './PagesTab';
import { useStyles as useParts } from './sharing-parts';
import { NodePicture } from './TreeItem';

/** A page's or folder's own picture, as its row in the tree has it, at `size`. */
function MentionPicture({
  tools,
  mention,
  size,
}: {
  tools: PagesTools;
  mention: Mention;
  size: number;
}) {
  const styles = useStyles();
  // The tree's picture is drawn for 26 points.
  return (
    <View
      style={[styles.picture, { width: size, height: size }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View style={{ transform: [{ scale: size / 26 }] }}>
        <NodePicture
          tools={tools}
          spaceId={mention.spaceId}
          row={mentionRow(mention, tools.words)}
        />
      </View>
    </View>
  );
}

/** What the list shows: those to choose from, or `status` in their place. */
export type MentionChoices = { options: readonly Mention[]; status: string | null };

/** The pages and folders an `@` offers, over the message box, each with where it is. */
export function MentionList({
  tools,
  choices,
  onPick,
}: {
  tools: PagesTools;
  choices: MentionChoices;
  onPick: (mention: Mention) => void;
}) {
  const parts = useParts();
  const styles = useStyles();
  const { options, status } = choices;
  const label = tools.words.assistant.mentionList;
  const offered = options.length > 0;
  // Said as it opens, as the focus stays in the message box.
  useEffect(() => {
    if (offered) AccessibilityInfo.announceForAccessibility(label);
  }, [offered, label]);
  return (
    <View style={styles.list}>
      {status !== null && (
        <Text style={[parts.small, styles.status]} accessibilityLiveRegion="polite">
          {status}
        </Text>
      )}
      {options.length > 0 && (
        <ScrollView keyboardShouldPersistTaps="always" testID="assistant-mentions">
          {options.map((mention) => {
            const row = mentionRow(mention, tools.words);
            const where = mentionPath(mention, tools.words).slice(0, -1).join(' / ');
            return (
              <Pressable
                key={`${mention.kind}:${mention.id}`}
                testID={`mention-${row.name}`}
                accessibilityRole="button"
                accessibilityLabel={`${row.name}, ${where}`}
                onPress={() => onPick(mention)}
                style={({ pressed }) => [styles.option, pressed && styles.pressed]}
              >
                <MentionPicture tools={tools} mention={mention} size={22} />
                <View style={styles.names}>
                  <Text style={[parts.line, parts.bold]} numberOfLines={1}>
                    {row.name}
                  </Text>
                  <Text style={parts.small}>{where}</Text>
                </View>
              </Pressable>
            );
          })}
        </ScrollView>
      )}
    </View>
  );
}

/** Says a badge's full path, as the web's hint does, with `open` to go there. */
export function sayPath(words: Words, mention: Mention, open: (() => void) | null) {
  const path = mentionPath(mention, words);
  Alert.alert(
    path.at(-1) ?? '',
    path.map(isolated).join(' / '),
    [
      ...(open
        ? [
            {
              text: mention.kind === 'page' ? words.assistant.openPage : words.assistant.openFolder,
              onPress: open,
            },
          ]
        : []),
      { text: words.assistant.closePath, style: 'cancel' as const },
    ],
    { cancelable: true },
  );
}

/**
 * One badge: its picture and name. A tap says its full path, and offers to
 * open it. `inText`, it stands in a line of a message's text.
 */
export function MentionBadge({
  tools,
  mention,
  open = null,
  inText = false,
  onHold,
}: {
  tools: PagesTools;
  mention: Mention;
  open?: (() => void) | null;
  inText?: boolean;
  /** A press and hold on it, as on the message it is in. */
  onHold?: () => void;
}) {
  const styles = useStyles();
  const { name } = mentionRow(mention, tools.words);
  return (
    <Pressable
      testID={`mention-badge-${name}`}
      accessibilityRole="button"
      accessibilityLabel={name}
      accessibilityHint={mentionPath(mention, tools.words).join(' / ')}
      hitSlop={6}
      onPress={() => sayPath(tools.words, mention, open)}
      onLongPress={onHold}
      style={({ pressed }) => [
        styles.badge,
        inText && styles.inText,
        pressed && styles.badgePressed,
      ]}
    >
      <MentionPicture tools={tools} mention={mention} size={16} />
      <Text style={styles.badgeName} numberOfLines={1}>
        {name}
      </Text>
    </Pressable>
  );
}

/** The badges of those chosen so far, over the message box, where the text only colors their names. */
export function ChosenMentions({
  tools,
  mentions,
}: {
  tools: PagesTools;
  mentions: readonly Mention[];
}) {
  const styles = useStyles();
  if (mentions.length === 0) return null;
  return (
    <ScrollView
      horizontal
      keyboardShouldPersistTaps="always"
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.chosen}
      testID="assistant-chosen"
    >
      {mentions.map((mention) => (
        <MentionBadge key={`${mention.kind}:${mention.id}`} tools={tools} mention={mention} />
      ))}
    </ScrollView>
  );
}

const useStyles = themed((colors) => ({
  picture: { alignItems: 'center', justifyContent: 'center' },
  list: {
    flexShrink: 1,
    maxHeight: 232,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    overflow: 'hidden',
  },
  status: { padding: space.small + 4 },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.small + 2,
    minHeight: 48,
    paddingHorizontal: space.small + 4,
    paddingVertical: 6,
  },
  pressed: { backgroundColor: colors.background },
  names: { flex: 1 },
  chosen: { gap: 6, paddingVertical: 2 },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    maxWidth: 240,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  // A view in a line of text stands on its baseline: moved down to sit in the line.
  inText: { height: 22, paddingVertical: 0, transform: [{ translateY: 5 }] },
  badgePressed: { opacity: 0.6 },
  badgeName: { flexShrink: 1, fontSize: 14, fontWeight: '700', color: colors.primary },
}));
