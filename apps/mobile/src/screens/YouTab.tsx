// The You tab as a stack (#1267): its settings on the first screen, and the
// screens it opens, such as Administration's, pushed over them, as the
// web's Settings and admin pages are pages of their own.
import { Ionicons } from '@expo/vector-icons';
import { useHeaderHeight } from '@react-navigation/elements';
import { useNavigation } from '@react-navigation/native';
import {
  createNativeStackNavigator,
  type NativeStackNavigationProp,
} from '@react-navigation/native-stack';
import type { ShareId, SpaceId } from '@wikistow/contracts';
import { useMemo, useState, type ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { space, themed, useColors } from '../theme';
import type { Words } from '../words';
import { AdminAccountsScreen } from './AdminAccounts';
import { AdminInvitationsScreen } from './AdminInvitations';
import { AdminSettingsScreen } from './AdminSettings';
import { AddAgentScreen } from './AddAgentScreen';
import { AgentToolsProvider, RotatedProvider, type Rotated } from './agent-parts';
import { AgentGuideScreen } from './AgentGuideScreen';
import { AgentKeysScreen, AgentRevokeScreen } from './AgentRevokeScreen';
import { AgentsScreen } from './AgentsScreen';
import type { PagesTools } from './PagesTab';
import type { OneAtATime } from '../account-security';
import type { SecurityTools } from './SignInSettings';

export type YouParams = {
  Home: undefined;
  /** Administration's screens (#1267), for an administrator. */
  AdminAccounts: undefined;
  AdminInvitations: undefined;
  AdminSettings: undefined;
  /** Agents (#1266), and the screens they open. */
  Agents: undefined;
  AgentAdd: undefined;
  AgentGuide: undefined;
  AgentRevoke: { agentId: string; name: string };
  /** New keys for a share an agent could read; `revocation` names the revoking that offered them, if one did. */
  AgentKeys: { spaceId: SpaceId; shareId: ShareId; revocation?: string };
};

/** What the You tab's own screens need of the account screen. */
export type YouTools = {
  words: Words;
  /** The session, and how its changes ask for a recent sign-in (`useReauth`). */
  security: SecurityTools;
  /** The signed-in account's ID, whose own row has no actions. */
  accountId: string;
  /** Whether the account is an administrator, as the server last said: Administration shows only then. */
  admin: boolean;
  /**
   * Administration's requests, one at a time, for as long as the account
   * screen is: a screen drawn again after another tab joins the one under
   * way rather than starting another.
   */
  adminTurns: OneAtATime;
};

const Stack = createNativeStackNavigator<YouParams>();

/** The You tab: `home` is its settings; the rest are pushed over them. */
export function YouTab({
  tools,
  pages,
  home,
}: {
  tools: YouTools;
  /** The open session's tools, which the Agents screens read with. */
  pages: PagesTools;
  home: ReactNode;
}) {
  const agentTools = useMemo(() => ({ pages, you: tools }), [pages, tools]);
  // The shares given new keys from each revocation's screens, for as long as the tab is.
  const [rotatedIds, setRotatedIds] = useState<ReadonlySet<string>>(new Set());
  const rotated = useMemo<Rotated>(
    () => ({
      has: (revocation, shareId) => rotatedIds.has(`${revocation} ${shareId}`),
      add: (revocation, shareId) =>
        setRotatedIds((now) => new Set([...now, `${revocation} ${shareId}`])),
    }),
    [rotatedIds],
  );
  return (
    <AgentToolsProvider value={agentTools}>
      <RotatedProvider value={rotated}>
        <YouStack tools={tools} home={home} />
      </RotatedProvider>
    </AgentToolsProvider>
  );
}

function YouStack({ tools, home }: { tools: YouTools; home: ReactNode }) {
  const colors = useColors();
  const { words } = tools;
  return (
    <Stack.Navigator
      screenOptions={{
        headerTintColor: colors.primary,
        headerTitleStyle: { color: colors.foreground },
        headerStyle: { backgroundColor: colors.background },
        contentStyle: { backgroundColor: colors.background },
        headerShadowVisible: false,
      }}
    >
      <Stack.Screen name="Home" options={{ title: words.pages.you }}>
        {() => (
          <YouScreen>
            <AgentsRow words={words} />
            {tools.admin && <AdminRows words={words} />}
            {home}
          </YouScreen>
        )}
      </Stack.Screen>
      <Stack.Screen name="AdminAccounts" options={{ title: words.admin.accounts }}>
        {() => <AdminAccountsScreen tools={tools} />}
      </Stack.Screen>
      <Stack.Screen name="AdminInvitations" options={{ title: words.admin.invitations }}>
        {() => <AdminInvitationsScreen tools={tools} />}
      </Stack.Screen>
      <Stack.Screen name="AdminSettings" options={{ title: words.admin.settings }}>
        {() => <AdminSettingsScreen tools={tools} />}
      </Stack.Screen>
      <Stack.Screen
        name="Agents"
        component={AgentsScreen}
        options={{ title: words.agents.screenTitle }}
      />
      <Stack.Screen
        name="AgentAdd"
        component={AddAgentScreen}
        options={{ title: words.agents.addTitle }}
      />
      <Stack.Screen
        name="AgentGuide"
        component={AgentGuideScreen}
        options={{ title: words.agents.guideHere }}
      />
      <Stack.Screen
        name="AgentRevoke"
        component={AgentRevokeScreen}
        options={{ title: words.agents.cardRevoke }}
      />
      <Stack.Screen
        name="AgentKeys"
        component={AgentKeysScreen}
        options={{ title: words.agents.cardRotate }}
      />
    </Stack.Navigator>
  );
}

/**
 * The You tab's settings: their fields are typed in, so the keyboard takes
 * its room from the tab, below the header, which the window doesn't give on
 * its own on Android's edge-to-edge screens; the field typed in stays in view.
 */
function YouScreen({ children }: { children: ReactNode }) {
  const styles = useStyles();
  const headerHeight = useHeaderHeight();
  return (
    <KeyboardAvoidingView
      style={styles.fill}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={headerHeight}
    >
      <ScrollView
        testID="you"
        contentContainerStyle={styles.you}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** Agents (#1266), as the web's rail has them, for everyone. */
function AgentsRow({ words }: { words: Words }) {
  const styles = useStyles();
  const navigation = useNavigation<NativeStackNavigationProp<YouParams>>();
  return (
    <View style={styles.rows}>
      <ScreenRow
        testID="you-agents"
        label={words.agents.screenTitle}
        onPress={() => navigation.navigate('Agents')}
        last
      />
    </View>
  );
}

/** Administration, as the web's admin pages' tabs: accounts, invitations and the server's settings. */
function AdminRows({ words }: { words: Words }) {
  const styles = useStyles();
  const navigation = useNavigation<NativeStackNavigationProp<YouParams>>();
  const w = words.admin;
  return (
    <View style={styles.section} testID="admin">
      <Text style={styles.sectionTitle} accessibilityRole="header">
        {w.title}
      </Text>
      <View style={styles.rows}>
        <ScreenRow
          testID="admin-accounts"
          label={w.accounts}
          onPress={() => navigation.navigate('AdminAccounts')}
        />
        <ScreenRow
          testID="admin-invitations"
          label={w.invitations}
          onPress={() => navigation.navigate('AdminInvitations')}
        />
        <ScreenRow
          testID="admin-settings"
          label={w.settings}
          onPress={() => navigation.navigate('AdminSettings')}
          last
        />
      </View>
    </View>
  );
}

/** A row that opens a screen of its own. */
export function ScreenRow({
  label,
  detail,
  onPress,
  testID,
  last = false,
}: {
  label: string;
  detail?: string;
  onPress: () => void;
  testID: string;
  last?: boolean;
}) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={detail ? `${label}, ${detail}` : label}
      onPress={onPress}
      style={({ pressed }) => [styles.row, !last && styles.divided, pressed && styles.pressed]}
    >
      <View style={styles.rowText}>
        <Text style={styles.rowName}>{label}</Text>
        {detail ? <Text style={styles.detail}>{detail}</Text> : null}
      </View>
      <Ionicons name="chevron-forward" size={18} color={colors.muted} />
    </Pressable>
  );
}

const useStyles = themed((colors) => ({
  fill: { flex: 1 },
  you: { padding: space.edge, gap: space.medium },
  section: { gap: space.small },
  sectionTitle: { fontSize: 20, fontWeight: '800', color: colors.foreground },
  rows: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.small,
    padding: space.medium,
    minHeight: 56,
  },
  divided: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  pressed: { opacity: 0.7 },
  rowText: { flex: 1, gap: 2 },
  rowName: { fontSize: 16, fontWeight: '700', color: colors.foreground },
  detail: { fontSize: 14, color: colors.muted },
}));
