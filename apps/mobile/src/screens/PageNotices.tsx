import { Ionicons } from '@expo/vector-icons';
import type { View } from '@wikistow/client';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View as Box } from 'react-native';
import type { PageNotes } from '../page-notes';
import { space, themed, useColors } from '../theme';

/**
 * What the page says above its body (`pageNotes`), as the web's pills and
 * notes: Published and Draft, a press on the other one switching to it;
 * Not published yet, whose hint a press says; who edited the draft, when an
 * agent did; that the page moved; that a change waits on this phone.
 */
export function PageNotices({
  notes,
  when,
  onSwitch,
  onCancelPublish,
  cancel,
  onDiscardFailed = null,
  discard = '',
  publicLink = null,
}: {
  notes: PageNotes;
  /** When something was, as the phone writes a day and time. */
  when: (iso: string) => string;
  onSwitch: (view: View) => void;
  /** Cancel the Publish waiting on this phone, until it is sent. */
  onCancelPublish: (() => void) | null;
  /** The words of Cancel. */
  cancel: string;
  /**
   * Let go of a Publish of this phone's that stopped, which otherwise waits
   * here, holding up a restore of the page, until Publish replaces it
   * (ADR 0009, decision 8's Discard).
   */
  onDiscardFailed?: (() => void) | null;
  /** The words of Discard. */
  discard?: string;
  /**
   * The page has a public link (#1356), as the web's page says to everyone
   * who sees it: its words and hint, and for someone who can publish the
   * page, opening Share public link….
   */
  publicLink?: { label: string; open: string; hint: string; onOpen: (() => void) | null } | null;
}) {
  const styles = useStyles();
  const colors = useColors();
  const { pills, agent, moved, changedHere, publishWaits, publishFailed } = notes;
  if (
    pills.length === 0 &&
    !agent &&
    !publicLink &&
    !moved &&
    !changedHere &&
    !publishWaits &&
    !publishFailed
  )
    return null;
  return (
    // However large the text: the page and its bar stay in reach below.
    <ScrollView style={styles.scroll} contentContainerStyle={styles.notes}>
      {(pills.length > 0 || agent || publishWaits || publicLink) && (
        <Box style={styles.pills} testID="page-pills">
          {pills.map((pill) => {
            if (pill.kind === 'not-published') {
              return (
                <Pressable
                  key={pill.kind}
                  testID="page-pill-not-published"
                  accessibilityRole="button"
                  accessibilityLabel={pill.label}
                  accessibilityHint={pill.hint}
                  onPress={() => Alert.alert(pill.label, pill.hint)}
                  style={styles.pill}
                >
                  <Text style={styles.pillLabel}>{pill.label}</Text>
                </Pressable>
              );
            }
            const view: View = pill.kind;
            return (
              <Pressable
                key={pill.kind}
                testID={`page-pill-${view}`}
                accessibilityRole="button"
                accessibilityLabel={pill.label}
                accessibilityState={{ selected: pill.current }}
                disabled={pill.current}
                onPress={() => onSwitch(view)}
                style={({ pressed }) => [
                  styles.pill,
                  pill.current ? styles.current : styles.other,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.pillLabel, pill.current && styles.currentLabel]}>
                  {pill.label}
                </Text>
              </Pressable>
            );
          })}
          {publishWaits && (
            <Box style={[styles.pill, styles.waits]} testID="page-publish-waits">
              <Text style={[styles.pillLabel, styles.shrink]}>{publishWaits}</Text>
              {onCancelPublish && (
                <Pressable
                  testID="page-publish-cancel"
                  accessibilityRole="button"
                  onPress={onCancelPublish}
                  hitSlop={8}
                >
                  <Text style={[styles.pillLabel, styles.link]}>{cancel}</Text>
                </Pressable>
              )}
            </Box>
          )}
          {/* Everyone who sees the page; only those who can publish it get the link. */}
          {publicLink && (
            <Pressable
              testID="page-public-link"
              accessibilityRole="button"
              accessibilityLabel={publicLink.onOpen ? publicLink.open : publicLink.label}
              accessibilityHint={publicLink.onOpen ? undefined : publicLink.hint}
              onPress={publicLink.onOpen ?? (() => Alert.alert(publicLink.label, publicLink.hint))}
              style={({ pressed }) => [styles.pill, styles.withIcon, pressed && styles.pressed]}
            >
              <Ionicons name="globe-outline" size={14} color={colors.muted} />
              <Text style={styles.pillLabel}>
                {publicLink.onOpen ? publicLink.open : publicLink.label}
              </Text>
            </Pressable>
          )}
          {agent && (
            <Box style={styles.pill} testID="page-agent-edit" accessible>
              <Text style={styles.pillLabel}>
                <Text accessibilityElementsHidden importantForAccessibility="no">
                  🤖{' '}
                </Text>
                {agent.text} · {when(agent.at)}
              </Text>
            </Box>
          )}
        </Box>
      )}
      {moved && (
        <Text testID="page-moved" style={styles.note} accessibilityRole="text">
          {moved}
        </Text>
      )}
      {publishFailed && (
        <Box style={styles.failed} testID="page-publish-failed">
          <Text style={styles.problem} accessibilityRole="alert">
            {publishFailed}
          </Text>
          {onDiscardFailed && (
            <Pressable
              testID="page-publish-discard"
              accessibilityRole="button"
              onPress={onDiscardFailed}
              hitSlop={8}
            >
              <Text style={[styles.pillLabel, styles.link]}>{discard}</Text>
            </Pressable>
          )}
        </Box>
      )}
      {changedHere && (
        <Text testID="page-changed-here" style={styles.note}>
          {changedHere}
        </Text>
      )}
    </ScrollView>
  );
}

const useStyles = themed((colors) => ({
  scroll: { flexGrow: 0, maxHeight: '40%' },
  notes: { paddingHorizontal: space.medium, paddingTop: space.small, gap: space.small },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  pill: {
    minHeight: 32,
    justifyContent: 'center',
    borderRadius: 16,
    paddingHorizontal: 12,
    backgroundColor: colors.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  current: { backgroundColor: colors.foreground, borderColor: colors.foreground },
  other: { backgroundColor: colors.card },
  pressed: { opacity: 0.7 },
  withIcon: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  pillLabel: { fontSize: 14, color: colors.muted },
  currentLabel: { color: colors.background, fontWeight: '600' },
  note: { fontSize: 14, color: colors.muted },
  waits: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    flexShrink: 1,
    alignItems: 'center',
    gap: space.small,
  },
  shrink: { flexShrink: 1 },
  link: { color: colors.primary, textDecorationLine: 'underline' },
  failed: { gap: 4 },
  problem: { fontSize: 14, color: colors.problem },
}));
