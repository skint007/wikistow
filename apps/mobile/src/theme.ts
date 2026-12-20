// The app's colours and sizes. The colours are the web app's palettes
// (`src/palettes.ts`), and the one shown follows the account's choice, as on
// the web (#1263). Screens read them through a hook (`useColors`, or a
// `themed` sheet's), so a palette chosen while the app runs redraws every
// screen at once.
import { createContext, use } from 'react';
import { StyleSheet } from 'react-native';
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

/** What `StyleSheet.create` takes. */
type Sheet = Parameters<typeof StyleSheet.create>[0];

export const space = { small: 8, medium: 16, large: 24, edge: 24 } as const;
