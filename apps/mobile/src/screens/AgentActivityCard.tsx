// A space's latest agent edit (#1266), at the foot of its tree, as the
// web's `AgentActivityCard` is pinned under the sidebar: which agent, on
// which page, and whether only the draft changed. Only editors are told,
// so readers never see it. The server alone says an agent wrote it, so
// only an agent on this person's own record is named, by their own name
// for it; any other is "an agent", with whom it is for.
import { Ionicons } from '@expo/vector-icons';
import { Pressable, Text, View } from 'react-native';
import { ago } from '../agents';
import { shown, type Tree } from '../pages';
import { space, themed, useColors } from '../theme';
import { filled } from '../words';
import type { PagesTools } from './PagesTab';
import { dayOf } from './settings-parts';

type Activity = NonNullable<Tree['agentActivity']>;

/** "Name (for you)", or "an agent (for Fern)", as the web's `AgentName` says a told edit. */
export function toldAgent(tools: PagesTools, activity: Activity): string {
  const w = tools.words.agents;
  const { ctx, library } = tools;
  const { shared, private: own } = ctx.contacts.book.payloads;
  const mine = library.agentLabelName(activity.agentId, shared.agents);
  if (mine !== null) return `${shown(mine)} ${w.nameForYou}`;
  const pin =
    activity.personId === null
      ? null
      : shared.contacts.find((contact) => contact.identity.id === activity.personId);
  const label = pin ? library.comments.naming.pinLabel(pin, own.labels)?.name : null;
  const forWhom = label
    ? filled(w.nameForPerson, { person: shown(label) })
    : activity.personName !== null
      ? filled(w.nameForPerson, {
          person: filled(w.nameQuoted, { name: shown(activity.personName) }),
        })
      : w.nameForSomeone;
  return `${w.nameAnAgent} ${forWhom}`;
}

export function AgentActivityCard({
  tools,
  tree,
  onOpen,
}: {
  tools: PagesTools;
  tree: Tree | undefined;
  onOpen: (page: {
    pageId: Tree['pages'][number]['id'];
    title: string;
    draftOnly: boolean;
  }) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const activity = tree?.agentActivity;
  if (!tree || !activity) return null;
  const w = tools.words.agents;
  const page = tree.pages.find((each) => each.id === activity.pageId);
  const title = page?.title?.trim() ? shown(page.title) : tools.words.pages.untitled;
  const who = toldAgent(tools, activity);
  const edited = filled(w.activityEdited, {
    title,
    when: ago(w, activity.at, new Date(), dayOf),
  });
  const version = activity.draftOnly ? w.activityDraftOnly : w.activityPublished;
  return (
    <Pressable
      testID="agent-activity"
      accessibilityRole="button"
      accessibilityLabel={`${w.activityTitle}: ${who}, ${edited}, ${version}`}
      onPress={() => onOpen({ pageId: activity.pageId, title, draftOnly: activity.draftOnly })}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      <Ionicons name="hardware-chip-outline" size={18} color={colors.primary} />
      <View style={styles.text}>
        <Text style={styles.title}>{w.activityTitle}</Text>
        <Text style={styles.who} numberOfLines={1}>
          {who}
        </Text>
        <Text style={styles.line} numberOfLines={2}>
          {edited}
        </Text>
        <Text style={styles.small}>{version}</Text>
      </View>
    </Pressable>
  );
}

const useStyles = themed((colors) => ({
  card: {
    flexDirection: 'row',
    gap: space.small,
    padding: space.medium,
    marginTop: space.medium,
    borderRadius: 12,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
  pressed: { opacity: 0.7 },
  text: { flex: 1, gap: 2 },
  title: { fontSize: 12, fontWeight: '700', color: colors.muted },
  who: { fontSize: 15, fontWeight: '700', color: colors.foreground },
  line: { fontSize: 15, color: colors.foreground },
  small: { fontSize: 12, color: colors.muted },
}));
