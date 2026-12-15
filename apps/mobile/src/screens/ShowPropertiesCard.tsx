import { useSyncExternalStore } from 'react';
import { Alert, Switch, Text, View } from 'react-native';
import { showPropertiesChoice } from '../device';
import { ShowProperties } from '../show-properties';
import { space, themed, useColors } from '../theme';
import type { Words } from '../words';

let choice: ShowProperties | null = null;
/** The phone's **Show properties**, read from the phone the first time it's asked for. */
const shownChoice = () => (choice ??= new ShowProperties(showPropertiesChoice));

/** Whether pages' Properties boxes start open (**Show properties**). */
export function useShowProperties(): boolean {
  const shown = shownChoice();
  return useSyncExternalStore(shown.subscribe, shown.get);
}

/** **Show properties** under You, as the web's Settings has it under Pages. */
export function ShowPropertiesCard({ words }: { words: Words }) {
  const colors = useColors();
  const styles = useStyles();
  const shown = shownChoice();
  const on = useSyncExternalStore(shown.subscribe, shown.get);
  return (
    <View style={styles.card}>
      <View style={styles.row}>
        <Text style={styles.label}>{words.reader.showProperties}</Text>
        <Switch
          testID="show-properties"
          accessibilityLabel={words.reader.showProperties}
          value={on}
          onValueChange={(next) =>
            void shown.choose(next).catch(() => Alert.alert(words.keep.notChanged))
          }
          trackColor={{ true: colors.primary, false: colors.border }}
        />
      </View>
      <Text style={styles.hint}>{words.reader.showPropertiesState}</Text>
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
  hint: { fontSize: 13, lineHeight: 18, color: colors.muted },
}));
