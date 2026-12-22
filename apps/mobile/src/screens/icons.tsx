// The app's icons (#1500): Lucide's outline set, the web's own, drawn with
// react-native-svg. One set for Android's tab bar and the page's bar, outlines
// only: a chosen tab shows in the primary colour, not filled. Import each
// glyph by its own path (`lucide-react-native/icons/<name>`), so the app
// carries only those it shows, and draw it with `Icon`.
import type { LucideIcon } from 'lucide-react-native';
import { useColors } from '../theme';

export type { LucideIcon };

/** The size the app draws an icon at, as the tab bar's and the page bar's. */
export const ICON_SIZE = 24;

/**
 * `icon` at the app's size and stroke, in `color`, the text's by default.
 * Only a picture: the button around it says what it does.
 */
export function Icon({
  icon: Glyph,
  color,
  size = ICON_SIZE,
}: {
  icon: LucideIcon;
  color?: string;
  size?: number;
}) {
  const colors = useColors();
  return (
    <Glyph
      size={size}
      color={color ?? colors.foreground}
      strokeWidth={2}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
    />
  );
}
