import { useSyncExternalStore } from 'react';
import { Modal, Platform, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { space, themed } from '../theme';
import { dismissRescued, keptText, onRescued, rescuedTexts } from '../unsaved';
import { filled, type Words } from '../words';
import { Button } from './parts';

/**
 * Text the phone couldn't save (`rescue`), over everything else, until the
 * person copies it elsewhere or discards it: after the server ended the
 * session, or took the draft away. A screen of the app's own, not a system
 * alert, so it is still there when the app comes back to the front; a
 * modal, so nothing under it is reached, by touch, screen reader or Back.
 */
export function RecoveryScreen({ words }: { words: Words }) {
  const styles = useStyles();
  const texts = useSyncExternalStore(onRescued, rescuedTexts);
  const insets = useSafeAreaInsets();
  const kept = texts[0];
  if (kept === undefined) return null;
  const copied = keptText(kept);
  const copy = () => void Share.share({ message: copied }).catch(() => {});
  // Each part kept, named when there is more than the text alone: the
  // title as typed, and what was typed at a merge's places (#1290).
  const parts = [
    // A title emptied shows as the tree names a page without one.
    ...(kept.title !== null
      ? [
          {
            label: words.recovery.title,
            text: kept.title.trim() ? kept.title : words.pages.untitled,
          },
        ]
      : []),
    ...(kept.text !== null ? [{ label: words.recovery.text, text: kept.text }] : []),
    ...kept.places.map(({ place, text }) => ({
      label: place ? filled(words.recovery.place, { place }) : words.recovery.placeUnnamed,
      text,
    })),
  ];
  const named = parts.length > 1 || kept.text === null;
  return (
    <Modal
      visible
      animationType="none"
      statusBarTranslucent
      // Back keeps it: what becomes of the text is the person's to choose.
      onRequestClose={() => {}}
    >
      {/* All of it scrolls, so the buttons are reached at any text size; they come first. */}
      <ScrollView
        testID="recovery"
        style={styles.screen}
        contentContainerStyle={[
          styles.inside,
          { paddingTop: insets.top + space.medium, paddingBottom: insets.bottom + space.medium },
        ]}
      >
        <Text style={styles.title} accessibilityRole="header">
          {words.edit.error}
        </Text>
        <Text style={styles.said}>{words.edit.notSaved}</Text>
        <View style={styles.buttons}>
          {/* Nothing to copy, as for a title emptied alone: only Discard. */}
          {copied !== '' && (
            <Button testID="recovery-copy" label={words.edit.copyText} onPress={copy} />
          )}
          <Button
            testID="recovery-discard"
            quiet
            label={words.edit.discard}
            onPress={dismissRescued}
          />
        </View>
        {parts.map((part, at) => (
          <View key={at} style={styles.part}>
            {named && <Text style={styles.label}>{part.label}</Text>}
            <View style={styles.textBox}>
              <Text selectable style={styles.text}>
                {part.text}
              </Text>
            </View>
          </View>
        ))}
      </ScrollView>
    </Modal>
  );
}

const useStyles = themed((colors) => ({
  screen: { flex: 1, backgroundColor: colors.background },
  inside: { paddingHorizontal: space.edge, gap: space.small },
  title: { color: colors.foreground, fontSize: 22, fontWeight: '600' },
  said: { color: colors.muted, fontSize: 15 },
  part: { gap: space.small },
  label: { color: colors.foreground, fontSize: 15, fontWeight: '600' },
  textBox: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    padding: space.medium,
  },

  text: {
    color: colors.foreground,
    fontSize: 14,
    fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
  },
  buttons: { gap: space.small, paddingVertical: space.small },
}));
