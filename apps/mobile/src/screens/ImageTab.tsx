// The picker's Image tab (#1363), as the web's (`ImageTab` in
// `packages/ui/src/page/cover/emoji-picker.tsx`): the image in use, Remove
// image, and Upload an image…, which picks one from the phone's photos,
// resizes and encodes it on the phone (`image-prep.ts`), and keeps it.
// The picker closes once it is kept.
import { useEffect, useRef, useState } from 'react';
import { Image, Text, View } from 'react-native';
import { refusalText } from '../image-prep';
import { space, themed } from '../theme';
import type { Words } from '../words';
import { Button, Problem } from './parts';

/** What the Image tab shows and does. */
export type ImageChoice = {
  /** The image in use, as an address to show, or null for none or one not loaded. */
  current: string | null;
  /**
   * Pick an image and keep it: true once kept, false if the person chose
   * none. `wanted` turns false once the tab is gone, as when the picker is
   * closed or another tab chosen: a pick still being made ready then keeps
   * nothing. Rejects with a message to show.
   */
  onPick: (wanted: () => boolean) => Promise<boolean>;
  /** Offers Remove image while there is one. */
  onRemove?: (() => void) | undefined;
  /** Why the image can't change now, as offline: the tab says so, and offers nothing. */
  waits?: string | null | undefined;
};

export function ImageTab({
  words,
  choice,
  onDone,
}: {
  words: Words;
  choice: ImageChoice;
  /** Closes the picker. */
  onDone: () => void;
}) {
  const styles = useStyles();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The picker is another screen of the phone's, and making an image ready
  // takes a while: the tab may be gone when either ends, and then nothing is kept.
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const preview = choice.current && (
    <View style={styles.preview}>
      <Image
        source={{ uri: choice.current }}
        style={styles.fill}
        accessibilityIgnoresInvertColors
        accessibilityLabel={words.looks.changeImage}
      />
    </View>
  );
  if (choice.waits) {
    return (
      <View style={styles.tab}>
        {preview}
        <Text style={styles.note}>{choice.waits}</Text>
      </View>
    );
  }
  const pick = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const kept = await choice.onPick(() => mounted.current);
      if (kept && mounted.current) onDone();
    } catch (error) {
      if (!mounted.current) return;
      setProblem(
        refusalText(words, error) ??
          (error instanceof Error ? error.message : words.edit.fileNotAdded),
      );
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  return (
    <View style={styles.tab}>
      {(preview || choice.onRemove) && (
        <View style={styles.line}>
          {preview}
          {choice.onRemove && (
            <Button
              testID="image-remove"
              quiet
              label={words.looks.imageRemove}
              disabled={busy}
              onPress={() => {
                choice.onRemove?.();
                onDone();
              }}
            />
          )}
        </View>
      )}
      <Button
        testID="image-upload"
        label={busy ? words.looks.imageResizing : words.looks.imageUpload}
        busy={busy}
        onPress={() => void pick()}
      />
      {problem ? <Problem>{problem}</Problem> : null}
      <Text style={styles.note}>{words.looks.bannerNote}</Text>
    </View>
  );
}

const useStyles = themed((colors) => ({
  tab: { gap: space.small + 4, paddingVertical: space.small },
  line: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.medium },
  preview: {
    width: 64,
    height: 64,
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: colors.background,
  },
  fill: { width: '100%', height: '100%' },
  note: { fontSize: 14, lineHeight: 20, color: colors.muted },
}));
