import { useSyncExternalStore } from 'react';
import { Modal, Platform, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, space } from '../theme';
import { dismissRescued, onRescued, rescuedTexts } from '../unsaved';
import type { Words } from '../words';
import { Button } from './parts';

/**
 * Text the phone couldn't save (`rescue`), over everything else, until the
 * person copies it elsewhere or discards it: after the server ended the
 * session, or took the draft away. A screen of the app's own, not a system
 * alert, so it is still there when the app comes back to the front; a
 * modal, so nothing under it is reached, by touch, screen reader or Back.
 */
export function RecoveryScreen({ words }: { words: Words }) {
  const texts = useSyncExternalStore(onRescued, rescuedTexts);
  const insets = useSafeAreaInsets();
  const text = texts[0];
  if (text === undefined) return null;
  const copy = () => void Share.share({ message: text }).catch(() => {});
  return (
    <Modal
      visible
      animationType="none"
      statusBarTranslucent
      // Back keeps it: what becomes of the text is the person's to choose.
      onRequestClose={() => {}}
    >
      <View testID="recovery" style={[styles.screen, { paddingTop: insets.top + space.medium }]}>
        <Text style={styles.title} accessibilityRole="header">
          {words.edit.error}
        </Text>
        <Text style={styles.said}>{words.edit.notSaved}</Text>
        <ScrollView style={styles.textBox} contentContainerStyle={styles.textInside}>
          <Text selectable style={styles.text}>
            {text}
          </Text>
        </ScrollView>
        <View style={[styles.buttons, { paddingBottom: insets.bottom + space.medium }]}>
          <Button testID="recovery-copy" label={words.edit.copyText} onPress={copy} />
          <Button
            testID="recovery-discard"
            quiet
            label={words.edit.discard}
            onPress={dismissRescued}
          />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.background,
    paddingHorizontal: space.edge,
    gap: space.small,
  },
  title: { color: colors.foreground, fontSize: 22, fontWeight: '600' },
  said: { color: colors.muted, fontSize: 15 },
  textBox: {
    flex: 1,
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
  },
  textInside: { padding: space.medium },
  text: {
    color: colors.foreground,
    fontSize: 14,
    fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
  },
  buttons: { gap: space.small, paddingTop: space.small },
});
