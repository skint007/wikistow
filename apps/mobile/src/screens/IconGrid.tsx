// The picker's Icons tab (#1363), as the web's
// (`packages/ui/src/page/cover/icon-grid.tsx`): a search box over a grid of
// the whole icon set, Lucide, by name and older names, and Remove icon
// while there is one. Picking or removing closes the picker.
import { symbolWords } from '@wikistow/client/symbols';
import { useMemo, useState } from 'react';
import { FlatList, Pressable, Text, TextInput, View } from 'react-native';
import { noteActivity } from '../activity';
import { symbols } from '../symbol-set';
import { space, themed, useColors } from '../theme';
import type { Words } from '../words';
import { Button } from './parts';
import { SymbolIcon } from './Picture';

/** What the Icons tab shows and does: an icon of the icon set, by name. */
export type SymbolChoice = {
  /** The icon in use, or null for none. */
  current: string | null;
  onPick: (name: string) => void;
  /** Offers Remove icon while there is one. */
  onRemove: () => void;
};

const COLUMNS = 8;

export function IconGrid({
  words,
  choice,
  onDone,
}: {
  words: Words;
  choice: SymbolChoice;
  /** Closes the picker. */
  onDone: () => void;
}) {
  const styles = useStyles();
  const colors = useColors();
  const [query, setQuery] = useState('');
  const found = useMemo(() => symbols().find(query), [query]);
  const rows = useMemo(() => {
    const made: (typeof found)[] = [];
    for (let at = 0; at < found.length; at += COLUMNS) made.push(found.slice(at, at + COLUMNS));
    return made;
  }, [found]);
  // Stored under an older name, it's still the current one.
  const shown = choice.current === null ? undefined : symbols().get(choice.current);
  const pick = (name: string) => {
    choice.onPick(name);
    onDone();
  };
  const first = found[0];
  return (
    <>
      <TextInput
        testID="icon-search"
        style={styles.input}
        value={query}
        onChangeText={(text) => {
          // Typing is someone using the app, for locking when idle.
          noteActivity();
          setQuery(text);
        }}
        placeholder={words.symbols.search}
        placeholderTextColor={colors.muted}
        accessibilityLabel={words.symbols.search}
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="done"
        // Enter picks the first match, as the web's search box does.
        onSubmitEditing={() => first && pick(first.name)}
      />
      <FlatList
        style={styles.list}
        data={rows}
        keyExtractor={(row) => row[0]?.name ?? ''}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={10}
        renderItem={({ item }) => (
          <View style={styles.row}>
            {item.map((icon) => {
              const label = symbolWords(icon.name);
              const chosen = icon.data === shown;
              return (
                <Pressable
                  key={icon.name}
                  testID={`icon-${icon.name}`}
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  accessibilityState={{ selected: chosen }}
                  onPress={() => pick(icon.name)}
                  style={({ pressed }) => [
                    styles.cell,
                    chosen && styles.current,
                    pressed && styles.pressed,
                  ]}
                >
                  <SymbolIcon name={icon.name} size={24} fallback={null} />
                </Pressable>
              );
            })}
          </View>
        )}
        ListEmptyComponent={<Text style={styles.none}>{words.symbols.none}</Text>}
      />
      {choice.current && (
        <Button
          testID="icon-remove"
          quiet
          label={words.symbols.remove}
          onPress={() => {
            choice.onRemove();
            onDone();
          }}
        />
      )}
    </>
  );
}

const useStyles = themed((colors) => ({
  input: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
    paddingHorizontal: space.medium,
    fontSize: 16,
    color: colors.foreground,
  },
  list: { flex: 1 },
  row: { flexDirection: 'row' },
  cell: {
    width: `${100 / COLUMNS}%`,
    aspectRatio: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 8,
  },
  current: { backgroundColor: colors.border },
  pressed: { backgroundColor: colors.background },
  none: { fontSize: 15, color: colors.muted, textAlign: 'center', padding: space.large },
}));
