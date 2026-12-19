// What's new (#1275), reached from the You tab, as the web's account menu
// opens its page: every release's highlights from CHANGELOG.md, newest
// first, the newest open and the rest a tap away, found by a version, a
// date or words in them, with This version and Prerelease marked.
import { Ionicons } from '@expo/vector-icons';
import { highlightMatches, highlightParts, REPOSITORY } from '@wikistow/client/whats-new';
import { useMemo, useState } from 'react';
import { FlatList, Modal, Platform, Pressable, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { version } from '../../package.json';
import { noteActivity } from '../activity';
import { changelogReleases } from '../changelog';
import { space, themed, useColors } from '../theme';
import { categoryText, listedFor, releaseDay, type Listed } from '../whats-new';
import { filled, type Words } from '../words';

// A build between releases adds its commit, as `0.5.0+5b9e5ec4`.
const installed = version.split('+')[0];

/** The You tab's row that opens What's new, beside the app's version. */
export function WhatsNewRow({
  words,
  openInBrowser,
}: {
  words: Words;
  openInBrowser: (url: string) => Promise<void>;
}) {
  const styles = useStyles();
  const colors = useColors();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable
        testID="whats-new"
        accessibilityRole="button"
        onPress={() => setOpen(true)}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      >
        <Ionicons name="sparkles-outline" size={20} color={colors.primary} />
        <Text style={styles.rowText}>{words.whatsNew.title}</Text>
        <Ionicons name="chevron-forward" size={18} color={colors.muted} />
      </Pressable>
      {open && (
        <WhatsNew words={words} openInBrowser={openInBrowser} close={() => setOpen(false)} />
      )}
    </>
  );
}

function WhatsNew({
  words,
  openInBrowser,
  close,
}: {
  words: Words;
  openInBrowser: (url: string) => Promise<void>;
  close: () => void;
}) {
  const styles = useStyles();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const releases = changelogReleases();
  const [query, setQuery] = useState('');
  // The newest open, as the web's; the rest a tap away.
  const [open, setOpen] = useState<ReadonlySet<string>>(
    () => new Set(releases.slice(0, 1).map((release) => release.version)),
  );
  const listed = useMemo(
    () => listedFor(releases, query, (date) => releaseDay(date)),
    [releases, query],
  );
  // Releases found by their highlights open to show them; one closed by
  // hand stays closed until the search changes.
  const [shut, setShut] = useState<{ query: string; versions: ReadonlySet<string> }>({
    query: '',
    versions: new Set(),
  });
  const shutNow = shut.query === query ? shut.versions : new Set<string>();
  const isOpen = (item: Listed) =>
    item.words.length > 0 ? !shutNow.has(item.release.version) : open.has(item.release.version);
  const toggleFound = (shown: string) => {
    const next = new Set(shutNow);
    if (next.has(shown)) next.delete(shown);
    else next.add(shown);
    setShut({ query, versions: next });
  };
  const toggle = (shown: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (next.has(shown)) next.delete(shown);
      else next.add(shown);
      return next;
    });
  const typed = query.trim() !== '';
  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle={Platform.OS === 'ios' ? 'pageSheet' : 'fullScreen'}
      onRequestClose={close}
    >
      <View
        testID="whats-new-screen"
        style={[
          styles.screen,
          { paddingTop: Platform.OS === 'ios' ? space.medium : insets.top + space.small },
        ]}
      >
        <View style={styles.header}>
          <Text style={styles.title} accessibilityRole="header">
            {words.whatsNew.title}
          </Text>
          <Pressable
            testID="whats-new-close"
            accessibilityRole="button"
            onPress={close}
            hitSlop={12}
            style={styles.close}
          >
            <Text style={styles.closeLabel}>{words.files.close}</Text>
          </Pressable>
        </View>
        <FlatList
          data={listed}
          keyExtractor={(item) => item.release.version}
          contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + space.large }]}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={
            <View style={styles.top}>
              <Text style={styles.note}>{filled(words.whatsNew.intro, { version })}</Text>
              <TextInput
                testID="whats-new-find"
                style={styles.input}
                value={query}
                onChangeText={(text) => {
                  // Typing is using the app, for the idle lock, as Search's field.
                  noteActivity();
                  setQuery(text);
                  // Each search opens what it finds afresh.
                  setShut({ query: text, versions: new Set() });
                }}
                placeholder={words.whatsNew.placeholder}
                placeholderTextColor={colors.muted}
                accessibilityLabel={words.whatsNew.find}
                autoCorrect={false}
                autoCapitalize="none"
                clearButtonMode="while-editing"
                returnKeyType="search"
              />
              {typed && (
                <Text style={styles.note} accessibilityLiveRegion="polite" testID="whats-new-count">
                  {listed.length === 0
                    ? words.whatsNew.noMatch
                    : filled(words.whatsNew.matched, {
                        matched: listed.length.toLocaleString(),
                        count: releases.length.toLocaleString(),
                      })}
                </Text>
              )}
            </View>
          }
          renderItem={({ item }) => (
            <ReleaseNotes
              item={item}
              words={words}
              open={isOpen(item)}
              toggle={() =>
                item.words.length > 0
                  ? toggleFound(item.release.version)
                  : toggle(item.release.version)
              }
              openInBrowser={openInBrowser}
            />
          )}
        />
      </View>
    </Modal>
  );
}

function ReleaseNotes({
  item: { release, words: found },
  words,
  open,
  toggle,
  openInBrowser,
}: {
  item: Listed;
  words: Words;
  open: boolean;
  toggle: () => void;
  openInBrowser: (url: string) => Promise<void>;
}) {
  const styles = useStyles();
  const colors = useColors();
  const { version: shown, date, prerelease, highlights } = release;
  const day = releaseDay(date);
  const changes = `${REPOSITORY}/releases/tag/v${shown}`;
  return (
    <View style={styles.release}>
      <Pressable
        testID={`release-${shown}`}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={toggle}
        style={({ pressed }) => [styles.summary, pressed && styles.pressed]}
      >
        <Ionicons name={open ? 'chevron-down' : 'chevron-forward'} size={16} color={colors.muted} />
        <Text style={styles.version}>{shown}</Text>
        <Text style={styles.day}>{day}</Text>
        {prerelease && (
          <Text style={[styles.pill, styles.prerelease]}>{words.whatsNew.prerelease}</Text>
        )}
        {shown === installed && (
          <Text style={[styles.pill, styles.thisVersion]}>{words.whatsNew.thisVersion}</Text>
        )}
      </Pressable>
      {open && (
        <View style={styles.body}>
          {highlights.map(({ category, items }) => (
            <View key={category} style={styles.category}>
              <Text style={styles.categoryTitle} accessibilityRole="header">
                {categoryText(words, category)}
              </Text>
              {items.map((text) => (
                <View key={text} style={styles.item}>
                  <Text style={styles.bullet}>•</Text>
                  <Text style={styles.itemText}>
                    <Highlight text={text} words={highlightMatches(text, found) ? found : []} />
                  </Text>
                </View>
              ))}
            </View>
          ))}
          <Pressable
            testID={`release-${shown}-changes`}
            accessibilityRole="link"
            onPress={() => void openInBrowser(changes).catch(() => {})}
            style={({ pressed }) => [styles.link, pressed && styles.pressed]}
          >
            <Ionicons name="open-outline" size={16} color={colors.primary} />
            <Text style={styles.linkText}>
              {filled(words.whatsNew.allChanges, { version: shown })}
            </Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

/** A highlight's text, with what's between backticks shown as code, and `words` marked. */
function Highlight({ text, words }: { text: string; words: readonly string[] }) {
  const styles = useStyles();
  return highlightParts(text, words).map(({ code, pieces }, index) => (
    <Text key={index} style={code ? styles.code : undefined}>
      {pieces.map((piece, at) =>
        piece.marked ? (
          <Text key={at} style={styles.mark}>
            {piece.text}
          </Text>
        ) : (
          piece.text
        ),
      )}
    </Text>
  ));
}

// The pills and the found words' mark in the web theme's status and highlight colours.
const useStyles = themed((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.small,
    minHeight: 48,
    paddingHorizontal: space.medium,
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
  },
  rowText: { flex: 1, fontSize: 16, fontWeight: '600', color: colors.foreground },
  pressed: { opacity: 0.6 },
  screen: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.edge,
    paddingBottom: space.small,
  },
  title: { flex: 1, fontSize: 28, fontWeight: '800', color: colors.foreground },
  close: { minHeight: 44, justifyContent: 'center', paddingHorizontal: space.small },
  closeLabel: { fontSize: 17, fontWeight: '600', color: colors.primary },
  list: { paddingHorizontal: space.edge, gap: space.small },
  top: { gap: space.small, marginBottom: space.small },
  note: { fontSize: 15, lineHeight: 21, color: colors.muted },
  input: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    paddingHorizontal: space.medium,
    fontSize: 16,
    color: colors.foreground,
  },
  release: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    overflow: 'hidden',
  },
  summary: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: space.small,
    rowGap: 4,
    minHeight: 48,
    paddingHorizontal: space.medium,
    paddingVertical: space.small,
  },
  version: { fontSize: 18, fontWeight: '800', color: colors.foreground },
  day: { fontSize: 14, color: colors.muted },
  pill: {
    fontSize: 12.5,
    fontWeight: '700',
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    overflow: 'hidden',
  },
  prerelease: { backgroundColor: colors.draft, color: colors.onDraft },
  thisVersion: { backgroundColor: colors.published, color: colors.onPublished },
  body: { gap: space.medium, paddingHorizontal: space.medium, paddingBottom: space.medium },
  category: { gap: 6 },
  categoryTitle: { fontSize: 14, fontWeight: '700', color: colors.foreground },
  item: { flexDirection: 'row', gap: space.small },
  bullet: { fontSize: 14, lineHeight: 21, color: colors.muted },
  itemText: { flex: 1, fontSize: 14, lineHeight: 21, color: colors.foreground },
  code: { fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', fontSize: 13 },
  mark: { backgroundColor: colors.highlight },
  link: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 },
  linkText: { fontSize: 14, fontWeight: '700', color: colors.primary },
}));
