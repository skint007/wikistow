import { Ionicons } from '@expo/vector-icons';
import { Alert, Pressable, Text, View } from 'react-native';
import type { StatePill } from '../state-pills';
import { space, themed, useColors } from '../theme';

/**
 * The page's state under its title, drawn natively where no version of the
 * page shows in the reader, which draws its own (`reader.ts`, #1502): the
 * version's pill, green with a check for a publication, amber for a draft;
 * then its notes, muted, one with a hint saying it when pressed.
 */
export function StatePills({
  pills,
  padded = false,
}: {
  pills: readonly StatePill[];
  /** Set in from the screen's edges, as the page's notes are. */
  padded?: boolean;
}) {
  const colors = useColors();
  const styles = useStyles();
  if (pills.length === 0) return null;
  return (
    <View style={[styles.row, padded && styles.padded]} testID="page-state">
      {pills.map((pill) => {
        if (pill.kind === 'note') {
          const { hint } = pill;
          return hint === null ? (
            <View key={pill.label} style={[styles.pill, styles.note]}>
              <Text style={[styles.label, styles.noteLabel]}>{pill.label}</Text>
            </View>
          ) : (
            <Pressable
              key={pill.label}
              testID="page-state-note"
              accessibilityRole="button"
              accessibilityLabel={pill.label}
              accessibilityHint={hint}
              onPress={() => Alert.alert(pill.label, hint)}
              style={({ pressed }) => [styles.pill, styles.note, pressed && styles.pressed]}
            >
              <Text style={[styles.label, styles.noteLabel]}>{pill.label}</Text>
            </Pressable>
          );
        }
        const tone = pill.kind === 'published' ? colors.onPublished : colors.onDraft;
        return (
          <View
            key={pill.kind}
            testID={`page-state-${pill.kind}`}
            style={[styles.pill, { borderColor: tone }]}
          >
            {pill.kind === 'published' && <Ionicons name="checkmark" size={14} color={tone} />}
            <Text style={[styles.label, { color: tone }]}>{pill.label}</Text>
          </View>
        );
      })}
    </View>
  );
}

const useStyles = themed((colors) => ({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  padded: { paddingHorizontal: space.medium, paddingTop: space.small },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 26,
    borderWidth: 1.5,
    borderRadius: 13,
    paddingHorizontal: 10,
  },
  label: { fontSize: 13, fontWeight: '600' },
  note: { borderColor: colors.border },
  noteLabel: { color: colors.muted },
  pressed: { opacity: 0.6 },
}));
