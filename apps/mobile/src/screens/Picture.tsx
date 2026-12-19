// A page's, folder's or space's picture on the phone (#1363), as the web
// draws one (`packages/ui/src/components/symbol-icon.tsx`): its own image,
// else its icon of the icon set, Lucide, drawn in the text colour, else
// its emoji, which also shows for an icon this app's set doesn't have.
import { SYMBOL_STROKE, symbolShapes, symbolSvg } from '@wikistow/client/symbols';
import { useState, type ComponentType, type ReactNode } from 'react';
import { Image } from 'react-native';
import Svg, { Circle, Ellipse, Line, Path, Polygon, Polyline, Rect } from 'react-native-svg';
import { symbols } from '../symbol-set';
import { useColors } from '../theme';

// The shapes Lucide draws with (`symbolShapes` keeps only these), each
// given its geometry as written.
const SHAPES: Record<string, unknown> = {
  path: Path,
  circle: Circle,
  ellipse: Ellipse,
  line: Line,
  polygon: Polygon,
  polyline: Polyline,
  rect: Rect,
};

/** Whether this app's icon set has `name`, by its name or an older one. */
export const hasSymbol = (name: string | null): name is string =>
  name !== null && symbols().get(name) !== undefined;

/**
 * An icon of the set, `size` points square, in `colour` (the text colour
 * unless given), or `fallback` for a name the set doesn't have.
 * Decorative unless given `label`.
 */
export function SymbolIcon({
  name,
  size,
  colour,
  fallback,
  label,
}: {
  name: string;
  size: number;
  colour?: string;
  fallback: ReactNode;
  label?: string;
}) {
  const colors = useColors();
  const data = symbols().get(name);
  if (!data) return fallback;
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      // The stroke, and the fill of the few icons that fill a dot (`currentColor`).
      color={colour ?? colors.foreground}
      stroke={colour ?? colors.foreground}
      strokeWidth={SYMBOL_STROKE}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...(label
        ? { accessible: true, accessibilityRole: 'image' as const, accessibilityLabel: label }
        : {
            accessibilityElementsHidden: true,
            importantForAccessibility: 'no-hide-descendants' as const,
          })}
    >
      {symbolShapes(data.node).map(({ tag, attrs }, at) => {
        const Shape = SHAPES[tag] as ComponentType<Record<string, string>> | undefined;
        return Shape ? <Shape key={String(at)} {...attrs} /> : null;
      })}
    </Svg>
  );
}

/**
 * What fills a folder's or space's tile, or a page's badge: its image
 * filling it, else its icon at `size` points, else `emoji`. An image that
 * fails to load shows what it would have without it, as on the web.
 */
export function Picture({
  image,
  symbol,
  size,
  emoji,
  colour,
}: {
  image: string | null;
  symbol: string | null;
  size: number;
  emoji: ReactNode;
  /** The icon's colour: the text colour unless given. */
  colour?: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  if (image && failed !== image) {
    return (
      <Image
        source={{ uri: image }}
        style={{ width: '100%', height: '100%' }}
        accessibilityIgnoresInvertColors
        onError={() => setFailed(image)}
      />
    );
  }
  return symbol ? (
    <SymbolIcon name={symbol} size={size} fallback={emoji} {...(colour && { colour })} />
  ) : (
    emoji
  );
}

/**
 * The icon `name` names as SVG markup for the reader, in its text colour
 * and named `label(name)` for a screen reader, or null for none or a name
 * this app's set doesn't have, which shows the emoji.
 */
export function symbolMarkup(name: string | null, label: (name: string) => string): string | null {
  const data = name === null ? undefined : symbols().get(name);
  return data && name !== null ? symbolSvg(data.node, { label: label(name) }) : null;
}
