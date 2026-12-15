// What the page's sheets share (`PageSheets`): their frame, small buttons,
// and what each is given.
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { PageId, SpaceId } from '@wikistow/contracts';
import { useEffect, useRef, type ReactNode } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { colors, space } from '../theme';
import type { PageState, PagesParams, PagesTools } from './PagesTab';

/** What a page's sheet is given: the page as it opened, and the screen's tools. */
export type SheetProps = {
  tools: PagesTools;
  navigation: NativeStackNavigationProp<PagesParams, 'Page'>;
  page: { spaceId: SpaceId; pageId: PageId };
  /** The page as it opened, its version shown or not; null while it opens again. */
  opened: PageState | null;
  /** The older published version shown from History, or null for the latest (or the draft). */
  showing: string | null;
  /** Online, and the session confirmed: what reads and writes the server go by. */
  live: () => boolean;
  /** When something was, as the phone writes a day and time. */
  when: (iso: string) => string;
  onClose: () => void;
  /** What the sheet changed loads again, failed or not. */
  reload: () => void;
};

/** Whether the component is still drawn: a restore it started stops sending once it isn't. */
export function useMounted() {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}

/**
 * A sheet from the bottom over the page, with its title and Close, as the
 * page's menu is drawn (`PageBar`). While `held`, as while it restores,
 * neither Close nor the system's back closes it.
 */
export function Sheet({
  title,
  close,
  onClose,
  held = false,
  testID,
  children,
  footer,
}: {
  title: string;
  /** The words of Close; none where the footer has Cancel. */
  close?: string;
  onClose: () => void;
  held?: boolean;
  testID: string;
  children: ReactNode;
  /** Kept in reach below what scrolls, as a confirmation's choices. */
  footer?: ReactNode;
}) {
  const leave = () => {
    if (!held) onClose();
  };
  return (
    <Modal visible transparent animationType="slide" onRequestClose={leave}>
      {/* Close, below, is what a screen reader offers: the backdrop isn't read twice. */}
      <Pressable style={styles.backdrop} accessible={false} onPress={leave} />
      <View style={styles.sheet} testID={testID} accessibilityViewIsModal>
        <View style={styles.header}>
          <Text style={styles.title} accessibilityRole="header">
            {title}
          </Text>
          {close && (
            <Pressable
              testID={`${testID}-close`}
              accessibilityRole="button"
              accessibilityState={{ disabled: held }}
              disabled={held}
              onPress={leave}
              style={({ pressed }) => [styles.close, (pressed || held) && styles.dimmed]}
            >
              <Text style={styles.closeLabel}>{close}</Text>
            </Pressable>
          )}
        </View>
        <ScrollView contentContainerStyle={styles.body}>{children}</ScrollView>
        {footer && <View style={styles.footer}>{footer}</View>}
      </View>
    </Modal>
  );
}

/** A small button in a sheet's line, as the web's `size="sm"` ones. */
export function SmallButton({
  label,
  onPress,
  disabled = false,
  current = false,
  link = false,
  testID,
  accessibilityLabel,
  expanded,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  /** Showing what it would open, as History's Showing. */
  current?: boolean;
  /** Drawn as a link, as History's Show earlier. */
  link?: boolean;
  testID?: string;
  accessibilityLabel?: string;
  expanded?: boolean;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      {...(accessibilityLabel && { accessibilityLabel })}
      accessibilityState={{ disabled, ...(expanded !== undefined && { expanded }) }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        link ? styles.link : styles.small,
        current && styles.current,
        (pressed || (disabled && !current)) && styles.dimmed,
      ]}
    >
      <Text style={[styles.smallLabel, link && styles.linkLabel]}>{label}</Text>
    </Pressable>
  );
}

export const sheetStyles = StyleSheet.create({
  note: { fontSize: 15, color: colors.muted },
  strong: { fontSize: 15, fontWeight: '700', color: colors.foreground },
  text: { fontSize: 15, color: colors.foreground },
  boxed: {
    fontSize: 15,
    color: colors.foreground,
    backgroundColor: colors.background,
    borderRadius: 12,
    padding: space.small + 4,
  },
});

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.3)' },
  sheet: {
    maxHeight: '85%',
    backgroundColor: colors.card,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingBottom: space.large,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.small,
    paddingHorizontal: space.edge,
    paddingTop: space.medium,
    paddingBottom: space.small,
  },
  title: { flex: 1, fontSize: 20, fontWeight: '800', color: colors.foreground },
  close: { minHeight: 44, justifyContent: 'center', paddingHorizontal: space.small },
  closeLabel: { fontSize: 17, fontWeight: '600', color: colors.primary },
  body: { gap: space.small + 4, paddingHorizontal: space.edge, paddingBottom: space.medium },
  footer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: space.small,
    paddingHorizontal: space.edge,
    paddingTop: space.small,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  small: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: space.small + 4,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  current: { backgroundColor: colors.background },
  link: { minHeight: 40, justifyContent: 'center' },
  smallLabel: { fontSize: 15, fontWeight: '600', color: colors.foreground },
  linkLabel: { color: colors.primary },
  dimmed: { opacity: 0.55 },
});
