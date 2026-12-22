// The You tab as a stack (#1267): its settings on the first screen, and the
// screens it opens, such as Administration's, the plugins' (#1271) and
// the agents' (#1266), pushed over them, as the web's Settings and admin
// pages are pages of their own.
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
import { AiSettingsSection } from './AiSettings';
import type { OneAtATime } from '../account-security';
import type { SecurityTools } from './SignInSettings';
import { PagesToolsContext, type PagesTools } from './PagesTab';
import {
  AboutPluginScreen,
  CatalogScreen,
  InstalledScreen,
  PluginPaneScreen,
  ServerScreen,
} from './PluginScreens';
import { WorkshopBuilders, WorkshopChatScreen } from './WorkshopChatScreen';
import { WorkshopReviewScreen, WorkshopShareScreen } from './WorkshopPeople';
import { WorkshopDraftScreen, WorkshopScreen } from './WorkshopScreens';
import { stackTitle } from './stack-header';
import { underTabBar } from './tab-bar';
import { aboveTabBar } from './tab-screen';

export type YouParams = {
  Home: undefined;
  /** Administration's screens (#1267), for an administrator. */
  AdminAccounts: undefined;
  AdminInvitations: undefined;
  AdminSettings: undefined;
  /** The plugins the person installed (#1271), as Settings → Installed. */
  PluginsInstalled: undefined;
  /** One installed plugin's screen, as the web's plugin pane. */
  PluginPane: { pluginId: string };
  /** The public plugin catalog's plugins on this server. */
  PluginsCatalog: undefined;
  /** The plugins people on this server uploaded. */
  PluginsServer: undefined;
  /** One plugin of the server's library, as the web's plugin dialog. */
  AboutPlugin: { pluginId: string };
  /** The plugin workshop (#1272): the person's drafts. */
  Workshop: undefined;
  /** A draft open in the workshop; `sharedBy` names whoever shared one not the person's own. */
  WorkshopDraft: { draftId: string; name: string; sharedBy?: string | null };
  /** Share… for one of the person's own drafts (#315). */
  WorkshopShare: { draftId: string; name: string };
  /** The conversation of the workshop open on the screen below (#1272). */
  WorkshopChat: { workshopId: string };
  /** A proposal for one of the person's plugins (#315), to review. */
  WorkshopReview: { proposalId: string; name: string; from: string; pluginId: string };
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

/** The tab's own list runs under the tab bar (#1518). */
const layout = aboveTabBar('Home');

/**
 * The You tab: `home` is its settings; the rest are pushed over them. The
 * plugins' screens load as the Pages tab's lists do, with its tools (`pages`).
 */
export function YouTab({
  tools,
  pages,
  home,
}: {
  tools: YouTools;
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
        <YouStack tools={tools} pages={pages} home={home} />
      </RotatedProvider>
    </AgentToolsProvider>
  );
}

function YouStack({ tools, pages, home }: { tools: YouTools; pages: PagesTools; home: ReactNode }) {
  const colors = useColors();
  const { words } = tools;
  const w = words.plugins;
  return (
    <PagesToolsContext value={pages}>
      <Stack.Navigator
        screenLayout={layout}
        screenOptions={{
          ...stackTitle,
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
              <AiSettingsSection tools={pages} you={tools} />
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
        <Stack.Screen name="PluginsInstalled" options={{ title: w.installed }}>
          {(props) => <InstalledScreen {...props} tools={pages} />}
        </Stack.Screen>
        <Stack.Screen name="PluginPane" options={{ title: w.installed }}>
          {(props) => <PluginPaneScreen {...props} tools={pages} />}
        </Stack.Screen>
        <Stack.Screen name="PluginsCatalog" options={{ title: w.catalog }}>
          {(props) => <CatalogScreen {...props} tools={pages} />}
        </Stack.Screen>
        <Stack.Screen name="PluginsServer" options={{ title: w.thisServer }}>
          {(props) => <ServerScreen {...props} tools={pages} />}
        </Stack.Screen>
        <Stack.Screen name="AboutPlugin" options={{ title: w.plugin }}>
          {(props) => <AboutPluginScreen {...props} tools={pages} />}
        </Stack.Screen>
        <Stack.Screen name="Workshop" options={{ title: words.workshop.title }}>
          {(props) => <WorkshopScreen {...props} tools={pages} />}
        </Stack.Screen>
        <Stack.Screen name="WorkshopDraft" options={{ title: words.workshop.title }}>
          {(props) => <WorkshopDraftScreen {...props} tools={pages} />}
        </Stack.Screen>
        <Stack.Screen name="WorkshopChat" options={{ title: words.workshop.title }}>
          {(props) => <WorkshopChatScreen {...props} tools={pages} />}
        </Stack.Screen>
        <Stack.Screen name="WorkshopShare" options={{ title: words.workshop.share }}>
          {(props) => <WorkshopShareScreen {...props} tools={pages} />}
        </Stack.Screen>
        <Stack.Screen name="WorkshopReview" options={{ title: words.workshop.proposalsReview }}>
          {(props) => <WorkshopReviewScreen {...props} tools={pages} />}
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
      {/* Outside the screens, which pause a WebView they cover (#1272). */}
      <WorkshopBuilders />
    </PagesToolsContext>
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
        {...underTabBar}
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

/**
 * Plugins, as the web's Settings group of that name: Installed, Catalog and
 * This server, and the plugin workshop, which Build and test opens there.
 */
export function PluginRows({ words }: { words: Words }) {
  const styles = useStyles();
  const navigation = useNavigation<NativeStackNavigationProp<YouParams>>();
  const w = words.plugins;
  return (
    <View style={styles.section} testID="plugins">
      <Text style={styles.sectionTitle} accessibilityRole="header">
        {w.title}
      </Text>
      <View style={styles.rows}>
        <ScreenRow
          testID="plugins-installed-row"
          label={w.installed}
          detail={w.installedRow}
          onPress={() => navigation.navigate('PluginsInstalled')}
        />
        <ScreenRow
          testID="plugins-catalog-row"
          label={w.catalog}
          detail={w.catalogRow}
          onPress={() => navigation.navigate('PluginsCatalog')}
        />
        <ScreenRow
          testID="plugins-server-row"
          label={w.thisServer}
          detail={w.thisServerRow}
          onPress={() => navigation.navigate('PluginsServer')}
        />
        <ScreenRow
          testID="plugins-workshop-row"
          label={words.workshop.title}
          detail={words.workshop.row}
          onPress={() => navigation.navigate('Workshop')}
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
