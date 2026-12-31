// What the app's root says before it goes on (#1866), such as why another
// account opens: over everything but a question, until the person answers. A screen of the
// app's own, not a system alert, as the text to recover is
// (`RecoveryScreen`), and a question (`QuestionScreen`): an alert raised
// while the app is left can be lost (`questions.ts`), and whatever waited
// for its answer would wait for good.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { BackHandler, Keyboard, StyleSheet, Text, View } from 'react-native';
import { themed } from '../theme';
import type { Words } from '../words';
import { Button, Centered } from './parts';

type Saying = { title: string; text?: string | undefined; read: () => void };

/** Says `title`, with `text` under it, and goes on once it is read. */
export type Say = (title: string, text?: string) => Promise<void>;

/** What is being said, the oldest first, and how to say more. */
export function useSaid(): { saying: Saying | null; say: Say } {
  const [all, setAll] = useState<readonly Saying[]>([]);
  const say = useCallback<Say>(
    (title, text) =>
      new Promise((resolve) => {
        const mine: Saying = {
          title,
          text,
          read: () => {
            setAll((now) => now.filter((each) => each !== mine));
            resolve();
          },
        };
        // A field under it lets go of the keyboard, which would cover the button.
        Keyboard.dismiss();
        setAll((now) => [...now, mine]);
      }),
    [],
  );
  const saying = all[0] ?? null;
  return useMemo(() => ({ saying, say }), [saying, say]);
}

export function SaidScreen({ saying, words }: { saying: Saying; words: Words }) {
  const styles = useStyles();
  useEffect(() => {
    const listening = BackHandler.addEventListener('hardwareBackPress', () => {
      saying.read();
      return true;
    });
    return () => listening.remove();
  }, [saying]);
  return (
    <View style={styles.screen} accessibilityViewIsModal testID="said">
      <Centered>
        <Text style={styles.title} accessibilityRole="header" accessibilityLiveRegion="polite">
          {saying.title}
        </Text>
        {saying.text && <Text style={styles.text}>{saying.text}</Text>}
        <Button testID="said-ok" label={words.share.ok} onPress={saying.read} />
      </Centered>
    </View>
  );
}

const useStyles = themed((colors) => ({
  screen: { ...StyleSheet.absoluteFill, backgroundColor: colors.background },
  title: { fontSize: 20, fontWeight: '800', color: colors.foreground, textAlign: 'center' },
  text: { fontSize: 16, lineHeight: 23, color: colors.muted, textAlign: 'center' },
}));
