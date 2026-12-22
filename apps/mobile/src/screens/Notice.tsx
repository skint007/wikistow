import type { ClientContext } from '@wikistow/client';
import { Ionicons } from '@expo/vector-icons';
import { useIsFocused } from '@react-navigation/native';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { space, themed, useColors } from '../theme';
import type { Words } from '../words';
import { saidUnder } from '../trust-checked';
import { Button } from './parts';
import { ClearOfBars } from './tab-bar';
import { useTrustNow } from './trust-now';

/**
 * What the notice says, as the web's `UndoNotice`: what happened, with a
 * way to take it back (`undo`), or what failed (`failed`). Each belongs to
 * the session it was made in, and shows only there.
 */
export type Notice = {
  ctx: ClientContext;
  message: string;
  /**
   * Where `message` names a page by a title checked as the phone trusted
   * at `trustAt`: once that narrows, as after a decline under You, it says
   * `untitled` in its place, which names none (#1479).
   */
  named?: { trustAt: number; untitled: string };
  /** Takes it back. Its failure is said in the notice, by `undoFailed`. */
  undo?: () => Promise<void>;
  /** What an Undo's failure says; null where the session ended, which signs the phone out (`signedOut`). */
  undoFailed?: (error: unknown) => string | null;
  signedOut?: () => void;
  failed?: boolean;
  /** Something still going, as a move: the notice stays, with nothing to undo, until what comes next. */
  running?: boolean;
};

/** The sessions whose notice bar is shown: a notice of any other, as one finished after a lock, is dropped. */
const open = new Set<ClientContext>();

let shown: Notice | null = null;
const listeners = new Set<() => void>();
const show = (next: Notice | null) => {
  shown = next;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Show `notice` in place of any other, if its session is still open. */
export const showNotice = (notice: Notice) => {
  if (open.has(notice.ctx)) show(notice);
};

/**
 * What the screen in front shows at the bottom, which the notice sits
 * above: a page's bar (`PageBar`), so the notice never covers its actions.
 * The tallest asked for, while any is.
 */
const lifts = new Map<symbol, number>();
let lift = 0;
const lifted = new Set<() => void>();
const setLift = () => {
  lift = Math.max(0, ...lifts.values());
  for (const listener of lifted) listener();
};
const onLift = (listener: () => void) => {
  lifted.add(listener);
  return () => void lifted.delete(listener);
};

/** While `active`, the notice sits `height` higher, above what the screen shows at its bottom. */
export function useNoticeLift(height: number, active: boolean): void {
  useEffect(() => {
    if (!active || height <= 0) return;
    const key = Symbol('lift');
    lifts.set(key, height);
    setLift();
    return () => {
      lifts.delete(key);
      setLift();
    };
  }, [height, active]);
}

// How long a notice stays, as on the web.
const SHOWN_MS = 10_000;

/**
 * The notice above the tab bar after a delete, a move or a sort: what
 * happened, and Undo. It goes after the Pages tab has shown it for 10
 * seconds, or when its session ends, or when dismissed; an Undo running
 * keeps it until it's done, and a failed Undo says why in it.
 */
export function NoticeBar({ ctx, words }: { ctx: ClientContext; words: Words }) {
  const colors = useColors();
  const styles = useStyles();
  const notice = useSyncExternalStore(subscribe, () => shown);
  const above = useSyncExternalStore(onLift, () => lift);
  const trustNow = useTrustNow(ctx);
  // An Undo's progress and failure belong to its own notice, not a later one.
  const [undoing, setUndoing] = useState<{
    of: Notice;
    busy: boolean;
    error: string | null;
  } | null>(null);
  const busy = undoing?.of === notice && undoing.busy;
  const error = undoing?.of === notice ? undoing.error : null;
  // Drawn in the Pages tab: its time runs only while that tab shows, so
  // one that ends while another tab is in front is still seen, with its
  // Undo, on coming back (#1366).
  const inView = useIsFocused();
  useEffect(() => {
    // A failure stays until dismissed, so it isn't missed while the tab is
    // hidden; something still going stays until it is done.
    if (!inView || !notice || busy || notice.failed || notice.running || error !== null) return;
    const timer = setTimeout(() => shown === notice && show(null), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [inView, notice, busy, error]);
  // A session gone, as at Lock: its notice goes with it, and none after.
  useEffect(() => {
    open.add(ctx);
    return () => {
      open.delete(ctx);
      if (shown?.ctx === ctx) show(null);
    };
  }, [ctx]);
  if (!notice || notice.ctx !== ctx) return null;
  const undo = async (item: Notice, run: () => Promise<void>) => {
    setUndoing({ of: item, busy: true, error: null });
    try {
      await run();
      if (shown === item) show(null);
      setUndoing((now) => (now?.of === item ? null : now));
    } catch (caught) {
      const failed = item.undoFailed ? item.undoFailed(caught) : words.trash.failed;
      // The session ended: the phone signs out, and its notice goes.
      if (failed === null) {
        if (shown === item) show(null);
        setUndoing((now) => (now?.of === item ? null : now));
        item.signedOut?.();
        return;
      }
      const text = failed;
      // Its notice went meanwhile: the failure takes its place.
      if (shown !== item) showNotice({ ctx: item.ctx, message: text, failed: true });
      else setUndoing((now) => (now?.of === item ? { of: item, busy: false, error: text } : now));
    }
  };
  const failed = notice.failed || error !== null;
  const message = saidUnder(notice, trustNow);
  return (
    // Above the tab bar iOS draws over the screen; a page's own bar, whose
    // height is asked for (`above`), counts the phone's edge itself.
    <ClearOfBars bottom={above === 0} style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <View style={styles.room} pointerEvents="box-none">
        <View
          testID="notice"
          style={[styles.bar, { bottom: space.medium + above }]}
          accessibilityRole={failed ? 'alert' : 'summary'}
          accessibilityLiveRegion="polite"
        >
          {/* A long one, as a copy's refusal naming many pages, scrolls within the notice. */}
          <ScrollView style={styles.message}>
            <Text style={[styles.text, failed && styles.failed]}>
              {error ?? (busy ? words.manage.puttingBack : message)}
            </Text>
          </ScrollView>
          {notice.undo && (
            <Button
              testID="notice-undo"
              quiet
              busy={busy}
              label={words.manage.undo}
              onPress={() => notice.undo && void undo(notice, notice.undo)}
            />
          )}
          <Pressable
            testID="notice-dismiss"
            accessibilityRole="button"
            accessibilityLabel={words.manage.dismiss}
            disabled={busy}
            onPress={() => show(null)}
            hitSlop={12}
          >
            <Ionicons name="close" size={20} color={colors.muted} />
          </Pressable>
        </View>
      </View>
    </ClearOfBars>
  );
}

const useStyles = themed((colors) => ({
  room: { flex: 1 },
  bar: {
    position: 'absolute',
    left: space.medium,
    right: space.medium,
    bottom: space.medium,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.medium,
    padding: space.medium,
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    elevation: 4,
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
  },
  message: { flex: 1, maxHeight: 200 },
  text: { fontSize: 15, color: colors.foreground },
  failed: { color: colors.problem },
}));
