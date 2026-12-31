import { useEffect, useState } from 'react';
import { BackHandler, Keyboard, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Question } from '../questions';
import { space, themed } from '../theme';
import { Button } from './parts';

/** How long a question's buttons wait, so a tap meant for the one before can't answer it. */
const SETTLE_MS = 500;

/**
 * A question something waits for the answer to (`ask`), over what it is
 * about. Part of the app's own screen, not a `Modal`, which iOS can't show
 * over another one open: a sheet opened meanwhile covers it until it is
 * closed. Back says no. Drawn afresh for each question, by its `id`.
 */
export function QuestionScreen({ question }: { question: Question }) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    // A field under it lets go of the keyboard, which would cover the buttons.
    Keyboard.dismiss();
    const listening = BackHandler.addEventListener('hardwareBackPress', () => {
      question.answer(false);
      return true;
    });
    return () => listening.remove();
  }, [question]);
  return (
    <View
      style={[styles.backdrop, { paddingTop: insets.top, paddingBottom: insets.bottom }]}
      accessibilityViewIsModal
      testID="question"
    >
      <View style={styles.card}>
        {/* The buttons stay in reach however large the text. */}
        <ScrollView style={styles.scroll} contentContainerStyle={styles.lines}>
          <Text style={styles.title} accessibilityRole="header" accessibilityLiveRegion="polite">
            {question.title}
          </Text>
          <Text style={styles.text}>{question.text}</Text>
        </ScrollView>
        <Button
          testID="question-keep"
          quiet
          disabled={!settled}
          label={question.keep}
          onPress={() => question.answer(false)}
        />
        <Button
          testID="question-go"
          disabled={!settled}
          label={question.go}
          onPress={() => question.answer(true)}
        />
      </View>
    </View>
  );
}

const useStyles = themed((colors) => ({
  backdrop: {
    ...StyleSheet.absoluteFill,
    justifyContent: 'center',
    paddingHorizontal: space.edge,
    backgroundColor: 'rgba(0, 0, 0, 0.4)',
  },
  card: {
    maxHeight: '90%',
    backgroundColor: colors.card,
    borderRadius: 12,
    padding: space.medium,
    gap: space.medium,
  },
  scroll: { flexGrow: 0, flexShrink: 1 },
  lines: { gap: space.medium },
  title: { fontSize: 17, fontWeight: '700', color: colors.foreground },
  text: { fontSize: 15, lineHeight: 21, color: colors.muted },
}));
