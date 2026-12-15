import { Ionicons } from '@expo/vector-icons';
import { useEffect, useRef } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { PageDocument } from '../reader';
import { space, themed, useColors } from '../theme';
import { filled, type Words } from '../words';

/** What Find on page found in the page, as the reader's script says (`wikistowFind`). */
export type Found = { count: number; current: number | null };

/**
 * The page's headings as a sheet from the bottom, as the web's table of
 * contents lists them ("On this page"): each indented by its level, and a
 * tap goes to it (`go`).
 */
export function ContentsSheet({
  headings,
  open,
  close,
  go,
  words,
}: {
  headings: PageDocument['headings'];
  open: boolean;
  close: () => void;
  go: (id: string) => void;
  words: Words;
}) {
  const styles = useStyles();
  // The heading chosen goes once the sheet has closed, as the page's menu
  // runs what it chose: `onDismiss` is iOS's only, so on its closing too.
  const chosen = useRef<string | null>(null);
  useEffect(() => {
    if (open) return;
    const id = chosen.current;
    chosen.current = null;
    if (id) go(id);
  }, [open, go]);
  const top = Math.min(...headings.map((heading) => heading.level));
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={close}>
      <Pressable style={styles.backdrop} accessible={false} onPress={close} />
      <View style={styles.sheet} testID="page-contents-sheet">
        <Text style={styles.title} accessibilityRole="header">
          {words.reader.contents}
        </Text>
        <ScrollView>
          {headings.map((heading) => (
            <Pressable
              key={heading.id}
              testID={`heading-${heading.id}`}
              accessibilityRole="link"
              onPress={() => {
                chosen.current = heading.id;
                close();
              }}
              style={({ pressed }) => [
                styles.row,
                { paddingStart: space.edge + (heading.level - top) * space.medium },
                pressed && styles.pressed,
              ]}
            >
              <Text style={[styles.heading, heading.level === top && styles.topHeading]}>
                {heading.text}
              </Text>
            </Pressable>
          ))}
          {/* What a screen reader offers to leave: the backdrop isn't read. */}
          <Pressable
            testID="page-contents-cancel"
            accessibilityRole="button"
            onPress={close}
            style={({ pressed }) => [styles.row, styles.cancel, pressed && styles.pressed]}
          >
            <Text style={styles.cancelLabel}>{words.edit.cancel}</Text>
          </Pressable>
        </ScrollView>
      </View>
    </Modal>
  );
}

/**
 * Find on page for the page as read, as the web's find bar (`FindBar`):
 * every match highlighted as the text is typed, the next with Return or
 * the arrows, how many and which one is shown, and closing takes the
 * highlights away. The page's own script finds (`find`, `step`).
 */
export function FindBar({
  found,
  text,
  find,
  step,
  close,
  words,
}: {
  found: Found | null;
  /** What it holds, kept by the page, so a page drawn afresh shows what it finds. */
  text: string;
  find: (text: string) => void;
  step: (by: 1 | -1) => void;
  close: () => void;
  words: Words;
}) {
  const colors = useColors();
  const styles = useStyles();
  const none = !found || found.count === 0;
  const said =
    text === '' || !found
      ? ''
      : found.count === 0
        ? words.reader.findNone
        : found.current === null
          ? filled(words.reader.findMatches, { count: found.count.toLocaleString() })
          : filled(words.reader.findAt, {
              current: (found.current + 1).toLocaleString(),
              total: found.count.toLocaleString(),
            });
  return (
    <View style={styles.bar} testID="find-bar">
      <TextInput
        autoFocus
        testID="find-field"
        style={styles.field}
        value={text}
        onChangeText={find}
        onSubmitEditing={() => step(1)}
        submitBehavior="submit"
        placeholder={words.reader.find}
        placeholderTextColor={colors.muted}
        accessibilityLabel={words.reader.find}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
      />
      <Text style={styles.count} testID="find-count" accessibilityLiveRegion="polite">
        {said}
      </Text>
      <Pressable
        testID="find-previous"
        accessibilityRole="button"
        accessibilityLabel={words.reader.findPrevious}
        accessibilityState={{ disabled: none }}
        disabled={none}
        onPress={() => step(-1)}
        hitSlop={8}
      >
        <Ionicons name="chevron-up" size={22} color={none ? colors.muted : colors.primary} />
      </Pressable>
      <Pressable
        testID="find-next"
        accessibilityRole="button"
        accessibilityLabel={words.reader.findNext}
        accessibilityState={{ disabled: none }}
        disabled={none}
        onPress={() => step(1)}
        hitSlop={8}
      >
        <Ionicons name="chevron-down" size={22} color={none ? colors.muted : colors.primary} />
      </Pressable>
      <Pressable
        testID="find-close"
        accessibilityRole="button"
        accessibilityLabel={words.reader.findClose}
        onPress={close}
        hitSlop={8}
      >
        <Ionicons name="close" size={22} color={colors.primary} />
      </Pressable>
    </View>
  );
}

const useStyles = themed((colors) => ({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.3)' },
  sheet: {
    maxHeight: '70%',
    backgroundColor: colors.card,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingTop: space.medium,
    paddingBottom: space.large,
  },
  title: {
    fontSize: 13,
    fontWeight: '700',
    color: colors.muted,
    paddingHorizontal: space.edge,
    paddingBottom: space.small,
  },
  row: { minHeight: 44, justifyContent: 'center', paddingEnd: space.edge },
  pressed: { backgroundColor: colors.background },
  heading: { fontSize: 16, color: colors.foreground },
  topHeading: { fontWeight: '600' },
  cancel: {
    paddingStart: space.edge,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  cancelLabel: { fontSize: 17, fontWeight: '600', color: colors.primary },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.medium,
    paddingHorizontal: space.medium,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    backgroundColor: colors.card,
  },
  field: {
    flex: 1,
    paddingHorizontal: space.small,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    fontSize: 16,
    color: colors.foreground,
  },
  count: { fontSize: 13, color: colors.muted, minWidth: 48, textAlign: 'right' },
}));
