// The emoji picker, as the web's (`packages/ui/src/page/cover/emoji-picker.tsx`):
// a search box over the bundled list, in its groups, that spaces, folders
// and pages share, and a tab for an icon of the icon set where one can be
// chosen (#1363). Picking closes it.
import { EMOJI_GROUPS, parseGroups, searchEmoji, type EmojiEntry } from '@wikistow/client/emoji';
import { useMemo, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Pressable,
  SectionList,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { noteActivity } from '../activity';
import { space, themed, useColors } from '../theme';
import type { Words } from '../words';
import { IconGrid, type SymbolChoice } from './IconGrid';
import { ImageTab, type ImageChoice } from './ImageTab';
import { Button } from './parts';

// Parsed once, on first use: the list is about 1,900 emoji.
let groups: ReturnType<typeof parseGroups> | null = null;
const allGroups = () => (groups ??= parseGroups(EMOJI_GROUPS));

// Each group by the title the bundled list gives it, in the phone's words.
const GROUP_KEYS = {
  Smileys: 'smileys',
  People: 'people',
  'Animals and nature': 'animals',
  'Food and drink': 'food',
  'Travel and places': 'travel',
  Activities: 'activities',
  Objects: 'objects',
  Symbols: 'symbols',
  Flags: 'flags',
  Results: 'results',
} as const;

const groupTitle = (words: Words, title: string) =>
  Object.hasOwn(GROUP_KEYS, title)
    ? words.emoji[GROUP_KEYS[title as keyof typeof GROUP_KEYS]]
    : title;

const COLUMNS = 8;

/** The groups for `query`, each in rows of `COLUMNS`, as a `SectionList` draws them. */
export function emojiSections(words: Words, query: string) {
  return searchEmoji(allGroups(), query)
    .filter((group) => group.entries.length > 0)
    .map((group) => {
      const rows: EmojiEntry[][] = [];
      for (let at = 0; at < group.entries.length; at += COLUMNS) {
        rows.push(group.entries.slice(at, at + COLUMNS));
      }
      return { key: group.title, title: groupTitle(words, group.title), data: rows };
    });
}

// Each named by the phone's `symbols` words.
type Tab = 'emoji' | 'icons' | 'image';

/**
 * The emoji picker in a sheet from the bottom: a search over the bundled
 * list, its matches or every group, and Remove emoji while there is one and
 * `onRemove` is given. Given `symbol` and `image`, tabs offer the icon set
 * and an image of the person's too, and it opens on the kind in use, as the
 * web's. Picking or removing closes it.
 */
export function EmojiSheet({
  words,
  current,
  onPick,
  onRemove,
  symbol,
  image,
  onClose,
}: {
  words: Words;
  current: string | null;
  onPick: (emoji: string) => void;
  onRemove?: () => void;
  /** The Icons tab's: offered only where an icon can be chosen. */
  symbol?: SymbolChoice;
  /** The Image tab's: offered only where an image can be chosen. */
  image?: ImageChoice;
  onClose: () => void;
}) {
  const styles = useStyles();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const tabs: Tab[] = [
    'emoji',
    ...(symbol ? ['icons' as const] : []),
    ...(image ? ['image' as const] : []),
  ];
  const [tab, setTab] = useState<Tab>(
    image && (image.current || image.onRemove) ? 'image' : symbol?.current ? 'icons' : 'emoji',
  );
  const [query, setQuery] = useState('');
  const sections = useMemo(() => emojiSections(words, query), [words, query]);
  const first = sections[0]?.data[0]?.[0];
  const pick = (emoji: string) => {
    onPick(emoji);
    onClose();
  };
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.backdrop} behavior="padding">
        <Pressable style={styles.grow} accessibilityLabel={words.edit.cancel} onPress={onClose} />
        <View
          testID="emoji-sheet"
          style={[styles.sheet, { paddingBottom: insets.bottom + space.medium }]}
          accessibilityViewIsModal
        >
          <View style={styles.header}>
            <Text style={styles.title} accessibilityRole="header">
              {tabs.length > 1 ? words.symbols.tabs : words.emoji.title}
            </Text>
            <Pressable
              testID="emoji-close"
              accessibilityRole="button"
              onPress={onClose}
              style={styles.close}
            >
              <Text style={styles.closeLabel}>{words.edit.cancel}</Text>
            </Pressable>
          </View>
          {tabs.length > 1 && (
            <View style={styles.tabs} accessibilityRole="tablist">
              {tabs.map((kind) => (
                <Pressable
                  key={kind}
                  testID={`picker-tab-${kind}`}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: kind === tab }}
                  onPress={() => setTab(kind)}
                  style={[styles.tab, kind === tab && styles.tabChosen]}
                >
                  <Text style={[styles.tabLabel, kind === tab && styles.tabLabelChosen]}>
                    {kind === 'emoji'
                      ? words.symbols.tabEmoji
                      : kind === 'icons'
                        ? words.symbols.tabIcons
                        : words.pictures.tabImage}
                  </Text>
                </Pressable>
              ))}
            </View>
          )}
          {symbol && tab === 'icons' ? (
            <IconGrid words={words} choice={symbol} onDone={onClose} />
          ) : image && tab === 'image' ? (
            <ImageTab words={words} choice={image} onDone={onClose} />
          ) : (
            <>
              <TextInput
                testID="emoji-search"
                style={styles.input}
                value={query}
                onChangeText={(text) => {
                  // Typing is someone using the app, for locking when idle.
                  noteActivity();
                  setQuery(text);
                }}
                placeholder={words.emoji.search}
                placeholderTextColor={colors.muted}
                accessibilityLabel={words.emoji.search}
                autoCorrect={false}
                autoCapitalize="none"
                returnKeyType="done"
                // Enter picks the first match, as the web's search box does.
                onSubmitEditing={() => first && pick(first.emoji)}
              />
              <SectionList
                style={styles.list}
                sections={sections}
                keyExtractor={(row) => row.map((entry) => entry.emoji).join('')}
                keyboardShouldPersistTaps="handled"
                initialNumToRender={12}
                stickySectionHeadersEnabled={false}
                renderSectionHeader={({ section }) => (
                  <Text style={styles.group} accessibilityRole="header">
                    {section.title}
                  </Text>
                )}
                renderItem={({ item }) => (
                  <View style={styles.row}>
                    {item.map((entry) => (
                      <Pressable
                        key={entry.emoji}
                        testID={`emoji-${entry.emoji}`}
                        accessibilityRole="button"
                        accessibilityLabel={entry.words}
                        accessibilityState={{ selected: entry.emoji === current }}
                        onPress={() => pick(entry.emoji)}
                        style={({ pressed }) => [
                          styles.cell,
                          entry.emoji === current && styles.current,
                          pressed && styles.pressed,
                        ]}
                      >
                        <Text style={styles.emoji}>{entry.emoji}</Text>
                      </Pressable>
                    ))}
                  </View>
                )}
                ListEmptyComponent={<Text style={styles.none}>{words.emoji.none}</Text>}
              />
              {current && onRemove && (
                <Button
                  testID="emoji-remove"
                  quiet
                  label={words.emoji.remove}
                  onPress={() => {
                    onRemove();
                    onClose();
                  }}
                />
              )}
            </>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const useStyles = themed((colors) => ({
  backdrop: { flex: 1, backgroundColor: 'rgba(0, 0, 0, 0.4)' },
  grow: { flex: 1 },
  sheet: {
    height: '75%',
    backgroundColor: colors.card,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingHorizontal: space.medium,
    paddingTop: space.medium,
    gap: space.small,
  },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.small },
  title: { flex: 1, fontSize: 20, fontWeight: '800', color: colors.foreground },
  close: { minHeight: 44, justifyContent: 'center', paddingHorizontal: space.small },
  closeLabel: { fontSize: 17, fontWeight: '600', color: colors.primary },
  input: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
    paddingHorizontal: space.medium,
    fontSize: 16,
    color: colors.foreground,
  },
  list: { flex: 1 },
  group: {
    fontSize: 13,
    fontWeight: '700',
    color: colors.muted,
    marginTop: space.small,
    marginBottom: 4,
  },
  row: { flexDirection: 'row' },
  cell: {
    width: `${100 / COLUMNS}%`,
    aspectRatio: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 8,
  },
  current: { backgroundColor: colors.border },
  pressed: { backgroundColor: colors.background },
  emoji: { fontSize: 26 },
  none: { fontSize: 15, color: colors.muted, textAlign: 'center', padding: space.large },
  tabs: {
    flexDirection: 'row',
    alignSelf: 'flex-start',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 2,
  },
  tab: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: space.medium,
    borderRadius: 8,
  },
  tabChosen: { backgroundColor: colors.background },
  tabLabel: { fontSize: 15, fontWeight: '700', color: colors.muted },
  tabLabelChosen: { color: colors.foreground },
}));
