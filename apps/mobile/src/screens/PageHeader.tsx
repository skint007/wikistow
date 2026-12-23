import { Ionicons } from '@expo/vector-icons';
import type { NativeStackNavigationOptions } from '@react-navigation/native-stack';
import { Platform, Pressable, Text } from 'react-native';
import { themed, useColors } from '../theme';
import type { Words } from '../words';
import { isolated } from '../pages';
import { TITLE_GROWS } from './stack-header';

/**
 * The page screen's header (#1502): a back chevron, then where the page is,
 * muted, as "Kitchen / Recipes" (`placePath`), and the page's "…" at its
 * right (`PageBar`). The title is the page's body's alone. The screen's
 * `title` stays as it was, for what names the screen: the back button of
 * one pushed over it, and a screen reader.
 */
export function pageHeaderOptions({
  path,
  words,
  back,
}: {
  path: readonly string[];
  words: Words;
  /** Back, or null where the page is the first screen of its stack, as Search may open it. */
  back: (() => void) | null;
}): Partial<NativeStackNavigationOptions> {
  return {
    headerTitle: () => <PagePlace path={path} />,
    headerTitleAlign: 'left',
    // iOS's own chevron, without the screen behind's name.
    headerBackButtonDisplayMode: 'minimal',
    // Android's arrow is a chevron here, as iOS draws it.
    ...(Platform.OS === 'android' &&
      back && {
        headerLeft: () => <BackChevron back={back} label={words.sharing.back} />,
      }),
  };
}

function BackChevron({ back, label }: { back: () => void; label: string }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable
      testID="page-back"
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={back}
      hitSlop={12}
      style={({ pressed }) => [styles.back, pressed && styles.pressed]}
    >
      <Ionicons name="chevron-back" size={26} color={colors.primary} />
    </Pressable>
  );
}

/** Where the page is, outermost first, on one line: what doesn't fit goes from the start. */
function PagePlace({ path }: { path: readonly string[] }) {
  const styles = useStyles();
  if (path.length === 0) return null;
  return (
    <Text
      testID="page-place"
      style={styles.place}
      numberOfLines={1}
      ellipsizeMode="head"
      {...(Platform.OS === 'ios' && { maxFontSizeMultiplier: TITLE_GROWS })}
    >
      {/* Each name isolated, so names in right-to-left scripts keep their order. */}
      {path.map(isolated).join(' / ')}
    </Text>
  );
}

const useStyles = themed((colors) => ({
  place: { fontSize: 15, fontWeight: '500', color: colors.muted, flexShrink: 1 },
  back: { paddingRight: 12, marginLeft: -4 },
  pressed: { opacity: 0.55 },
}));
