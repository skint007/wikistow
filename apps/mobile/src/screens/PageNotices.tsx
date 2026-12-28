import { Ionicons } from '@expo/vector-icons';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View as Box } from 'react-native';
import type { PageNotes } from '../page-notes';
import { space, themed, useColors } from '../theme';

/**
 * What the page says above its body (`pageNotes`), as the web's pills and
 * notes: who edited the draft, when an agent did; its public link; that the
 * page moved; that a change, or a Publish, waits on this phone, or stopped. The
 * version's own pill is under its title, and the Published / Draft switch
 * in its "…" menu (#1502).
 */
export function PageNotices({
  notes,
  when,
  onCancelPublish,
  cancel,
  onDiscardFailed = null,
  discard = '',
  publicLink = null,
  choose = null,
}: {
  notes: PageNotes;
  /** When something was, as the phone writes a day and time. */
  when: (iso: string) => string;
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
  /** The way to the choice a stopped change waits for (#1728), and its words. */
  choose?: { label: string; onPress: () => void } | null;
  /**
   * The page has a public link (#1356), as the web's page says to everyone
   * who sees it: its words and hint, and for someone who can publish the
   * page, opening Share public link….
   */
  publicLink?: { label: string; open: string; hint: string; onOpen: (() => void) | null } | null;
}) {
  const styles = useStyles();
  const colors = useColors();
  const { agent, moved, changedHere, publishWaits, publishFailed, needsChoice } = notes;
  if (
    !agent &&
    !publicLink &&
    !moved &&
    !changedHere &&
    !publishWaits &&
    !publishFailed &&
    !needsChoice
  )
    return null;
  return (
    // However large the text: the page and its bar stay in reach below.
    <ScrollView style={styles.scroll} contentContainerStyle={styles.notes}>
      {(agent || publishWaits || publicLink) && (
        <Box style={styles.pills} testID="page-pills">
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
      {needsChoice && (
        <Box style={styles.failed} testID="page-needs-choice">
          <Text style={[styles.problem, styles.strong]} accessibilityRole="alert">
            {needsChoice.said}
          </Text>
          <Text style={styles.why}>{needsChoice.why}</Text>
          {choose && (
            <Pressable
              testID="page-choose"
              accessibilityRole="button"
              onPress={choose.onPress}
              hitSlop={8}
            >
              <Text style={[styles.pillLabel, styles.link]}>{choose.label}</Text>
            </Pressable>
          )}
        </Box>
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
  pressed: { opacity: 0.7 },
  withIcon: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  pillLabel: { fontSize: 14, color: colors.muted },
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
  strong: { fontWeight: '600' },
  why: { fontSize: 14, color: colors.foreground },
}));
