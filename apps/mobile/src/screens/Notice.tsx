import type { ClientContext } from '@wikistow/client';
import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { colors, space } from '../theme';
import type { Words } from '../words';
import { Button } from './parts';

/**
 * What the notice says, as the web's `UndoNotice`: what happened, with a
 * way to take it back (`undo`), or what failed (`failed`). Each belongs to
 * the session it was made in, and shows only there.
 */
export type Notice = {
  ctx: ClientContext;
  message: string;
  /** Takes it back. Its failure is said in the notice, by `undoFailed`. */
  undo?: () => Promise<void>;
  /** What an Undo's failure says; null where the session ended, which signs the phone out (`signedOut`). */
  undoFailed?: (error: unknown) => string | null;
  signedOut?: () => void;
  failed?: boolean;
  /** Something still going, as a move: the notice stays, with nothing to undo, until what comes next. */
  running?: boolean;
  /** Stops what is still going, as a copy, before it is done: Stop, beside it. */
  stop?: () => void;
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

/** Notices of what is still going, latest last, each as it says now: one a later notice covers comes back once that goes. */
const going: { current: Notice }[] = [];

/** The notice gone: the latest of what is still going, of a session still open, comes back, or none. */
const hide = () => {
  // Read from the end by hand: Hermes may lack `findLast`.
  for (let at = going.length - 1; at >= 0; at -= 1) {
    const entry = going[at];
    if (entry && open.has(entry.current.ctx)) return show(entry.current);
  }
  show(null);
};

/**
 * A notice for something that goes on behind its screen, as a copy, with
 * Stop where it has one: it can't be dismissed, and one a later notice
 * covers comes back once that goes, so Stop stays in reach until it ends.
 */
export function showRunning(first: Notice): {
  /** How far it has got: shown where it is shown, and kept for when it comes back. */
  update(next: Notice): void;
  /** How it went: in its place, or over whatever took its place, so nothing is missed. */
  finish(next: Notice): void;
} {
  const entry = { current: first };
  going.push(entry);
  showNotice(first);
  return {
    update: (next) => {
      const was = entry.current;
      entry.current = next;
      if (shown === was && open.has(next.ctx)) show(next);
    },
    finish: (next) => {
      const at = going.indexOf(entry);
      if (at >= 0) going.splice(at, 1);
      if (open.has(next.ctx)) show(next);
      else if (shown === entry.current) hide();
    },
  };
}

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
 * happened, and Undo. It goes after 10 seconds, or when its session ends,
 * or when dismissed; an Undo running keeps it until it's done, and a
 * failed Undo says why in it.
 */
export function NoticeBar({ ctx, words }: { ctx: ClientContext; words: Words }) {
  const notice = useSyncExternalStore(subscribe, () => shown);
  const above = useSyncExternalStore(onLift, () => lift);
  // An Undo's progress and failure belong to its own notice, not a later one.
  const [undoing, setUndoing] = useState<{
    of: Notice;
    busy: boolean;
    error: string | null;
  } | null>(null);
  const busy = undoing?.of === notice && undoing.busy;
  const error = undoing?.of === notice ? undoing.error : null;
  useEffect(() => {
    // A failure stays until dismissed, so it isn't missed while the tab is
    // hidden; something still going stays until it is done.
    if (!notice || busy || notice.failed || notice.running || error !== null) return;
    const timer = setTimeout(() => shown === notice && hide(), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [notice, busy, error]);
  // A session gone, as at Lock: its notice goes with it, and none after.
  useEffect(() => {
    open.add(ctx);
    return () => {
      open.delete(ctx);
      for (let at = going.length - 1; at >= 0; at -= 1) {
        if (going[at]?.current.ctx === ctx) going.splice(at, 1);
      }
      if (shown?.ctx === ctx) hide();
    };
  }, [ctx]);
  if (!notice || notice.ctx !== ctx) return null;
  const undo = async (item: Notice, run: () => Promise<void>) => {
    setUndoing({ of: item, busy: true, error: null });
    try {
      await run();
      if (shown === item) hide();
      setUndoing((now) => (now?.of === item ? null : now));
    } catch (caught) {
      const failed = item.undoFailed ? item.undoFailed(caught) : words.trash.failed;
      // The session ended: the phone signs out, and its notice goes.
      if (failed === null) {
        if (shown === item) hide();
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
  return (
    <View
      testID="notice"
      style={[styles.bar, { bottom: space.medium + above }]}
      accessibilityRole={failed ? 'alert' : 'summary'}
      accessibilityLiveRegion="polite"
    >
      {/* A long one, as a copy's refusal naming many pages, scrolls within the notice. */}
      <ScrollView style={styles.message}>
        <Text style={[styles.text, failed && styles.failed]}>
          {error ?? (busy ? words.manage.puttingBack : notice.message)}
        </Text>
      </ScrollView>
      {notice.stop && (
        <Button
          testID="notice-stop"
          quiet
          label={words.moves.stop}
          onPress={() => notice.stop?.()}
        />
      )}
      {notice.undo && (
        <Button
          testID="notice-undo"
          quiet
          busy={busy}
          label={words.manage.undo}
          onPress={() => notice.undo && void undo(notice, notice.undo)}
        />
      )}
      {/* What is still going stays until it ends, as the web's running notices do. */}
      {!notice.running && (
        <Pressable
          testID="notice-dismiss"
          accessibilityRole="button"
          accessibilityLabel={words.manage.dismiss}
          disabled={busy}
          onPress={hide}
          hitSlop={12}
        >
          <Ionicons name="close" size={20} color={colors.muted} />
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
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
});
