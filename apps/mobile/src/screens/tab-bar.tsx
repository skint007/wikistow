// The tab bar's look (#1500), as the navigation mockup Scott chose on #1013
// (B): Pages, Search and You as outline icons with their labels, the chosen
// one in the primary colour and the others muted, and New between them as
// a raised round button in the primary colour, with a + and no label.
import type { BottomTabBarButtonProps } from '@react-navigation/bottom-tabs';
import CircleUser from 'lucide-react-native/icons/circle-user';
import FileText from 'lucide-react-native/icons/file-text';
import Plus from 'lucide-react-native/icons/plus';
import Search from 'lucide-react-native/icons/search';
import { Platform, Pressable, View } from 'react-native';
import { themed, useColors } from '../theme';
import { Icon, type LucideIcon } from './icons';

/** Each tab's icon, by its screen's name. */
export const TAB_ICONS = { Pages: FileText, Search, You: CircleUser } satisfies Record<
  string,
  LucideIcon
>;

/** A tab's icon, as the navigator draws it, in the colour it gives for the tab chosen or not. */
export const tabIcon =
  (icon: LucideIcon) =>
  ({ color }: { color: string }) => <Icon icon={icon} color={color} />;

/**
 * The New tab's options for its label for a screen reader on Android, where the navigator
 * gives a tab none of its own: its other tabs' labels are read from their
 * text, which New doesn't show. iOS's is the navigator's.
 */
export const newTabLabel = (name: string) =>
  Platform.OS === 'ios' ? {} : { tabBarAccessibilityLabel: name };

/** New's button's size: a little taller than the bar, which is 49 points above the phone's edge. */
const NEW_SIZE = 56;

/**
 * New: the raised round button in the middle of the bar. It opens what the
 * tab does, and says so to a screen reader as the other tabs do, by the
 * tab's name, which it doesn't show: on iOS the navigator's own label (its
 * place among the tabs too) and large-content title, on Android the one
 * the screen gives (`newTabLabel`).
 */
export function NewTabButton({
  onPress,
  onLongPress,
  testID,
  'aria-label': label,
  'aria-selected': selected,
  role,
  accessibilityLargeContentTitle,
  accessibilityShowsLargeContentViewer,
  style,
}: BottomTabBarButtonProps) {
  const styles = useStyles();
  const colors = useColors();
  return (
    <View style={[style, styles.slot]} pointerEvents="box-none">
      <Pressable
        onPress={onPress}
        onLongPress={onLongPress}
        testID={testID}
        accessibilityLabel={label}
        accessibilityRole={role === 'tab' ? 'tab' : 'button'}
        accessibilityState={{ selected: selected ?? false }}
        accessibilityLargeContentTitle={accessibilityLargeContentTitle}
        accessibilityShowsLargeContentViewer={accessibilityShowsLargeContentViewer}
        style={({ pressed }) => [styles.button, pressed && styles.pressed]}
      >
        <Icon icon={Plus} color={colors.onPrimary} size={28} />
      </Pressable>
    </View>
  );
}

const useStyles = themed((colors) => ({
  // A column, as on a tablet the navigator lays a tab's icon and label in a row.
  slot: { flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-start' },
  button: {
    width: NEW_SIZE,
    height: NEW_SIZE,
    borderRadius: NEW_SIZE / 2,
    // Above the bar's top edge by a third of itself.
    marginTop: -NEW_SIZE / 3,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primary,
    // A ring in the bar's colour sets it off from what scrolls behind.
    borderWidth: 4,
    borderColor: colors.card,
    elevation: 6,
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
  },
  pressed: { opacity: 0.85 },
}));
