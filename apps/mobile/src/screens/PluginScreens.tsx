// Plugins under You (#1271): Installed, with each plugin's own screen,
// Catalog and This server, as the web's Settings sections of those names
// (`packages/ui/src/plugins/installed-list.tsx`, `installed-pane.tsx`,
// `catalog-section.tsx`, `this-server.tsx` and `about-plugin.tsx`). What
// they decide is the client library's (`@wikistow/client/plugin-manage`);
// what they read and send, and how they say it, is `plugin-settings.ts`.
//
// The phone installs from the library only: no folder, development or
// upload, which say they need a computer. A plugin's page access, settings
// and Off on this phone are `PluginChoices.tsx`'s (#1383); shortcuts and
// what a plugin takes over are set on the web for now.
import { useIsFocused } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { ApiError } from '@wikistow/client/api';
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import type { ClientContext } from '@wikistow/client';
import {
  catalogEntries,
  catalogPlaces,
  entryFor,
  fromCatalog,
  installedEntries,
  installedOf,
  libraryFrom,
  libraryRequest,
  matches,
  needsAttention,
  readmeOf,
  removable,
  removalKind,
  runsHere,
  serverUploads,
  shownEntries,
  standingOf,
  trustLevel,
  type CatalogInfo,
  type CatalogKind,
  type CatalogView,
  type InstalledEntry,
  type LibraryPlugin,
  type LibraryRequest,
} from '@wikistow/client/plugin-manage';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Pressable, ScrollView, Switch, Text, TextInput, View } from 'react-native';
import {
  adminOptions,
  agoText,
  approvalsOf,
  byline,
  CATALOG_READ_MS,
  catalogOptions,
  DEVICE,
  enable,
  forOtherDevices,
  fromLine,
  install,
  kindLabel,
  libraryOptions,
  onlyMeOptions,
  PLUGINS_KEY,
  readCatalog,
  readmeOptions,
  PluginSaid,
  removeFromLibrary,
  setVisibility,
  UNCHANGED,
  standingLabel,
  uninstall,
  unavailableText,
  type PluginWords,
} from '../plugin-settings';
import { space, themed, useColors } from '../theme';
import { filled, useShownLanguage } from '../words';
import { Button } from './parts';
import { Loaded, OfflineNote, Refresh, type PagesTools } from './PagesTab';
import {
  ApprovalSheet,
  Badge,
  Failure,
  PaneCard,
  PaneLine,
  PluginFact,
  PluginFacts,
  PluginNotice,
  PluginVersions,
  Said,
  StandingBadge,
  usePluginActs,
} from './plugin-parts';
import { copyStart } from '@wikistow/client/workshop-drafts';
import { aiStatusOptions } from './AssistantScreen';
import { useLive, useSheet, useSignedOutOn } from './sharing-parts';
import { useStartDraft } from './WorkshopPeople';
import { SmallButton } from './sheet-parts';
import { dayOf } from './settings-parts';
import { useConfirm } from './WaitingChanges';
import { DeclaredSettingsCard, OffHereLine, PageAccessCard } from './PluginChoices';
import { pluginsOffHere } from '../device';
import { settingsSavesIn } from '../plugin-choices';
import type { YouParams } from './YouTab';

type Screen<Name extends keyof YouParams> = NativeStackScreenProps<YouParams, Name> & {
  tools: PagesTools;
};

/**
 * Remove the person's install of a plugin: its settings changes not sent
 * yet go first, so none reaches an install of it made after.
 */
const removeInstall = (ctx: ClientContext, pluginId: string) => {
  settingsSavesIn(ctx).forget(pluginId);
  return uninstall(ctx, pluginId);
};

const NO_SUBSCRIBE = () => () => {};
const NO_CHANGES = () => 0;

/**
 * What the plugin screens read: the account's approvals (drawn again as
 * they change), the library, what the server says of the catalog, the
 * person's Only me plugins, and whether they administer the server.
 */
function usePluginData(tools: PagesTools) {
  const { ctx, plugins } = tools;
  // The approvals are the record's, which a change writes: drawn again then.
  useSyncExternalStore(plugins?.subscribe ?? NO_SUBSCRIBE, plugins?.changes ?? NO_CHANGES);
  const approvals = approvalsOf(ctx);
  // Nothing is asked of the server while a session opened offline waits for
  // it, as what the person installed is theirs to tell only once it is
  // confirmed, nor while the phone is offline, where a failing read would
  // only ask again as the connection comes and goes.
  const ready = useLive(tools) && tools.confirmed;
  const library = useQuery({
    ...libraryOptions(ctx),
    placeholderData: keepPreviousData,
    enabled: ready,
  });
  const catalog = useQuery({ ...catalogOptions(ctx), enabled: ready });
  const onlyMe = useQuery({ ...onlyMeOptions(ctx), enabled: ready });
  const admin = useQuery({ ...adminOptions(ctx), enabled: ready });
  // Any of them refused as signed out ends the session, as the library's does (`Loaded`).
  useSignedOutOn(tools, catalog.error);
  useSignedOutOn(tools, onlyMe.error);
  useSignedOutOn(tools, admin.error);
  return {
    ctx,
    ready,
    approvals,
    library,
    catalog,
    onlyMe,
    /** The person's own Only me plugins, unless reading them again failed: then not known. */
    onlyMeKnown: onlyMe.isError ? undefined : onlyMe.data,
    admin: admin.data === true,
  };
}

/**
 * The library's loading, failure or list (`Loaded`), or, while a session
 * opened offline waits for the server, only that it does.
 */
function PluginsLoaded({
  data,
  children,
}: {
  data: PluginData;
  children: (library: LibraryPlugin[]) => ReactNode;
}) {
  const styles = useStyles();
  if (!data.ready)
    return (
      <ScrollView contentContainerStyle={styles.screen}>
        <OfflineNote />
      </ScrollView>
    );
  return <Loaded query={data.library}>{children}</Loaded>;
}

type PluginData = ReturnType<typeof usePluginData>;

/**
 * Every installed plugin, from what was read (`installedEntries`). A
 * listing kept from before a change, while the new one is read, doesn't
 * say what an approval it doesn't list is: that one waits for it.
 */
function entriesOf(w: PluginWords, data: PluginData, library: LibraryPlugin[]): InstalledEntry[] {
  const approvals = data.library.isPlaceholderData
    ? data.approvals.filter(({ id }) => library.some((plugin) => plugin.id === id))
    : data.approvals;
  return installedEntries({
    running: [],
    approvals,
    library,
    catalog: data.catalog.data,
    onlyMe: data.onlyMeKnown,
    unavailable: {},
    unavailableText: unavailableText(w),
    offHere: pluginsOffHere.of(data.ctx).get(),
  });
}

/** Ask everything again, as a pull down does. */
function useRefresh() {
  const queries = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const refresh = () => {
    setRefreshing(true);
    void queries.invalidateQueries({ queryKey: PLUGINS_KEY }).finally(() => setRefreshing(false));
  };
  return <Refresh refreshing={refreshing} refresh={refresh} />;
}

/** The approval sheet for a library version, with what the server says of the catalog. */
function useApproval(tools: PagesTools, data: PluginData, acts: ReturnType<typeof usePluginActs>) {
  const w = tools.words.plugins;
  const [request, setRequest] = useState<LibraryRequest | null>(null);
  const sheet = request && (
    <ApprovalSheet
      w={w}
      request={request}
      catalog={data.catalog.data}
      catalogFailed={data.catalog.isError}
      busy={acts.busy === 'install'}
      onCancel={() => setRequest(null)}
      onApprove={() =>
        void acts
          .run('install', async () => {
            // A fresh install starts on here, as on the web: a choice left
            // from an install removed elsewhere goes.
            const fresh = !approvalsOf(tools.ctx).some(({ id }) => id === request.id);
            // Nor does a settings change left from the install before, made
            // while its removal was on its way.
            if (fresh) settingsSavesIn(tools.ctx).forget(request.id);
            await install(tools.ctx, request);
            if (fresh) {
              const off = pluginsOffHere.of(tools.ctx);
              off.set(off.get().filter((id) => id !== request.id));
            }
          })
          .then(() => setRequest(null))
      }
    />
  );
  return { ask: setRequest, sheet };
}

// Installed

/**
 * Installed: every plugin the person installed, filtered by name and
 * description, each with its kind, how it stands, where it came from and
 * its on/off switch, opening its own screen. Above the list, a notice for
 * each that needs the person, with what fixes it, and for each update.
 */
export function InstalledScreen({ tools, navigation }: Screen<'PluginsInstalled'>) {
  const w = tools.words.plugins;
  const styles = useStyles();
  const colors = useColors();
  const data = usePluginData(tools);
  const acts = usePluginActs(tools);
  const approval = useApproval(tools, data, acts);
  const [query, setQuery] = useState('');
  const refresh = useRefresh();
  const open = (entry: InstalledEntry) =>
    navigation.navigate('PluginPane', { pluginId: entry.ref.id });
  return (
    <PluginsLoaded data={data}>
      {(library) => {
        const entries = entriesOf(w, data, library);
        const shown = entries.filter((entry) => matches(query, entry.text));
        const on = entries.filter(runsHere).length;
        return (
          <ScrollView
            testID="plugins-installed"
            contentContainerStyle={styles.screen}
            keyboardShouldPersistTaps="handled"
            refreshControl={refresh}
          >
            {entries.length > 0 && (
              <Said muted>
                {filled(w.installedNote, { count: String(entries.length), on: String(on) })}
              </Said>
            )}
            {acts.said}
            <Notices
              w={w}
              entries={entries}
              busy={acts.busy !== null}
              onUpdate={(entry) =>
                entry.update &&
                approval.ask(libraryRequest(entry.update, entry.plugin?.manifest ?? null))
              }
              onRemove={(entry) =>
                void acts.run('remove', () => removeInstall(tools.ctx, entry.ref.id))
              }
              onDetails={open}
            />
            {entries.length > 0 && (
              <TextInput
                testID="plugins-filter"
                accessibilityLabel={w.installedFilter}
                placeholder={w.installedFilter}
                placeholderTextColor={colors.muted}
                value={query}
                onChangeText={setQuery}
                autoCapitalize="none"
                autoCorrect={false}
                style={styles.field}
              />
            )}
            {entries.length === 0 && data.approvals.length === 0 && (
              <Said muted>{w.installedNone}</Said>
            )}
            {entries.length > 0 && shown.length === 0 && <Said muted>{w.installedNoMatch}</Said>}
            {shown.length > 0 && (
              <View style={styles.list} accessibilityLabel={w.installedList}>
                {shown.map((entry, index) => (
                  <InstalledRow
                    key={entry.key}
                    w={w}
                    entry={entry}
                    last={index === shown.length - 1}
                    busy={acts.busy !== null}
                    onOpen={() => open(entry)}
                    onEnabled={(on) =>
                      void acts.run('enable', () => enable(tools.ctx, entry.ref.id, on))
                    }
                  />
                ))}
              </View>
            )}
            {approval.sheet}
          </ScrollView>
        );
      }}
    </PluginsLoaded>
  );
}

/** One installed plugin in the list: opens its screen; its switch is the account's on/off. */
function InstalledRow({
  w,
  entry,
  last,
  busy,
  onOpen,
  onEnabled,
}: {
  w: PluginWords;
  entry: InstalledEntry;
  last: boolean;
  busy: boolean;
  onOpen: () => void;
  onEnabled: (on: boolean) => void;
}) {
  const styles = useStyles();
  const colors = useColors();
  const standing = standingOf(entry);
  const kind = entry.plugin && kindLabel(w, entry.plugin.level);
  const line = fromLine(w, entry);
  return (
    <View style={[styles.row, !last && styles.divided]}>
      <Pressable
        testID={`plugin-${entry.ref.id}`}
        accessibilityRole="button"
        accessibilityLabel={[
          entry.name,
          kind,
          standing === 'installed' ? null : standingLabel(w, standing),
          line,
        ]
          .filter(Boolean)
          .join(', ')}
        onPress={onOpen}
        style={({ pressed }) => [styles.rowMain, pressed && styles.pressed]}
      >
        <View style={styles.nameLine}>
          <Text style={styles.name}>{entry.name}</Text>
          {kind ? <Badge label={kind} /> : null}
          {standing !== 'installed' && <StandingBadge w={w} standing={standing} />}
        </View>
        <Text style={styles.detail}>{line}</Text>
      </Pressable>
      {entry.plugin && (
        <Switch
          testID={`plugin-${entry.ref.id}-on`}
          accessibilityLabel={filled(w.enabledLabel, { name: entry.name })}
          value={entry.plugin.enabled}
          disabled={busy}
          onValueChange={onEnabled}
          trackColor={{ true: colors.primary, false: colors.border }}
        />
      )}
    </View>
  );
}

/** The notices above the list: what needs the person, with what fixes it, and each update waiting. */
function Notices({
  w,
  entries,
  busy,
  onUpdate,
  onRemove,
  onDetails,
}: {
  w: PluginWords;
  entries: readonly InstalledEntry[];
  busy: boolean;
  onUpdate: (entry: InstalledEntry) => void;
  onRemove: (entry: InstalledEntry) => void;
  onDetails: (entry: InstalledEntry) => void;
}) {
  const inCatalog = (entry: InstalledEntry) => entry.from.kind === 'catalog';
  const update = (entry: InstalledEntry) =>
    entry.update && (
      <SmallButton
        testID={`notice-${entry.ref.id}-update`}
        label={
          entry.plugin
            ? w.updateAsk
            : filled(w.installVersion, { version: entry.update.manifest.version })
        }
        disabled={busy}
        onPress={() => onUpdate(entry)}
      />
    );
  return entries.flatMap((entry) => {
    const name = entry.name;
    if (needsAttention(entry)) {
      const why = entry.plugin
        ? entry.pulled
          ? filled(w.needsPulled, { name, why: entry.pulled })
          : filled(w.needs, { name })
        : entry.pulled
          ? filled(w.noLoadPulled, { name, why: entry.pulled })
          : filled(w.noLoad, { name });
      const newer =
        entry.plugin && entry.update
          ? ` ${filled(inCatalog(entry) ? w.newerCatalog : w.newerLibrary, {
              version: entry.update.manifest.version,
            })}`
          : '';
      return [
        <PluginNotice
          key={`${entry.key}:attention`}
          testID={`notice-${entry.ref.id}`}
          tone="attention"
          actions={
            <>
              {update(entry)}
              <SmallButton
                testID={`notice-${entry.ref.id}-remove`}
                label={w.remove}
                disabled={busy}
                onPress={() => onRemove(entry)}
              />
              <SmallButton label={w.details} onPress={() => onDetails(entry)} />
            </>
          }
        >
          {why}
          {entry.plugin && entry.problem ? ` ${entry.problem}` : ''}
          {newer}
        </PluginNotice>,
      ];
    }
    if (!entry.update) return [];
    return [
      <PluginNotice
        key={`${entry.key}:update`}
        testID={`notice-${entry.ref.id}`}
        tone="update"
        actions={update(entry)}
      >
        {filled(inCatalog(entry) ? w.updateCatalog : w.updateLibrary, {
          name,
          version: entry.update.manifest.version,
        })}
      </PluginNotice>,
    ];
  });
}

// A plugin's own screen

/**
 * One installed plugin's screen (the web's `PluginPane`): its name, kind,
 * who it is by, when its version was added and its description; any notice
 * about it, with what fixes it; Runs on, its on/off for the account and
 * for this phone; Page access; its Settings; Remove; and About this
 * plugin, closed until asked for.
 */
export function PluginPaneScreen({ tools, navigation, route }: Screen<'PluginPane'>) {
  const w = tools.words.plugins;
  const styles = useStyles();
  const colors = useColors();
  const data = usePluginData(tools);
  const acts = usePluginActs(tools);
  const approval = useApproval(tools, data, acts);
  const { pluginId } = route.params;
  const [about, setAbout] = useState(false);
  /** Being removed: it stays in view until it is gone, and nothing shows on the way out. */
  const [removing, setRemoving] = useState(false);
  const refresh = useRefresh();
  const remove = async (entry: InstalledEntry) => {
    setRemoving(true);
    const removed = await acts.run('remove', () => removeInstall(tools.ctx, entry.ref.id));
    // Back to the list, unless the person went elsewhere meanwhile.
    if (removed && navigation.isFocused()) navigation.goBack();
    else setRemoving(false);
  };
  return (
    <PluginsLoaded data={data}>
      {(library) => {
        const { entry } = entryFor(entriesOf(w, data, library), pluginId, 'library');
        if (!entry) {
          if (removing) return null;
          const unknown = data.approvals.some(({ id }) => id === pluginId);
          return (
            <ScrollView contentContainerStyle={styles.screen}>
              <Text style={styles.title}>{unknown ? pluginId : w.notInstalled}</Text>
              <Said muted>{unknown ? w.paneUnknown : filled(w.noneWithId, { id: pluginId })}</Said>
            </ScrollView>
          );
        }
        const { plugin, update } = entry;
        const standing = standingOf(entry);
        return (
          <ScrollView
            testID="plugin-pane"
            contentContainerStyle={styles.screen}
            refreshControl={refresh}
          >
            <View style={styles.head}>
              <View style={styles.nameLine}>
                <Text style={styles.title} accessibilityRole="header">
                  {entry.name}
                </Text>
                {plugin && <Badge label={kindLabel(w, plugin.level)} />}
                {standing !== 'installed' && <StandingBadge w={w} standing={standing} />}
              </View>
              <Said muted>
                {[
                  byline(w, entry.from),
                  entry.version && filled(w.paneUpdated, { date: dayOf(entry.version.uploadedAt) }),
                  plugin && filled(w.paneVersion, { version: plugin.manifest.version }),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Said>
              {plugin?.manifest.description ? <Said>{plugin.manifest.description}</Said> : null}
            </View>
            {acts.said}
            {plugin ? (
              <>
                {entry.pulled && (
                  <PluginNotice tone="attention">
                    {filled(w.versionPulled, { why: entry.pulled })}
                  </PluginNotice>
                )}
                {update && (
                  <PluginNotice
                    tone="update"
                    actions={
                      <SmallButton
                        testID="pane-update"
                        label={w.updateAsk}
                        disabled={acts.busy !== null}
                        onPress={() => approval.ask(libraryRequest(update, plugin.manifest))}
                      />
                    }
                  >
                    {filled(entry.from.kind === 'catalog' ? w.newerCatalog : w.newerLibrary, {
                      version: update.manifest.version,
                    })}
                  </PluginNotice>
                )}
                <PaneCard title={w.runsOn}>
                  <PaneLine name={w.account} note={w.accountNote}>
                    <Switch
                      testID="pane-on"
                      accessibilityLabel={filled(w.enabledLabel, { name: entry.name })}
                      value={plugin.enabled}
                      disabled={acts.busy !== null}
                      onValueChange={(on) =>
                        void acts.run('enable', () => enable(tools.ctx, pluginId, on))
                      }
                      trackColor={{ true: colors.primary, false: colors.border }}
                    />
                  </PaneLine>
                  {plugin.enabled && (
                    <OffHereLine tools={tools} plugin={plugin} offHere={entry.offHere} />
                  )}
                </PaneCard>
                {plugin.manifest.access !== 'none' && (
                  <PageAccessCard tools={tools} plugin={plugin} acts={acts} />
                )}
                <DeclaredSettingsCard
                  // Another version starts afresh: its fields may differ.
                  key={plugin.key}
                  tools={tools}
                  plugin={plugin}
                />
              </>
            ) : (
              <PluginNotice
                tone="attention"
                actions={
                  update && (
                    <SmallButton
                      testID="pane-install"
                      label={filled(w.installVersion, { version: update.manifest.version })}
                      disabled={acts.busy !== null}
                      onPress={() => approval.ask(libraryRequest(update))}
                    />
                  )
                }
              >
                {w.goneLong}
                {entry.pulled ? ` ${filled(w.pulledIt, { why: entry.pulled })}` : ''}
              </PluginNotice>
            )}
            <View style={styles.actions}>
              <Button
                testID="pane-remove"
                quiet
                label={w.remove}
                accessibilityLabel={filled(w.removeNamed, { name: entry.name })}
                busy={acts.busy === 'remove'}
                disabled={acts.busy !== null}
                onPress={() => void remove(entry)}
              />
            </View>
            {plugin && (
              <>
                <SmallButton
                  testID="pane-about"
                  link
                  label={w.aboutThis}
                  expanded={about}
                  onPress={() => setAbout(!about)}
                />
                {about && (
                  <PluginFacts
                    w={w}
                    manifest={plugin.manifest}
                    from={entry.from}
                    provenance={provenanceOf(data)}
                    hash={plugin.key}
                  >
                    <PluginFact name={w.id}>
                      <Text style={styles.code} selectable>
                        {plugin.manifest.id}
                      </Text>
                    </PluginFact>
                    {entry.listing && (
                      <PluginFact name={w.versions}>
                        <PluginVersions
                          w={w}
                          plugin={entry.listing}
                          installed={plugin.key}
                          catalog={data.catalog.data}
                        />
                      </PluginFact>
                    )}
                  </PluginFacts>
                )}
              </>
            )}
            {approval.sheet}
          </ScrollView>
        );
      }}
    </PluginsLoaded>
  );
}

/** Whether the server has said which plugins are the catalog's, is yet to, or couldn't. */
const provenanceOf = (data: PluginData) =>
  data.catalog.data ? 'known' : data.catalog.isError ? 'unavailable' : 'checking';

// Catalog

const VIEW: CatalogView = { query: '', kind: 'all', here: false, sort: 'updated' };
const KINDS: readonly CatalogKind[] = ['all', 'theme', 'script', 'app'];

/** What the person chose above the catalog, kept for the session as the web keeps it while Settings is open. */
const views = new WeakMap<ClientContext, CatalogView>();

/**
 * The catalog's waiting, its failure with Try again, or nothing once the
 * server has said which plugins are the catalog's.
 */
function CatalogWait({
  w,
  catalog,
  waiting,
  couldnt,
}: {
  w: PluginWords;
  catalog: UseQueryResult<CatalogInfo>;
  waiting: string;
  couldnt: string;
}) {
  const styles = useStyles();
  if (!catalog.isError) return <Said muted>{waiting}</Said>;
  return (
    <View style={styles.wait}>
      <Said muted>{catalog.isFetching ? waiting : couldnt}</Said>
      <SmallButton
        testID="catalog-again"
        label={w.tryAgain}
        disabled={catalog.isFetching}
        onPress={() => void catalog.refetch()}
      />
    </View>
  );
}

/**
 * Catalog: the plugins the server took from the public plugin catalog,
 * searched, narrowed by kind and to those that say they work on a phone,
 * and sorted. Each opens the plugin's screen, where it is installed from.
 */
export function CatalogScreen({ tools, navigation }: Screen<'PluginsCatalog'>) {
  const w = tools.words.plugins;
  const language = useShownLanguage();
  const styles = useStyles();
  const colors = useColors();
  const data = usePluginData(tools);
  const [view, setChosen] = useState<CatalogView>(() => views.get(tools.ctx) ?? VIEW);
  const setView = (next: CatalogView) => {
    views.set(tools.ctx, next);
    setChosen(next);
  };
  const refresh = useRefresh();
  const library = data.library.data;
  const catalog = data.catalog.data;
  const entries = useMemo(
    () => (library && catalog ? catalogEntries(library, catalog) : null),
    [library, catalog],
  );
  const { shown, counts } = useMemo(
    () => shownEntries(entries ?? [], view, DEVICE),
    [entries, view],
  );
  const now = Date.now();
  const sheet = useSheet(tools.words);
  return (
    <PluginsLoaded data={data}>
      {() => (
        <ScrollView
          testID="plugins-catalog"
          contentContainerStyle={styles.screen}
          keyboardShouldPersistTaps="handled"
          refreshControl={refresh}
        >
          <Said muted>{w.catalogSigned}</Said>
          {!catalog && (
            <CatalogWait
              w={w}
              catalog={data.catalog}
              waiting={w.catalogAsking}
              couldnt={w.catalogNone}
            />
          )}
          {data.admin && <Conflicts w={w} catalog={catalog} />}
          {catalog && entries?.length === 0 && (
            <Said muted>{catalog.following ? w.catalogEmpty : w.catalogNotFollowing}</Said>
          )}
          {catalog && entries && entries.length > 0 && (
            <>
              {!catalog.following && <Said muted>{w.catalogStopped}</Said>}
              <TextInput
                testID="catalog-search"
                accessibilityLabel={w.catalogSearch}
                placeholder={w.catalogSearch}
                placeholderTextColor={colors.muted}
                value={view.query}
                onChangeText={(query) => setView({ ...view, query })}
                autoCapitalize="none"
                autoCorrect={false}
                style={styles.field}
              />
              <View
                style={styles.chips}
                accessibilityRole="radiogroup"
                accessibilityLabel={w.catalogKind}
              >
                {KINDS.map((kind) => (
                  <Pressable
                    key={kind}
                    testID={`catalog-kind-${kind}`}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: view.kind === kind }}
                    accessibilityLabel={`${kindsLabel(w, kind)}, ${counts[kind]}`}
                    onPress={() => setView({ ...view, kind })}
                    style={[styles.chip, view.kind === kind && styles.chipOn]}
                  >
                    <Text style={[styles.chipLabel, view.kind === kind && styles.chipLabelOn]}>
                      {`${kindsLabel(w, kind)} ${counts[kind]}`}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <View style={styles.choices}>
                <View style={styles.switchLine}>
                  <Switch
                    testID="catalog-here"
                    accessibilityLabel={w.worksHere}
                    value={view.here}
                    onValueChange={(here) => setView({ ...view, here })}
                    trackColor={{ true: colors.primary, false: colors.border }}
                  />
                  <Text style={styles.detail}>{w.worksHere}</Text>
                </View>
                <SmallButton
                  testID="catalog-sort"
                  label={`${w.sort}: ${view.sort === 'name' ? w.sortName : w.sortUpdated}`}
                  onPress={() =>
                    sheet[1](w.sort, [
                      {
                        id: 'updated',
                        label: w.sortUpdated,
                        run: () => setView({ ...view, sort: 'updated' }),
                      },
                      {
                        id: 'name',
                        label: w.sortName,
                        run: () => setView({ ...view, sort: 'name' }),
                      },
                    ])
                  }
                />
              </View>
              {shown.length === 0 ? (
                <Said muted>{view.here ? w.noneHere : w.catalogNoMatch}</Said>
              ) : (
                <View style={styles.cards} accessibilityLabel={w.catalogList}>
                  {shown.map((entry) => {
                    const installed = installedOf(entry.plugin, {
                      running: [],
                      approvals: data.approvals,
                      catalog,
                      unavailable: {},
                      unavailableText: unavailableText(w),
                    });
                    const standing = installed && standingOf(installed);
                    const { manifest } = entry.newest;
                    const elsewhere = forOtherDevices(w, manifest, language);
                    const updated = filled(w.updated, { when: agoText(w, entry.updated, now) });
                    const by = entry.from.author && filled(w.by, { name: entry.from.author.name });
                    const kind = [kindLabel(w, entry.kind), elsewhere].filter(Boolean).join(' · ');
                    return (
                      <Pressable
                        key={entry.plugin.id}
                        testID={`catalog-${entry.plugin.id}`}
                        accessibilityRole="button"
                        accessibilityLabel={[
                          manifest.name,
                          standing && standingLabel(w, standing),
                          by,
                          updated,
                          manifest.description,
                          kind,
                        ]
                          .filter(Boolean)
                          .join(', ')}
                        onPress={() =>
                          navigation.navigate('AboutPlugin', { pluginId: entry.plugin.id })
                        }
                        style={({ pressed }) => [styles.cardItem, pressed && styles.pressed]}
                      >
                        <View style={styles.nameLine}>
                          <Text style={styles.name}>{manifest.name}</Text>
                          {standing && <StandingBadge w={w} standing={standing} />}
                        </View>
                        <Text style={styles.detail}>
                          {[by, updated].filter(Boolean).join('\n')}
                        </Text>
                        {manifest.description ? (
                          <Text style={styles.description} numberOfLines={4}>
                            {manifest.description}
                          </Text>
                        ) : null}
                        <Text style={styles.small}>{kind}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              )}
            </>
          )}
          {sheet[0]}
        </ScrollView>
      )}
    </PluginsLoaded>
  );
}

const kindsLabel = (w: PluginWords, kind: CatalogKind) =>
  ({ all: w.kindsAll, theme: w.kindsTheme, script: w.kindsScript, app: w.kindsApp })[kind];

/** What an administrator is told of the catalog IDs this server doesn't follow. */
function Conflicts({ w, catalog }: { w: PluginWords; catalog: CatalogInfo | undefined }) {
  if (!catalog || catalog.conflicts.length === 0) return null;
  return <Said muted>{filled(w.conflicts, { ids: catalog.conflicts.join(', ') })}</Said>;
}

// This server

/** The plugins a fresh catalog answer placed, in each session, as the web keeps them while Settings is open. */
const placedIn = new WeakMap<ClientContext, ReadonlySet<string>>();

/**
 * This server: the plugins people on this server uploaded, and none from
 * the public plugin catalog. Each opens the plugin's screen; the person's
 * own have Who sees it, and one not installed Install…. Uploading needs a
 * computer.
 */
export function ServerScreen({ tools, navigation }: Screen<'PluginsServer'>) {
  const w = tools.words.plugins;
  const language = useShownLanguage();
  const styles = useStyles();
  const colors = useColors();
  const data = usePluginData(tools);
  const acts = usePluginActs(tools);
  const approval = useApproval(tools, data, acts);
  const [query, setQuery] = useState('');
  const refresh = useRefresh();
  const sheet = useSheet(tools.words);
  const queries = useQueryClient();
  /** Who sees it, changed: the person's Only me plugins say so at once, whatever reading them again does. */
  const changeVisibility = (pluginId: string, visibility: 'shared' | 'private') =>
    acts.run('visibility', async () => {
      await setVisibility(tools.ctx, pluginId, visibility);
      queries.setQueryData<ReadonlySet<string>>(onlyMeOptions(tools.ctx).queryKey, (before) => {
        const after = new Set(before);
        if (visibility === 'private') after.add(pluginId);
        else after.delete(pluginId);
        return after;
      });
    });
  const { library, catalog } = data;
  // The catalog's answer places what the library lists only if it is no older than that listing.
  const fresh = catalogPlaces({
    catalogAt: catalog.data === undefined ? null : catalog.dataUpdatedAt,
    listedAt: library.dataUpdatedAt,
    listedBefore: library.isPlaceholderData,
    catalogFailed: catalog.isError,
  });
  const [placed, setPlaced] = useState<ReadonlySet<string>>(
    () => placedIn.get(tools.ctx) ?? new Set(),
  );
  useEffect(() => {
    if (!fresh || !library.data) return;
    const listed = new Set(library.data.map((plugin) => plugin.id));
    if (listed.size === placed.size && [...listed].every((id) => placed.has(id))) return;
    placedIn.set(tools.ctx, listed);
    setPlaced(listed);
  }, [fresh, library.data, placed, tools.ctx]);
  const { uploads, withheld } = library.data
    ? serverUploads(library.data, catalog.data, (plugin) => fresh || placed.has(plugin.id))
    : { uploads: [], withheld: false };
  // Nobody is asking for the answer that would place them: ask. One that fails waits for Try again.
  useEffect(() => {
    if (data.ready && withheld && !catalog.isFetching && !catalog.isError) void catalog.refetch();
  }, [data.ready, withheld, catalog]);
  const shown = uploads.filter((plugin) => {
    const manifest = plugin.versions[0]?.manifest;
    return (
      manifest &&
      matches(query, `${manifest.name} ${manifest.description ?? ''} ${plugin.owner.name}`)
    );
  });
  const now = Date.now();
  return (
    <PluginsLoaded data={data}>
      {() => (
        <ScrollView
          testID="plugins-server"
          contentContainerStyle={styles.screen}
          keyboardShouldPersistTaps="handled"
          refreshControl={refresh}
        >
          <Said muted>{w.uploadNeedsComputer}</Said>
          {acts.said}
          {!catalog.data ? (
            <CatalogWait
              w={w}
              catalog={catalog}
              waiting={w.serverWaiting}
              couldnt={w.serverCouldnt}
            />
          ) : (
            withheld && (
              <CatalogWait
                w={w}
                catalog={catalog}
                waiting={w.serverWaitingNewer}
                couldnt={w.serverCouldntNewer}
              />
            )
          )}
          {data.admin && <Conflicts w={w} catalog={catalog.data} />}
          {uploads.length > 0 && (
            <TextInput
              testID="server-filter"
              accessibilityLabel={w.serverFilter}
              placeholder={w.serverFilter}
              placeholderTextColor={colors.muted}
              value={query}
              onChangeText={setQuery}
              autoCapitalize="none"
              autoCorrect={false}
              style={styles.field}
            />
          )}
          {catalog.data && uploads.length === 0 && !withheld && <Said muted>{w.serverEmpty}</Said>}
          {uploads.length > 0 && shown.length === 0 && <Said muted>{w.serverNoMatch}</Said>}
          {shown.length > 0 && (
            <View style={styles.list} accessibilityLabel={w.serverList}>
              {shown.map((plugin, index) => {
                const [newest] = plugin.versions;
                if (!newest) return null;
                const { manifest } = newest;
                const installed = installedOf(plugin, {
                  running: [],
                  approvals: data.approvals,
                  catalog: catalog.data,
                  onlyMe: data.onlyMeKnown,
                  unavailable: {},
                  unavailableText: unavailableText(w),
                });
                const standing = installed && standingOf(installed);
                const visibility = data.onlyMeKnown?.has(plugin.id) ? 'private' : 'shared';
                const elsewhere = forOtherDevices(w, manifest, language);
                const line = [
                  filled(plugin.mine ? w.serverRowMine : w.serverRow, {
                    owner: plugin.owner.name,
                    when: agoText(w, Date.parse(newest.uploadedAt), now),
                  }),
                  elsewhere,
                  manifest.description,
                ]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <View
                    key={plugin.id}
                    style={[styles.row, index < shown.length - 1 && styles.divided]}
                  >
                    <Pressable
                      testID={`server-${plugin.id}`}
                      accessibilityRole="button"
                      accessibilityLabel={[
                        manifest.name,
                        kindLabel(w, trustLevel(manifest)),
                        standing && standingLabel(w, standing),
                        line,
                      ]
                        .filter(Boolean)
                        .join(', ')}
                      onPress={() => navigation.navigate('AboutPlugin', { pluginId: plugin.id })}
                      style={({ pressed }) => [styles.rowMain, pressed && styles.pressed]}
                    >
                      <View style={styles.nameLine}>
                        <Text style={styles.name}>{manifest.name}</Text>
                        <Badge label={kindLabel(w, trustLevel(manifest))} />
                        {standing && <StandingBadge w={w} standing={standing} />}
                      </View>
                      <Text style={styles.detail} numberOfLines={2}>
                        {line}
                      </Text>
                    </Pressable>
                    <View style={styles.rowActions}>
                      {/* Known only from an answer that stands: one whose refresh failed may be stale. */}
                      {plugin.mine && data.onlyMeKnown && (
                        <SmallButton
                          testID={`server-${plugin.id}-sees`}
                          label={visibility === 'private' ? w.onlyMe : w.shared}
                          accessibilityLabel={`${w.whoSees}: ${visibility === 'private' ? w.onlyMe : w.shared}, ${manifest.name}`}
                          disabled={acts.busy !== null}
                          onPress={() =>
                            sheet[1](w.whoSees, [
                              {
                                id: 'shared',
                                label: `${w.shared}: ${w.sharedNote}`,
                                run: () => void changeVisibility(plugin.id, 'shared'),
                              },
                              {
                                id: 'private',
                                label: `${w.onlyMe}: ${w.onlyMeNote}`,
                                run: () => void changeVisibility(plugin.id, 'private'),
                              },
                            ])
                          }
                        />
                      )}
                      {!installed && (
                        <SmallButton
                          testID={`server-${plugin.id}-install`}
                          label={w.installAsk}
                          accessibilityLabel={`${w.installAsk} ${manifest.name}`}
                          disabled={acts.busy !== null}
                          onPress={() => approval.ask(libraryRequest(newest))}
                        />
                      )}
                    </View>
                  </View>
                );
              })}
            </View>
          )}
          {approval.sheet}
          {sheet[0]}
        </ScrollView>
      )}
    </PluginsLoaded>
  );
}

// A plugin of the library

/**
 * One plugin of the server's library (the web's `AboutPlugin`): its name,
 * who it is by, when it was updated and its version; Install…, or Manage
 * for one installed; its facts, read me and versions. Whoever may remove
 * it from the library can from here, after the server says afresh whether
 * it is the catalog's. A plugin that leaves the library closes it.
 */
export function AboutPluginScreen({ tools, navigation, route }: Screen<'AboutPlugin'>) {
  const w = tools.words.plugins;
  const styles = useStyles();
  const data = usePluginData(tools);
  const acts = usePluginActs(tools);
  const approval = useApproval(tools, data, acts);
  const queries = useQueryClient();
  const [confirm, ask, dropAsk] = useConfirm(tools.words);
  const { pluginId } = route.params;
  // Change with the assistant (#1272): a copy of its newest version in the workshop.
  const ai = useQuery(aiStatusOptions(tools));
  const newDraft = useStartDraft(tools, (draft) =>
    navigation.navigate('WorkshopDraft', { draftId: draft.id, name: draft.name }),
  );
  const plugin = data.library.data?.find((each) => each.id === pluginId) ?? null;
  // Gone from the library: closed for good, once it is the screen shown.
  const gone = data.library.data !== undefined && !data.library.isPlaceholderData && !plugin;
  const focused = useIsFocused();
  useEffect(() => {
    if (gone && focused) navigation.goBack();
  }, [gone, focused, navigation]);

  // A removal's check under way, given up as the person leaves the screen:
  // its answer then opens nothing, and its confirmation goes unanswered.
  const leaving = useRef<AbortController | null>(null);
  useEffect(() => {
    const leave = () => {
      leaving.current?.abort();
      dropAsk();
    };
    const stop = navigation.addListener('blur', leave);
    return () => {
      stop();
      leave();
    };
  }, [navigation, dropAsk]);
  /**
   * Remove `target`, or its version `hash`, from the library: the server is
   * asked afresh whether it is the catalog's, which the confirmation says,
   * all as the session's one change (`usePluginActs`).
   */
  const confirmRemoval = (target: LibraryPlugin, hash: string | null) =>
    void acts.run('removeLibrary', async () => {
      const left = new AbortController();
      leaving.current = left;
      let late = false;
      const timer = setTimeout(() => {
        late = true;
        left.abort();
      }, CATALOG_READ_MS);
      let fresh: CatalogInfo;
      try {
        // A request of its own: one already on its way may predate the import.
        fresh = await readCatalog(tools.ctx, left.signal);
      } catch (error) {
        if (error instanceof ApiError && error.code === 'unauthenticated') throw error;
        if (left.signal.aborted && !late) return UNCHANGED;
        throw new PluginSaid(w.removalCatalogUnknown);
      } finally {
        clearTimeout(timer);
      }
      if (left.signal.aborted) return UNCHANGED;
      queries.setQueryData(catalogOptions(tools.ctx).queryKey, fresh);
      const version = hash ? (target.versions.find((each) => each.hash === hash) ?? null) : null;
      const catalog = fromCatalog(fresh, target.id);
      const name = target.versions[0]?.manifest.name ?? target.id;
      const kind = removalKind({ version, catalog });
      const title = filled(
        {
          version: w.removeVersionAsk,
          fromServer: w.removeFromServerAsk,
          fromLibrary: w.removeFromLibraryAsk,
        }[kind],
        { name, version: version?.manifest.version ?? '' },
      );
      const go = await ask(
        title,
        `${w.removalNote}${catalog ? ` ${w.catalogKeeps}` : ''}`,
        w.remove,
      );
      if (!go || left.signal.aborted) return UNCHANGED;
      await removeFromLibrary(tools.ctx, target.id, hash);
      return null;
    });

  return (
    <PluginsLoaded data={data}>
      {() => {
        if (!plugin) return null;
        const [newest] = plugin.versions;
        if (!newest) return null;
        const { manifest } = newest;
        const from = libraryFrom(plugin.id, plugin, data.catalog.data, data.onlyMeKnown);
        const listed = from.kind === 'catalog' ? from.listed : null;
        const installed = installedOf(plugin, {
          running: [],
          approvals: data.approvals,
          catalog: data.catalog.data,
          onlyMe: data.onlyMeKnown,
          unavailable: {},
          unavailableText: unavailableText(w),
        });
        const mine = installed?.plugin?.manifest ?? null;
        const pulled = installed?.pulled;
        const mayRemove = removable(plugin, from, data.admin);
        const by = listed
          ? listed.author && filled(w.by, { name: listed.author.name })
          : from.kind === 'server' &&
            filled(from.mine ? w.uploadedByMe : w.uploadedBy, { owner: from.owner });
        const busy = acts.busy !== null;
        const change = copyStart(plugin.id, newest, ai.data?.enabled === true);
        return (
          <ScrollView testID="about-plugin" contentContainerStyle={styles.screen}>
            <View style={styles.head}>
              <View style={styles.nameLine}>
                <Text style={styles.title} accessibilityRole="header">
                  {manifest.name}
                </Text>
                {installed && <StandingBadge w={w} standing={standingOf(installed)} />}
              </View>
              <Said muted>
                {[
                  by,
                  filled(w.updatedVersion, {
                    when: agoText(w, Date.parse(newest.uploadedAt), Date.now()),
                    version: manifest.version,
                  }),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Said>
            </View>
            <View style={styles.actions}>
              {installed ? (
                <Button
                  testID="about-manage"
                  quiet
                  label={w.manage}
                  onPress={() => navigation.navigate('PluginPane', { pluginId: plugin.id })}
                />
              ) : (
                <Button
                  testID="about-install"
                  label={w.installAsk}
                  disabled={busy}
                  onPress={() => approval.ask(libraryRequest(newest))}
                />
              )}
            </View>
            {acts.said}
            {manifest.description ? <Said>{manifest.description}</Said> : null}
            {installed && mine === null && (
              <PluginNotice
                tone="attention"
                actions={
                  <SmallButton
                    label={filled(w.installVersion, { version: manifest.version })}
                    disabled={busy}
                    onPress={() => approval.ask(libraryRequest(newest))}
                  />
                }
              >
                {w.goneLong}
                {pulled ? ` ${filled(w.pulledIt, { why: pulled })}` : ''}
              </PluginNotice>
            )}
            {mine && pulled ? <Said>{filled(w.pulledMine, { why: pulled })}</Said> : null}
            {mine && installed?.update && (
              <PluginNotice
                tone="update"
                actions={
                  <SmallButton
                    testID="about-update"
                    label={w.updateAsk}
                    disabled={busy}
                    onPress={() =>
                      installed.update && approval.ask(libraryRequest(installed.update, mine))
                    }
                  />
                }
              >
                {filled(listed ? w.aboutNewerCatalog : w.aboutNewerLibrary, {
                  version: installed.update.manifest.version,
                  mine: mine.version,
                })}
              </PluginNotice>
            )}
            <PluginFacts
              w={w}
              manifest={manifest}
              from={from}
              provenance={provenanceOf(data)}
              hash={newest.hash}
            />
            <Readme
              tools={tools}
              pluginId={plugin.id}
              hash={newest.hash}
              has={readmeOf(newest) !== null}
            />
            <Text style={styles.section} accessibilityRole="header">
              {w.versions}
            </Text>
            <PluginVersions
              w={w}
              plugin={plugin}
              installed={installed?.version?.hash ?? null}
              catalog={data.catalog.data}
              onRemove={mayRemove && !busy ? (hash) => confirmRemoval(plugin, hash) : null}
            />
            {change && (
              <View style={styles.actions}>
                <Button
                  testID="about-change"
                  quiet
                  label={tools.words.workshop.change}
                  busy={newDraft.busy}
                  disabled={busy || newDraft.busy}
                  onPress={() => void newDraft.start(change)}
                />
              </View>
            )}
            {newDraft.error ? <Failure>{newDraft.error}</Failure> : null}
            {mayRemove && (
              <View style={styles.actions}>
                <Button
                  testID="about-remove"
                  quiet
                  label={listed ? w.removeFromServer : w.removeFromLibrary}
                  busy={acts.busy === 'removeLibrary'}
                  disabled={busy}
                  onPress={() => confirmRemoval(plugin, null)}
                />
              </View>
            )}
            {approval.sheet}
            {confirm}
            {newDraft.confirm}
          </ScrollView>
        );
      }}
    </PluginsLoaded>
  );
}

/**
 * A version's README as its text, as the phone shows a comment's: nothing
 * in it loads or runs. Read from the server when shown.
 */
function Readme({
  tools,
  pluginId,
  hash,
  has,
}: {
  tools: PagesTools;
  pluginId: string;
  hash: string;
  has: boolean;
}): ReactNode {
  const w = tools.words.plugins;
  const styles = useStyles();
  const live = useLive(tools) && tools.confirmed;
  const readme = useQuery({
    ...readmeOptions(tools.ctx, pluginId, hash),
    enabled: has && live,
  });
  useSignedOutOn(tools, readme.error);
  if (!has) return null;
  return (
    <>
      <Text style={styles.section} accessibilityRole="header">
        {w.readMe}
      </Text>
      {readme.isPending ? (
        <Said muted>{w.reading}</Said>
      ) : readme.isError || readme.data.readme === null ? (
        <Said muted>{w.readmeUnread}</Said>
      ) : (
        <>
          <Text testID="readme" style={styles.readme} selectable>
            {readme.data.readme}
          </Text>
          {readme.data.cut && <Said muted>{w.readmeCut}</Said>}
        </>
      )}
    </>
  );
}

const useStyles = themed((colors) => ({
  screen: { padding: space.edge, gap: space.medium, paddingBottom: space.large * 2 },
  head: { gap: 4 },
  title: { fontSize: 26, fontWeight: '800', color: colors.foreground },
  section: { fontSize: 13, fontWeight: '800', letterSpacing: 0.6, color: colors.muted },
  nameLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  name: { fontSize: 16, fontWeight: '700', color: colors.foreground },
  detail: { fontSize: 14, lineHeight: 20, color: colors.muted },
  description: { fontSize: 15, lineHeight: 21, color: colors.foreground },
  small: { fontSize: 13, color: colors.muted },
  code: { fontSize: 14, color: colors.foreground, fontFamily: 'monospace' },
  readme: { fontSize: 14, lineHeight: 20, color: colors.foreground },
  field: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    color: colors.foreground,
    paddingHorizontal: space.medium,
    fontSize: 16,
  },
  list: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: space.small,
    paddingHorizontal: space.medium,
    paddingVertical: space.small,
    minHeight: 60,
  },
  divided: { borderBottomWidth: 1, borderBottomColor: colors.border },
  rowMain: { flex: 1, minWidth: 180, gap: 2, paddingVertical: 4 },
  rowActions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.small },
  pressed: { opacity: 0.7 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.small },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: {
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: 12,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipOn: { borderColor: colors.primary, backgroundColor: colors.primary },
  chipLabel: { fontSize: 14, fontWeight: '700', color: colors.foreground },
  chipLabelOn: { color: colors.onPrimary },
  choices: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.small,
  },
  switchLine: { flexDirection: 'row', alignItems: 'center', gap: space.small },
  wait: { gap: space.small, alignItems: 'flex-start' },
  cards: { gap: space.small + 4 },
  cardItem: {
    gap: 4,
    padding: space.medium,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
}));
