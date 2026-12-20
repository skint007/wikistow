// The picker's Image tab (#1363), as the web's (`ImageTab` in
// `packages/ui/src/page/cover/emoji-picker.tsx`): the image in use, Remove
// image, and Upload an image…, which picks one from the phone's photos,
// resizes and encodes it on the phone (`image-prep.ts`), and keeps it, and
// In this space, which offers the space's images again (#1412,
// `space-images.ts`). The picker closes once one is kept.
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import type { IconMediaType } from '@wikistow/client/pictures';
import type { PageId, SpaceId } from '@wikistow/contracts';
import { useEffect, useRef, useState } from 'react';
import { Image, Pressable, ScrollView, Text, View } from 'react-native';
import { refusalText, type ReadyImage } from '../image-prep';
import { isolated, shown, type Tree } from '../pages';
import { imageSources, spaceImages, type SpaceImage } from '../space-images';
import { decryptedIcon, type PageIcon } from '../page-icons';
import { space, themed } from '../theme';
import { filled, type Words } from '../words';
import { shownData, treeOptions, type PagesTools } from './PagesTab';
import { Button, Problem } from './parts';

/** What the Image tab shows and does. */
export type ImageChoice = {
  /** The image in use, as an address to show, or null for none or one not loaded. */
  current: string | null;
  /**
   * Pick an image and keep it: true once kept, false if the person chose
   * none. `chosen` is one already in the space, its bytes kept as they are;
   * without it, the person picks one from the phone's photos. `wanted`
   * turns false once the tab is gone, as when the picker is closed or
   * another tab chosen: a pick still being made ready then keeps nothing.
   * Rejects with a message to show.
   */
  onPick: (wanted: () => boolean, chosen?: ReadyImage<IconMediaType>) => Promise<boolean>;
  /**
   * The space whose images are offered again (In this space), with the
   * tools to read them; `ready` false while the image in use is still
   * being read, or can't be.
   */
  inSpace?: { tools: PagesTools; spaceId: SpaceId; ready?: boolean } | undefined;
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
  const pick = async (chosen?: ReadyImage<IconMediaType>) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const kept = await choice.onPick(() => mounted.current, chosen);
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
  // It scrolls: the image in use and twelve from the space can push Upload
  // below a short phone's sheet.
  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.tab}>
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
      <InSpace
        words={words}
        current={choice.current}
        where={choice.inSpace}
        disabled={busy}
        onPick={(image) => void pick(image.icon)}
      />
      <Button
        testID="image-upload"
        label={busy ? words.looks.imageResizing : words.looks.imageUpload}
        busy={busy}
        onPress={() => void pick()}
      />
      {problem ? <Problem>{problem}</Problem> : null}
      <Text style={styles.note}>{words.looks.bannerNote}</Text>
    </ScrollView>
  );
}

/**
 * The images already in the space, to use again, as the web's
 * `SpaceImages`: the space's and its folders' own, and the pages' image
 * icons the tree already drew (#1440), found as the tab opens and again as
 * the space's tree changes, as when access to a folder is withdrawn, or the
 * tree draws another. Picking one copies its bytes, as if its file had been chosen
 * again, if the tree as the Pages tab shows it now still has it.
 */
function InSpace({
  words,
  current,
  where,
  disabled,
  onPick,
}: {
  words: Words;
  current: string | null;
  where: ImageChoice['inSpace'];
  disabled: boolean;
  onPick: (image: SpaceImage) => void;
}) {
  const styles = useStyles();
  const queries = useQueryClient();
  const [images, setImages] = useState<SpaceImage[]>([]);
  // The tree the Pages tab holds, never fetched again for this, as the
  // web's, and as the tab shows it: none once a refresh was refused.
  const tree = shownData(
    useQuery({
      ...treeOptions(where?.tools as PagesTools, where?.spaceId as SpaceId),
      enabled: false,
    }),
  );
  const ready = where?.ready !== false;
  const folderIconOf = where?.tools.library.folderIconOf;
  const spaceId = where?.spaceId;
  // Each page icon the tree reads, looked for again once it lands.
  const [drawn, setDrawn] = useState(0);
  useEffect(
    () =>
      queries.getQueryCache().subscribe((event) => {
        if (
          event.type === 'updated' &&
          event.action.type === 'success' &&
          event.query.queryKey[0] === 'page-icon'
        )
          setDrawn((count) => count + 1);
      }),
    [queries],
  );
  useEffect(() => {
    setImages([]);
    // Not before the image in use is known, so it isn't offered again.
    if (!tree || !ready || !folderIconOf || !spaceId) return;
    let open = true;
    // Only what the tree already opened to draw: nothing is read for this.
    const decrypted = (pageId: PageId, icon: PageIcon) =>
      decryptedIcon(queries, spaceId, pageId, icon);
    void spaceImages(tree, folderIconOf, current, decrypted)
      .then((found) => {
        if (open) setImages(found);
      })
      .catch(() => {});
    return () => {
      open = false;
    };
  }, [tree, folderIconOf, current, ready, spaceId, queries, drawn]);
  if (!where || images.length === 0) return null;
  const pick = (image: SpaceImage) => {
    // Only one the tree still has, as the Pages tab shows it now: access
    // may have gone meanwhile.
    const state = queries.getQueryState<Tree>(['tree', where.spaceId]);
    const now = shownData({ data: state?.data, error: state?.error } as UseQueryResult<Tree>);
    if (!now || !imageSources(now, where.tools.library.folderIconOf).has(image.source)) {
      setImages((shownNow) => shownNow.filter((each) => each !== image));
      return;
    }
    onPick(image);
  };
  return (
    <View style={styles.inSpace} testID="image-in-space">
      <Text style={styles.label}>{words.spaceImages.inSpace}</Text>
      <View style={styles.images}>
        {images.map((image, at) => (
          <Pressable
            key={image.source}
            testID={`image-in-space-${at}`}
            accessibilityRole="button"
            accessibilityLabel={
              image.name
                ? filled(words.spaceImages.useOf, { name: isolated(shown(image.name)) })
                : words.spaceImages.use
            }
            disabled={disabled}
            onPress={() => pick(image)}
            style={({ pressed }) => [styles.tile, (pressed || disabled) && styles.dimmed]}
          >
            <Image
              source={{ uri: image.address }}
              style={styles.fill}
              accessibilityIgnoresInvertColors
            />
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const useStyles = themed((colors) => ({
  tab: { gap: space.small + 4, paddingVertical: space.small },
  scroll: { flexGrow: 0, flexShrink: 1 },
  line: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.medium },
  preview: {
    width: 64,
    height: 64,
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: colors.background,
  },
  fill: { width: '100%', height: '100%' },
  inSpace: { gap: space.small },
  label: { fontSize: 13, fontWeight: '700', color: colors.muted },
  images: { flexDirection: 'row', flexWrap: 'wrap', gap: space.small },
  tile: {
    width: 48,
    height: 48,
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: colors.background,
  },
  dimmed: { opacity: 0.5 },
  note: { fontSize: 14, lineHeight: 20, color: colors.muted },
}));
