import { useState, useSyncExternalStore } from 'react';
import { Alert, Switch, Text, View } from 'react-native';
import type { PhoneMeaning } from '../meaning';
import { meaningState } from '../meaning-state';
import { space, themed, useColors } from '../theme';
import type { Words } from '../words';

/**
 * **Search by meaning** under You, beside **Keep for offline**, as the
 * web's Offline and search setting has it (ADR 0016, decision 5): off until
 * the person turns it on, as in a browser, and offered only with Every
 * page kept. While on, it says how far indexing has got. Turning it off
 * deletes the vectors kept and the model's files (`PhoneMeaning.forget`).
 */
export function SearchByMeaningCard({
  words,
  meaning,
  every,
  on,
  choose,
}: {
  words: Words;
  meaning: PhoneMeaning;
  /** Keep for offline is on Every page. */
  every: boolean;
  on: boolean;
  choose: (on: boolean) => Promise<void>;
}) {
  const colors = useColors();
  const styles = useStyles();
  const status = useSyncExternalStore(meaning.subscribe, meaning.status);
  const [busy, setBusy] = useState(false);
  const change = (next: boolean) => {
    if (busy) return;
    setBusy(true);
    void choose(next)
      .catch(() => Alert.alert(words.keep.notChanged))
      .finally(() => setBusy(false));
  };
  return (
    <View style={styles.card} testID="search-by-meaning">
      <View style={styles.row}>
        <Text style={styles.label}>{words.meaning.name}</Text>
        {every && (
          <Switch
            testID="search-by-meaning-switch"
            accessibilityLabel={words.meaning.name}
            value={on}
            disabled={busy}
            onValueChange={change}
            trackColor={{ true: colors.primary, false: colors.border }}
          />
        )}
      </View>
      <Text style={styles.detail} testID="search-by-meaning-state">
        {meaningState(words, { every, on, status })}
      </Text>
      {every && <Text style={styles.hint}>{words.meaning.explanation}</Text>}
    </View>
  );
}

const useStyles = themed((colors) => ({
  card: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.medium,
    gap: space.small,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.medium },
  label: { flex: 1, fontSize: 15, color: colors.foreground },
  detail: { fontSize: 15, color: colors.foreground },
  hint: { fontSize: 13, lineHeight: 18, color: colors.muted },
}));
