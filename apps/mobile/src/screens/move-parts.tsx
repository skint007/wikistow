// What the Move screen (#1241) and the space's Move and Copy screen (#1368)
// share: running a move or copy on the screen, as the web's Move dialog
// runs it, with how far it has got and Stop; leaving by the screen's own
// route; and the radio lists of spaces and places.
import { Ionicons } from '@expo/vector-icons';
import type { ClientContext } from '@wikistow/client';
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { space, themed, useColors } from '../theme';
import type { Words } from '../words';
import { showNotice, type Notice } from './Notice';
import { Button } from './parts';

/** How far a move or copy on the screen has got, and Stop while it still stops. */
export type Progress = { text: string; stop: (() => void) | null };

/** A screen's navigation, as far as leaving it goes. */
type Leaving = {
  getState(): { routes: readonly { key: string }[] };
  reset(state: never): void;
};

/**
 * Leave by the screen's own route, wherever the stack is now: never what is
 * on top instead; with `next` in its place, at the top. Nothing once it went.
 */
export function leaveRoute(
  navigation: Leaving,
  key: string,
  next?: { name: string; params: object },
) {
  const now = navigation.getState();
  const routes: object[] = now.routes.filter((each) => each.key !== key);
  if (routes.length === now.routes.length) return;
  if (next) routes.push(next);
  navigation.reset({ ...now, routes, index: routes.length - 1 } as never);
}

/**
 * A move or copy that runs on the screen, as the web's dialog runs it:
 * `start` shows how far it has got, with Stop where `stop` is given, and
 * gives what tells it more, with Stop gone once it no longer stops (its
 * finish is sent) or was pressed. `end` says it ended, and whether the
 * screen is still shown. Left meanwhile, it goes on behind, a running
 * notice saying so, without Stop, as the web's quiet moves.
 */
export function useRunsHere(ctx: ClientContext) {
  const [progress, setProgress] = useState<Progress | null>(null);
  const mounted = useRef(true);
  // What the notice says if the person leaves while it runs, with the
  // trust a page's title in it was checked under (`Notice.named`, #1479).
  const going = useRef<Pick<Notice, 'message' | 'named'> | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (going.current !== null) showNotice({ ctx, ...going.current, running: true });
    };
  }, [ctx]);
  const start = (
    message: string,
    stop: (() => void) | null,
    named?: Notice['named'],
  ): ((text: string, stoppable?: boolean) => void) => {
    // Once pressed, Stop doesn't come back while it stops, as the web's `stopAsked`.
    let asked = false;
    const stopNow =
      stop &&
      (() => {
        asked = true;
        stop();
      });
    going.current = { message, ...(named && { named }) };
    setProgress({ text: message, stop: stopNow });
    return (text, stoppable = true) => {
      if (mounted.current) setProgress({ text, stop: stoppable && !asked ? stopNow : null });
    };
  };
  const end = (): boolean => {
    going.current = null;
    if (mounted.current) setProgress(null);
    return mounted.current;
  };
  /** Stop pressed: it goes at once, while it stops. */
  const stopping = () => {
    if (!progress) return;
    progress.stop?.();
    setProgress({ text: progress.text, stop: null });
  };
  return { progress, start, end, stopping };
}

/** How far it has got, and Stop while it still stops. */
export function RunningHere({
  words,
  progress,
  onStop,
}: {
  words: Words;
  progress: Progress | null;
  onStop: () => void;
}) {
  const styles = useStyles();
  if (!progress) return null;
  return (
    <View style={styles.note}>
      <Text testID="move-progress" accessibilityRole="text" style={styles.progress}>
        {progress.text}
      </Text>
      {progress.stop && (
        <Button testID="move-stop" quiet label={words.moves.stop} onPress={onStop} />
      )}
    </View>
  );
}

/** One of a list to pick from: its key, what it says, and its test ID. */
export type Choice = { key: string; label: string; testID: string };

/** A list to pick one from, as the Move screen lists spaces and places. */
export function Choices({
  choices,
  picked,
  disabled,
  onPick,
}: {
  choices: readonly Choice[];
  picked: string | null;
  disabled: boolean;
  onPick: (key: string) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <View style={styles.group}>
      {choices.map((each, index) => {
        const on = each.key === picked;
        return (
          <Pressable
            key={each.key}
            testID={each.testID}
            accessibilityRole="radio"
            accessibilityState={{ checked: on, disabled }}
            disabled={disabled}
            onPress={() => onPick(each.key)}
            style={({ pressed }) => [
              styles.row,
              index < choices.length - 1 && styles.divided,
              pressed && styles.pressed,
            ]}
          >
            <Ionicons
              name={on ? 'radio-button-on' : 'radio-button-off'}
              size={20}
              color={on ? colors.primary : colors.muted}
            />
            <Text style={[styles.rowText, styles.grow]}>{each.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const useStyles = themed((colors) => ({
  note: { gap: space.small },
  progress: { fontSize: 15, fontWeight: '600', color: colors.foreground },
  group: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.medium,
    minHeight: 48,
    paddingHorizontal: space.medium,
    paddingVertical: space.small,
  },
  rowText: { fontSize: 15, color: colors.foreground },
  divided: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  pressed: { backgroundColor: colors.background },
  grow: { flex: 1 },
}));
