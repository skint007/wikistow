// The app's colours and sizes. The colours are the web app's palettes
// (`src/palettes.ts`), and the one shown follows the account's choice, as on
// the web (#1263). Screens read them through a hook (`useColors`, or a
// `themed` sheet's), so a palette chosen while the app runs redraws every
// screen at once.
import { createContext, use, type ReactNode } from 'react';
import { Platform, StyleSheet } from 'react-native';
import { ROUNDED } from './face';
import { PALETTES, type Colors } from './palettes';

export {
  diagramLook,
  PALETTES,
  paletteFor,
  themedColors,
  themeStyle,
  tokensCss,
  type Colors,
  type Palette,
  type ThemeChoice,
} from './palettes';

/** The palette shown; the app's root provides it (`Look`). */
export const ColorsContext = createContext<Colors>(PALETTES.light);

/** The colours of the palette shown. A palette chosen later draws the component again. */
export const useColors = (): Colors => use(ColorsContext);

/**
 * A style sheet drawn in the palette shown: `make` is given its colours,
 * and the hook answers the sheet made for them, made once a palette.
 */
export function themed<S extends Sheet>(
  // Typed as `StyleSheet.create`'s argument is, so `'center'` stays a literal.
  make: (colors: Colors) => S & Sheet,
): () => Readonly<S> {
  const made = new Map<Colors, Readonly<S>>();
  return function useThemed() {
    const colors = useColors();
    const kept = made.get(colors);
    if (kept) return kept;
    const sheet = StyleSheet.create(make(colors));
    made.set(colors, sheet);
    return sheet;
  };
}

/**
 * `children` drawn with `use`'s sheet, read where they are drawn: for what
 * a screen makes once and draws further down, inside a palette given there,
 * as a plugin theme's (#1270), rather than in the one where it was made.
 */
export function InTheme<S>({
  use: useSheet,
  children,
}: {
  use: () => S;
  children: (styles: S) => ReactNode;
}): ReactNode {
  return children(useSheet());
}

/** What `StyleSheet.create` takes. */
type Sheet = Parameters<typeof StyleSheet.create>[0];

export const space = { small: 8, medium: 16, large: 24, edge: 24 } as const;

/**
 * Buttons in a row at a header's right. iOS 26 sets them in a glass pill that
 * hugs them, so the first and last sat about 5pt from its rounded ends while
 * the pill's height leaves 11pt above and below; the padding evens that out.
 */
export const headerButtons = {
  flexDirection: 'row',
  alignItems: 'center',
  gap: space.medium,
  paddingHorizontal: Platform.OS === 'ios' ? 6 : 0,
} as const;

/**
 * The app's face (#1500), the web's rounded one: every Text and TextInput
 * of the app's takes it (`native/index.tsx`, `face.ts`). `fonts` gives it to the navigators'
 * headers and tab labels, at their weights (`Theme['fonts']`).
 */
export { ROUNDED };
export const fonts = {
  regular: { fontFamily: ROUNDED, fontWeight: '400' },
  medium: { fontFamily: ROUNDED, fontWeight: '500' },
  bold: { fontFamily: ROUNDED, fontWeight: '600' },
  heavy: { fontFamily: ROUNDED, fontWeight: '700' },
} as const;
