// The You tab as a stack (#1267), laid out as Apple's Settings is (#1526):
// its first screen is a short list, the account on top, and every row opens
// a screen of its own: a group of settings, whose rows open theirs, or a
// screen such as the agents' (#1266).
import { useHeaderHeight } from '@react-navigation/elements';
import { useIsFocused, useNavigation } from '@react-navigation/native';
import {
  createNativeStackNavigator,
  type NativeStackNavigationProp,
} from '@react-navigation/native-stack';
import Bot from 'lucide-react-native/icons/bot';
import CloudDownload from 'lucide-react-native/icons/cloud-download';
import KeyRound from 'lucide-react-native/icons/key-round';
import Lock from 'lucide-react-native/icons/lock';
import Megaphone from 'lucide-react-native/icons/megaphone';
import Palette from 'lucide-react-native/icons/palette';
import Puzzle from 'lucide-react-native/icons/puzzle';
import Server from 'lucide-react-native/icons/server';
import ShieldUser from 'lucide-react-native/icons/shield-user';
import Sparkles from 'lucide-react-native/icons/sparkles';
import UserPlus from 'lucide-react-native/icons/user-plus';
import UserRound from 'lucide-react-native/icons/user-round';
import type { ShareId, SpaceId } from '@wikistow/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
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
import { Avatar } from './AccountSettings';
import { AccountRows, hostOf, useAccountsHere } from './accounts-here';
import { reloadApps, type SecurityTools } from './SignInSettings';
import { PagesToolsContext, type PagesTools } from './PagesTab';
import {
  AboutPluginScreen,
  CatalogScreen,
  InstalledScreen,
  PluginPaneScreen,
  ServerScreen,
} from './PluginScreens';
import {
  LinkRow,
  Listed,
  SettingsPlaceProvider,
  SettingsSection,
  type RowIcon,
  type SettingsPlace,
  useLeave,
} from './settings-parts';
import { HeldByTab } from './tab-held';
import { ShowPropertiesCard } from './ShowPropertiesCard';
import { DailyNotesCard } from './TodaysNote';
import type { VaultParts } from './VaultPanel';
import { WaitingChanges } from './WaitingChanges';
import { WhatsNewRow } from './WhatsNew';
import { WorkshopBuilders, WorkshopChatScreen } from './WorkshopChatScreen';
import { WorkshopReviewScreen, WorkshopShareScreen } from './WorkshopPeople';
import { WorkshopDraftScreen, WorkshopScreen } from './WorkshopScreens';
import { stackTitle } from './stack-header';
import { underTabBar } from './tab-bar';
import { aboveTabBar } from './tab-screen';

/** The groups of settings on the tab's first screen, each a screen of rows. */
export type SettingsGroup =
  | 'account'
  | 'signIn'
  | 'vault'
  | 'appearance'
  | 'offline'
  | 'ai'
  | 'plugins'
  | 'admin';

/** What the tab's first screen shows, and the groups' settings, from the account screen. */
export type YouHome = Pick<VaultParts, 'notices' | 'prompt' | 'lock'> & {
  account: { name: string; email: string; avatar: string | null };
  server: string;
  /** How many key changes landed on the open vault (`VaultKeysTools`). */
  landed: number;
  signOut: { label: string; busy: boolean; run: () => void };
  sections: Record<'account' | 'signIn' | 'vault' | 'appearance', ReactNode>;
};

export type YouParams = {
  /** `asked` is new each time a page sends the person to the changes at its top (#1728). */
  Home: { asked: number } | undefined;
  /** A group of settings (#1526): its rows, listed. */
  Settings: { group: SettingsGroup };
  /** One of a group's rows, open: what changes that setting, alone. */
  Setting: { group: SettingsGroup; row: string; name: string };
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

/** The tab's own lists run under the tab bar (#1518). */
const layout = aboveTabBar('Home', 'Settings');

type YouProps = {
  tools: YouTools;
  pages: PagesTools;
  you: YouHome;
  /** The Offline and search group, and which pages it keeps, as its row says. */
  offline: ReactNode;
  keep: string;
};

/**
 * The You tab. The plugins' screens load as the Pages tab's lists do, with
 * its tools (`pages`).
 */
export function YouTab(props: YouProps) {
  const { tools, pages } = props;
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
        {/* The tab's own focus: whichever of its screens shows. */}
        <HeldByTab shown={useIsFocused()}>
          <YouStack {...props} />
        </HeldByTab>
      </RotatedProvider>
    </AgentToolsProvider>
  );
}

function YouStack({ tools, pages, you, offline, keep }: YouProps) {
  const colors = useColors();
  const { words } = tools;
  const w = words.plugins;
  // A key change signs the other devices out: the list of them is loaded
  // again, whichever screen the person went to meanwhile.
  const queries = useQueryClient();
  const { landed } = you;
  useEffect(() => {
    if (landed > 0) void reloadApps(queries);
  }, [landed, queries]);
  const titles: Record<SettingsGroup, string> = groupTitles(words);
  const groups: Record<SettingsGroup, ReactNode> = {
    ...you.sections,
    appearance: <AppearanceGroup tools={pages}>{you.sections.appearance}</AppearanceGroup>,
    offline,
    ai: <AiSettingsSection tools={pages} you={tools} />,
    plugins: <PluginRows words={words} />,
    admin: <AdminRows words={words} admin={tools.admin} />,
  };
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
          {({ route }) => (
            <YouScreen testID="you" toTop={route.params?.asked}>
              <YouList tools={tools} pages={pages} you={you} keep={keep} />
            </YouScreen>
          )}
        </Stack.Screen>
        <Stack.Screen
          name="Settings"
          options={({ route }) => ({ title: titles[route.params.group] })}
        >
          {({ route, navigation }) => {
            const { group } = route.params;
            return (
              <SettingsList
                open={(row, name) => navigation.navigate('Setting', { group, row, name })}
              >
                <YouScreen testID={`you-${group}-screen`}>{groups[group]}</YouScreen>
              </SettingsList>
            );
          }}
        </Stack.Screen>
        {/* The row names the screen itself, once it is drawn (`SettingRow`). */}
        <Stack.Screen
          name="Setting"
          options={({ route }) => ({
            title: route.params.name,
            // Only the arrow: a group's name beside it pushed the row's off centre.
            headerBackButtonDisplayMode: 'minimal',
          })}
        >
          {({ route }) => (
            <OpenSetting row={route.params.row}>
              <YouScreen testID="you-setting" underBar={false}>
                {groups[route.params.group]}
              </YouScreen>
            </OpenSetting>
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
      {you.prompt}
      {/* Outside the screens, which pause a WebView they cover (#1272). */}
      <WorkshopBuilders />
    </PagesToolsContext>
  );
}

/** A group's rows, each opening its own screen. */
function SettingsList({ open, children }: { open: SettingsPlace['open']; children: ReactNode }) {
  return <SettingsPlaceProvider value={{ row: null, open }}>{children}</SettingsPlaceProvider>;
}

/** One of a group's rows, open. */
function OpenSetting({ row, children }: { row: string; children: ReactNode }) {
  const place = useMemo<SettingsPlace>(() => ({ row, open: () => {} }), [row]);
  return <SettingsPlaceProvider value={place}>{children}</SettingsPlaceProvider>;
}

/**
 * A screen of settings: fields are typed in, so the keyboard takes its room
 * from it, below the header, which the window doesn't give on its own on
 * Android's edge-to-edge screens; the field typed in stays in view.
 */
function YouScreen({
  children,
  testID,
  underBar = true,
  toTop,
}: {
  children: ReactNode;
  testID: string;
  /** Whether it runs under iOS's tab bar, as the lists do (`layout`). */
  underBar?: boolean;
  /** Goes to its top each time this changes: what the person was sent to is there. */
  toTop?: number | undefined;
}) {
  const styles = useStyles();
  const headerHeight = useHeaderHeight();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  useEffect(() => {
    if (toTop !== undefined) scroll.current?.scrollTo({ y: 0, animated: false });
  }, [toTop]);
  return (
    <KeyboardAvoidingView
      style={styles.fill}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={headerHeight}
    >
      <ScrollView
        ref={scroll}
        {...(underBar && underTabBar)}
        testID={testID}
        contentContainerStyle={styles.you}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** Each group's name: its screen's title and its row's. */
const groupTitles = (words: Words): Record<SettingsGroup, string> => ({
  account: words.you.title,
  signIn: words.security.title,
  vault: words.vaultKeys.title,
  appearance: words.look.title,
  offline: words.keep.title,
  ai: words.assistant.settingsTitle,
  plugins: words.plugins.title,
  admin: words.admin.title,
});

// Each tile dark enough for the white icon on it, in every palette.
const ICONS = {
  add: { glyph: UserPlus, tile: '#2f6fde' },
  signIn: { glyph: UserRound, tile: '#2f6fde' },
  vault: { glyph: KeyRound, tile: '#2c7d3f' },
  lock: { glyph: Lock, tile: '#5f6368' },
  appearance: { glyph: Palette, tile: '#c2417c' },
  offline: { glyph: CloudDownload, tile: '#1f7a8c' },
  agents: { glyph: Bot, tile: '#7a4fd0' },
  ai: { glyph: Sparkles, tile: '#b4540a' },
  plugins: { glyph: Puzzle, tile: '#4b57c9' },
  admin: { glyph: ShieldUser, tile: '#b3362b' },
  whatsNew: { glyph: Megaphone, tile: '#8a6400' },
  server: { glyph: Server, tile: '#5f6368' },
} satisfies Record<string, RowIcon>;

/**
 * The tab's first screen: what waits for the person, the account, then a
 * row for each group, and Sign out at the end.
 */
function YouList({ tools, pages, you, keep }: Omit<YouProps, 'offline'>) {
  const colors = useColors();
  const styles = useStyles();
  const navigation = useNavigation<NativeStackNavigationProp<YouParams>>();
  const { words } = tools;
  const titles = groupTitles(words);
  const { account } = you;
  // The other accounts, read again each time the list shows: what waits in them may have changed.
  const { others, switching, add, refresh } = useAccountsHere();
  const focused = useIsFocused();
  useEffect(() => {
    if (focused) refresh();
  }, [focused, refresh]);
  const row = (group: Exclude<SettingsGroup, 'account'>, value?: string) => (
    <LinkRow
      testID={`you-${group}`}
      label={titles[group]}
      icon={ICONS[group]}
      {...(value && { value })}
      onPress={() => navigation.navigate('Settings', { group })}
    />
  );
  return (
    <>
      <WaitingChanges tools={pages} />
      {you.notices}
      <SettingsSection>
        <Pressable
          testID="you-account"
          accessibilityRole="button"
          accessibilityLabel={`${titles.account}, ${account.name}, ${account.email}`}
          onPress={() => navigation.navigate('Settings', { group: 'account' })}
          style={({ pressed }) => [styles.account, pressed && styles.pressed]}
        >
          <Avatar name={account.name} source={account.avatar} size={56} />
          <View style={styles.accountText}>
            <Text testID="account-name" style={styles.name}>
              {account.name}
            </Text>
            <Text testID="account-email" style={styles.email}>
              {account.email}
            </Text>
            {/* With more than one, which server this one is on; else the last row says it. */}
            {others.length > 0 && <Text style={styles.email}>{hostOf(you.server)}</Text>}
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.muted} />
        </Pressable>
        <AccountRows words={words} />
        <LinkRow
          testID="add-account"
          label={words.accounts.add}
          icon={ICONS.add}
          action
          // Not while switching, whose own row says so.
          {...(switching === null && { onPress: add })}
        />
      </SettingsSection>
      <SettingsSection>
        {row('signIn')}
        {row('vault')}
        <LinkRow
          testID="lock"
          label={words.unlock.lock}
          icon={ICONS.lock}
          action
          busy={you.lock.busy}
          onPress={you.lock.run}
        />
      </SettingsSection>
      <SettingsSection>
        {row('appearance')}
        {row('offline', keep)}
      </SettingsSection>
      <SettingsSection>
        <LinkRow
          testID="you-agents"
          label={words.agents.screenTitle}
          icon={ICONS.agents}
          onPress={() => navigation.navigate('Agents')}
        />
        {row('ai')}
        {row('plugins')}
      </SettingsSection>
      {tools.admin && <SettingsSection>{row('admin')}</SettingsSection>}
      <SettingsSection>
        <WhatsNewRow words={words} openInBrowser={pages.openInBrowser} icon={ICONS.whatsNew} />
        <LinkRow
          testID="account-server"
          label={words.account.server}
          // Whole, however long: nothing else says it here.
          detail={you.server}
          icon={ICONS.server}
        />
      </SettingsSection>
      <SettingsSection>
        <LinkRow
          testID="sign-out"
          label={you.signOut.label}
          action
          busy={you.signOut.busy}
          onPress={you.signOut.run}
        />
      </SettingsSection>
    </>
  );
}

/** Appearance, with **Daily notes** and **Show properties**, how pages look too, under its rows. */
function AppearanceGroup({ tools, children }: { tools: PagesTools; children: ReactNode }) {
  return (
    <>
      {children}
      <DailyNotesCard tools={tools} />
      <Listed>
        <ShowPropertiesCard words={tools.words} />
      </Listed>
    </>
  );
}

/** Administration, as the web's admin pages' tabs: accounts, invitations and the server's settings. */
function AdminRows({ words, admin }: { words: Words; admin: boolean }) {
  const navigation = useNavigation<NativeStackNavigationProp<YouParams>>();
  const w = words.admin;
  // Once the server says the account administers it no more, there is nothing here.
  useLeave(!admin);
  if (!admin) return null;
  return (
    <SettingsSection testID="admin">
      <LinkRow
        testID="admin-accounts"
        label={w.accounts}
        onPress={() => navigation.navigate('AdminAccounts')}
      />
      <LinkRow
        testID="admin-invitations"
        label={w.invitations}
        onPress={() => navigation.navigate('AdminInvitations')}
      />
      <LinkRow
        testID="admin-settings"
        label={w.settings}
        onPress={() => navigation.navigate('AdminSettings')}
      />
    </SettingsSection>
  );
}

/**
 * Plugins, as the web's Settings group of that name: Installed, Catalog and
 * This server, and the plugin workshop, which Build and test opens there.
 */
function PluginRows({ words }: { words: Words }) {
  const navigation = useNavigation<NativeStackNavigationProp<YouParams>>();
  const w = words.plugins;
  return (
    <SettingsSection testID="plugins">
      <LinkRow
        testID="plugins-installed-row"
        label={w.installed}
        detail={w.installedRow}
        onPress={() => navigation.navigate('PluginsInstalled')}
      />
      <LinkRow
        testID="plugins-catalog-row"
        label={w.catalog}
        detail={w.catalogRow}
        onPress={() => navigation.navigate('PluginsCatalog')}
      />
      <LinkRow
        testID="plugins-server-row"
        label={w.thisServer}
        detail={w.thisServerRow}
        onPress={() => navigation.navigate('PluginsServer')}
      />
      <LinkRow
        testID="plugins-workshop-row"
        label={words.workshop.title}
        detail={words.workshop.row}
        onPress={() => navigation.navigate('Workshop')}
      />
    </SettingsSection>
  );
}

const useStyles = themed((colors) => ({
  fill: { flex: 1 },
  you: { paddingHorizontal: space.medium, paddingVertical: space.medium, gap: space.large },
  account: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.medium,
    padding: space.medium,
  },
  pressed: { backgroundColor: colors.border },
  accountText: { flex: 1, gap: 2 },
  name: { fontSize: 20, fontWeight: '700', color: colors.foreground },
  email: { fontSize: 14, color: colors.muted },
}));
