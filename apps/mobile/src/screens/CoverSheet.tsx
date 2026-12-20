// A page's cover as its editor changes it on the phone (#1244), as the
// web's draft view does (`packages/ui/src/page/cover/*`): its emoji, icon
// of the icon set or image (#1363), and its banner, the theme's gradient,
// a preset or an image uploaded here, its focal point, height and fade,
// or none. Each change goes into the draft with the
// editor's next save (`EditSession.setCover`).
import type { BannerChoice, BannerPreset, CoverChanges, ShownCover } from '@wikistow/client';
import type { IconMediaType } from '@wikistow/client/pictures';
import { symbolWords } from '@wikistow/client/symbols';
import { useEffect, useRef, useState } from 'react';
import { Alert, Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PRESET_COLOURS, PRESET_NAMES } from '../cover';
import type { ReadyImage } from '../image-prep';
import { space, themed, useColors } from '../theme';
import { filled, type Words } from '../words';
import { EmojiSheet } from './EmojiSheet';
import type { ImageChoice } from './ImageTab';
import { Button, Problem } from './parts';
import { Picture } from './Picture';

const presetLabel = (words: Words, name: BannerPreset | 'theme') =>
  words.looks[`banner${name[0]!.toUpperCase()}${name.slice(1)}` as keyof Words['looks']];

/** An image banner as this app writes it, with `patch` over its focal point, height or fade. */
const imageBanner = (
  banner: Extract<ShownCover['banner'], { kind: 'image' }>,
  patch: { focal?: number; height?: number; fade?: number },
): BannerChoice => {
  const height = patch.height ?? banner.height;
  const fade = patch.fade ?? banner.fade;
  return {
    kind: 'image',
    attachmentId: banner.attachmentId,
    focal: patch.focal ?? banner.focal,
    ...(height !== undefined && { height }),
    ...(fade !== undefined && { fade }),
  };
};

/** A swatch of a banner, its colours side by side, as a native view can't draw a CSS gradient. */
function Swatch({ colours }: { colours: readonly string[] }) {
  const styles = useStyles();
  return (
    <View style={styles.swatch}>
      {colours.map((colour, at) => (
        <View key={at} style={[styles.band, { backgroundColor: colour }]} />
      ))}
    </View>
  );
}

/** −, the value, + for one of an image banner's settings, 0 to 100 in tens, as the web's slider moves. */
function Stepper({
  label,
  value,
  text,
  onChange,
  testID,
}: {
  label: string;
  value: number;
  text: string;
  onChange: (value: number) => void;
  testID: string;
}) {
  const styles = useStyles();
  const step = (by: number) =>
    onChange(Math.min(100, Math.max(0, Math.round((value + by) / 10) * 10)));
  return (
    <View style={styles.stepper} accessible={false}>
      <Text style={styles.stepLabel}>{label}</Text>
      <View
        style={styles.stepLine}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityValue={{ min: 0, max: 100, now: value, text }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={({ nativeEvent }) =>
          step(nativeEvent.actionName === 'increment' ? 10 : -10)
        }
      >
        <Pressable
          testID={`${testID}-less`}
          onPress={() => step(-10)}
          disabled={value <= 0}
          style={({ pressed }) => [styles.stepButton, (pressed || value <= 0) && styles.dimmed]}
          hitSlop={8}
        >
          <Text style={styles.stepSign}>−</Text>
        </Pressable>
        <Text style={styles.stepValue}>{text}</Text>
        <Pressable
          testID={`${testID}-more`}
          onPress={() => step(10)}
          disabled={value >= 100}
          style={({ pressed }) => [styles.stepButton, (pressed || value >= 100) && styles.dimmed]}
          hitSlop={8}
        >
          <Text style={styles.stepSign}>+</Text>
        </Pressable>
      </View>
    </View>
  );
}

/**
 * The cover's sheet: the page's emoji, from the emoji picker, or none; its
 * image taken out, so the emoji shows again; and its banner. Choosing an
 * emoji drops the image or icon in its place, as the web's picker does.
 */
export function CoverSheet({
  words,
  cover,
  change,
  upload,
  choseAgain,
  imageOf,
  inSpace,
  onClose,
}: {
  words: Words;
  /** The cover as the next save gives it (`EditSession.cover`). */
  cover: ShownCover;
  /** Make a change, as `EditSession.setCover` takes it. */
  change: (changes: CoverChanges) => void;
  /**
   * Pick an image from the phone's photos and make it the banner or the
   * icon (#1363), or make one already in the space the icon (`chosen`,
   * #1412): true once shown. Rejects with a message to show.
   */
  upload: (
    kind: 'banner' | 'icon',
    wanted?: () => boolean,
    chosen?: ReadyImage<IconMediaType>,
  ) => Promise<boolean>;
  /** The space whose images the icon's In this space offers again. */
  inSpace: ImageChoice['inSpace'];
  /** The banner chosen already, chosen again: it overtakes an upload under way, as on the web. */
  choseAgain: (kind: 'banner') => void;
  /** One of the draft's images as a `data:` address, or null where it can't be read. */
  imageOf: (id: string) => Promise<string | null>;
  onClose: () => void;
}) {
  const styles = useStyles();
  // The page's image, read once for each image it shows.
  const iconId = cover.icon?.attachmentId ?? null;
  // The read of the image in use: its address, or null where it can't be read.
  const [iconImage, setIconImage] = useState<{ id: string; address: string | null } | null>(null);
  const reader = useRef(imageOf);
  reader.current = imageOf;
  useEffect(() => {
    if (iconId === null) return;
    let current = true;
    void reader.current(iconId).then(
      (address) => {
        if (current) setIconImage({ id: iconId, address });
      },
      () => {
        if (current) setIconImage({ id: iconId, address: null });
      },
    );
    return () => {
      current = false;
    };
  }, [iconId]);
  const shownImage = iconImage && iconImage.id === iconId ? iconImage.address : null;
  // In this space waits for that read, so it doesn't offer the image in
  // use again; one that can't be read can't be told apart by its bytes, so
  // then it offers none.
  const iconRead = iconId === null || (iconImage?.id === iconId && iconImage.address !== null);
  // A banner upload under way, and what came of the last one.
  const [bannerBusy, setBannerBusy] = useState(false);
  const [bannerProblem, setBannerProblem] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const uploadBanner = async () => {
    if (bannerBusy) return;
    setBannerProblem(null);
    setBannerBusy(true);
    try {
      await upload('banner');
    } catch (error) {
      const said = error instanceof Error ? error.message : words.edit.fileNotAdded;
      // It goes on after the sheet closes; a failure then is said over the editor.
      if (mounted.current) setBannerProblem(said);
      else Alert.alert(said);
    } finally {
      if (mounted.current) setBannerBusy(false);
    }
  };
  // The palette's own band, as the reader draws it in the palette shown.
  const { cover: themeColours } = useColors();
  const w = words.looks;
  const insets = useSafeAreaInsets();
  const [picking, setPicking] = useState(false);
  const { banner } = cover;
  const symbol = cover.symbol?.name ?? null;
  // An image an older app added beside the icon shows in its place, as on the web.
  const drawnSymbol = cover.icon ? null : symbol;
  const chosen = banner.kind === 'preset' ? banner.name : banner.kind === 'theme' ? 'theme' : null;
  const setBanner = (next: BannerChoice | null) => change({ banner: next });
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        {/* Each choice is in the draft at once, as the web's: Close, never Cancel. */}
        <Pressable style={styles.grow} accessibilityLabel={words.files.close} onPress={onClose} />
        <View
          testID="cover-sheet"
          style={[styles.sheet, { paddingBottom: insets.bottom + space.medium }]}
          accessibilityViewIsModal
        >
          <View style={styles.header}>
            <Text style={styles.title} accessibilityRole="header">
              {w.icon}
            </Text>
            <Pressable
              testID="cover-close"
              accessibilityRole="button"
              onPress={onClose}
              style={styles.close}
            >
              <Text style={styles.closeLabel}>{words.files.close}</Text>
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={styles.body}>
            <View style={styles.line}>
              <Pressable
                testID="cover-emoji"
                accessibilityRole="button"
                accessibilityLabel={
                  cover.icon
                    ? w.changeImage
                    : drawnSymbol
                      ? filled(words.symbols.change, { name: symbolWords(drawnSymbol) })
                      : cover.emoji
                        ? filled(w.changeEmoji, { emoji: cover.emoji })
                        : w.addEmoji
                }
                onPress={() => setPicking(true)}
                style={({ pressed }) => [styles.pick, pressed && styles.dimmed]}
              >
                <View style={styles.badge}>
                  <Picture
                    image={shownImage}
                    symbol={drawnSymbol}
                    size={38}
                    emoji={<Text style={styles.badgeEmoji}>{cover.emoji ?? '+'}</Text>}
                  />
                </View>
              </Pressable>
              {cover.icon && (
                <Button
                  testID="cover-remove-image"
                  quiet
                  label={w.imageRemove}
                  onPress={() => change({ icon: null })}
                />
              )}
            </View>
            <Text style={styles.title} accessibilityRole="header">
              {w.banner}
            </Text>
            <View style={styles.swatches}>
              {(['theme', ...PRESET_NAMES] as const).map((name) => (
                <Pressable
                  key={name}
                  testID={`cover-banner-${name}`}
                  accessibilityRole="button"
                  accessibilityLabel={presetLabel(words, name)}
                  accessibilityState={{ selected: chosen === name }}
                  // The one chosen already changes nothing, so the draft isn't
                  // touched; it still counts as chosen over an upload under way.
                  onPress={() =>
                    chosen === name
                      ? choseAgain('banner')
                      : setBanner(name === 'theme' ? { kind: 'theme' } : { kind: 'preset', name })
                  }
                  style={styles.choice}
                >
                  <View style={[styles.ring, chosen === name && styles.ringChosen]}>
                    <Swatch colours={name === 'theme' ? themeColours : PRESET_COLOURS[name]} />
                  </View>
                  <Text style={styles.choiceName}>{presetLabel(words, name)}</Text>
                </Pressable>
              ))}
            </View>
            {banner.kind === 'image' && (
              <>
                <Stepper
                  testID="cover-focal"
                  label={w.focal}
                  value={banner.focal}
                  text={filled(w.focalValue, { n: String(banner.focal) })}
                  onChange={(focal) => setBanner(imageBanner(banner, { focal }))}
                />
                <Stepper
                  testID="cover-height"
                  label={w.height}
                  value={banner.height ?? 0}
                  text={filled(w.heightValue, { n: String(banner.height ?? 0) })}
                  onChange={(height) => setBanner(imageBanner(banner, { height }))}
                />
                <Stepper
                  testID="cover-fade"
                  label={w.fade}
                  value={banner.fade ?? 0}
                  text={filled(w.fadeValue, { n: String(banner.fade ?? 0) })}
                  onChange={(fade) => setBanner(imageBanner(banner, { fade }))}
                />
              </>
            )}
            <View style={styles.line}>
              <Button
                testID="cover-upload-banner"
                label={bannerBusy ? w.bannerEncrypting : w.bannerUpload}
                busy={bannerBusy}
                onPress={() => void uploadBanner()}
              />
              {banner.kind !== 'theme' && (
                <Button
                  testID="cover-remove-banner"
                  quiet
                  label={w.bannerRemove}
                  onPress={() => setBanner(null)}
                />
              )}
            </View>
            {bannerProblem ? <Problem>{bannerProblem}</Problem> : null}
            <Text style={styles.note}>{w.bannerNote}</Text>
          </ScrollView>
        </View>
      </View>
      {picking && (
        <EmojiSheet
          words={words}
          current={cover.emoji}
          // Choosing an emoji drops the image or icon in its place, so it shows.
          onPick={(emoji) => change({ emoji, icon: null, symbol: null })}
          {...(cover.emoji && { onRemove: () => change({ emoji: null }) })}
          // Choosing an icon drops the image in its place; the emoji stays to fall back on.
          symbol={{
            current: symbol,
            onPick: (name) => change({ symbol: { name }, icon: null }),
            onRemove: () => change({ symbol: null }),
          }}
          // An image picked shows in place of the emoji or icon; the emoji stays to fall back on.
          image={{
            current: shownImage,
            onPick: (wanted, chosen) => upload('icon', wanted, chosen),
            ...(inSpace && { inSpace: { ...inSpace, ready: iconRead } }),
            ...(cover.icon && { onRemove: () => change({ icon: null }) }),
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </Modal>
  );
}

const useStyles = themed((colors) => ({
  backdrop: { flex: 1, backgroundColor: 'rgba(0, 0, 0, 0.4)' },
  grow: { flex: 1 },
  sheet: {
    maxHeight: '85%',
    backgroundColor: colors.card,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingHorizontal: space.medium,
    paddingTop: space.medium,
  },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.small },
  title: { flex: 1, fontSize: 17, fontWeight: '700', color: colors.foreground },
  close: { minHeight: 44, justifyContent: 'center', paddingHorizontal: space.small },
  closeLabel: { fontSize: 17, fontWeight: '600', color: colors.primary },
  body: { gap: space.small + 4, paddingBottom: space.medium },
  line: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.medium },
  note: { fontSize: 14, lineHeight: 20, color: colors.muted },
  pick: {
    padding: 4,
    borderRadius: 16,
    borderWidth: 2,
    borderStyle: 'dashed',
    borderColor: colors.border,
  },
  badge: {
    width: 56,
    height: 56,
    borderRadius: 14,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeEmoji: { fontSize: 32, color: colors.muted },
  swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: space.small + 4 },
  choice: { alignItems: 'center', gap: 4, width: 76 },
  ring: { padding: 3, borderRadius: 12, borderWidth: 2, borderColor: 'transparent' },
  ringChosen: { borderColor: colors.primary },
  swatch: { width: 64, height: 36, borderRadius: 8, overflow: 'hidden', flexDirection: 'row' },
  band: { flex: 1 },
  choiceName: { fontSize: 13, fontWeight: '600', color: colors.foreground },
  stepper: { gap: 4 },
  stepLabel: { fontSize: 15, fontWeight: '700', color: colors.foreground },
  stepLine: { flexDirection: 'row', alignItems: 'center', gap: space.medium },
  stepButton: {
    width: 44,
    height: 44,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepSign: { fontSize: 22, fontWeight: '700', color: colors.foreground },
  stepValue: { flex: 1, fontSize: 15, color: colors.foreground },
  dimmed: { opacity: 0.5 },
}));
