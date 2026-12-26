import { Text, View } from 'react-native';
import type { PlaceRow } from '../pages';
import { themed } from '../theme';
import { Picture } from './Picture';

/** A place's tile: its image, else its icon, else its emoji or initials, as the spaces list drew it. */
export function PlaceTile({ row, size }: { row: PlaceRow; size: number }) {
  const styles = useStyles();
  return (
    <View style={[styles.tile, { width: size, height: size, borderRadius: size / 4 }]}>
      <Picture
        image={row.image}
        symbol={row.symbol}
        size={Math.round(size * 0.6)}
        emoji={
          <Text style={[styles.tileText, { fontSize: Math.round(size * 0.5) }]} numberOfLines={1}>
            {row.badge}
          </Text>
        }
      />
    </View>
  );
}

const useStyles = themed((colors) => ({
  tile: {
    overflow: 'hidden',
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tileText: { fontWeight: '700', color: colors.foreground },
}));
