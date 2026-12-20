// What the plugin screens under You share (#1271): badges, notices, a
// plugin's facts, the approval sheet and how changes run, as the web's
// `installed-parts.tsx`, `plugin-facts.tsx`, `approval.tsx` and
// `installed-actions.tsx` draw them.
import {
  fencesOf,
  replacedRegions,
  trustLevel,
  type CatalogInfo,
  type InstalledFrom,
  type LibraryPlugin,
  type LibraryRequest,
  type Manifest,
  type Standing,
} from '@wikistow/client/plugin-manage';
import { ApiError } from '@wikistow/client/api';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import {
  asksFact,
  asksSentence,
  catalogNote,
  DEVICE,
  deviceTagTexts,
  devicesSentence,
  kindLabel,
  kindTrust,
  listOf,
  PLUGINS_KEY,
  pluginMessage,
  sizeText,
  standingLabel,
  updateText,
  UNCHANGED,
  workIn,
  type PluginWords,
} from '../plugin-settings';
import { space, themed } from '../theme';
import { filled, useShownLanguage } from '../words';
import { Button } from './parts';
import { live, type PagesTools } from './PagesTab';
import { Sheet, SmallButton } from './sheet-parts';
import { dayOf } from './settings-parts';

/** A small pill beside a plugin's name: its kind, or how it stands. */
export function Badge({ label, tone = 'plain' }: { label: string; tone?: Standing | 'plain' }) {
  const styles = useStyles();
  return (
    <Text
      style={[
        styles.badge,
        tone === 'attention' && styles.badgeAttention,
        (tone === 'update' || tone === 'installed') && styles.badgeOn,
      ]}
    >
      {label}
    </Text>
  );
}

/** How a plugin the person installed stands, as its badge: Installed, Update or Needs attention. */
export function StandingBadge({ w, standing }: { w: PluginWords; standing: Standing }) {
  return <Badge label={standingLabel(w, standing)} tone={standing} />;
}

/**
 * A notice about a plugin, with the buttons that act on it: `attention`
 * for one that needs the person, `update` for a newer version waiting.
 */
export function PluginNotice({
  tone = 'plain',
  children,
  actions,
  testID,
}: {
  tone?: 'attention' | 'update' | 'plain';
  children: ReactNode;
  actions?: ReactNode;
  testID?: string;
}) {
  const styles = useStyles();
  return (
    <View
      testID={testID}
      style={[
        styles.notice,
        tone === 'attention' && styles.noticeAttention,
        tone === 'update' && styles.noticeUpdate,
      ]}
    >
      <Text style={styles.noticeText}>{children}</Text>
      {actions ? <View style={styles.noticeActions}>{actions}</View> : null}
    </View>
  );
}

/** A group of a plugin's screen, as the web's `PaneCard`: a card under a small heading. */
export function PaneCard({ title, children }: { title: string; children: ReactNode }) {
  const styles = useStyles();
  return (
    <View style={styles.card}>
      <Text style={styles.cardTitle} accessibilityRole="header">
        {title.toLocaleUpperCase()}
      </Text>
      {children}
    </View>
  );
}

/** A line of a card: what it is, a muted line about it, and its control on the right. */
export function PaneLine({
  name,
  note,
  children,
}: {
  name: string;
  note?: string;
  children?: ReactNode;
}) {
  const styles = useStyles();
  return (
    <View style={styles.line}>
      <View style={styles.grow}>
        <Text style={styles.strong}>{name}</Text>
        {note ? <Text style={styles.muted}>{note}</Text> : null}
      </View>
      {children}
    </View>
  );
}

/** A plain line, `muted` for the quieter ones. */
export function Said({
  children,
  muted = false,
  testID,
}: {
  children: ReactNode;
  muted?: boolean;
  testID?: string;
}) {
  const styles = useStyles();
  return (
    <Text testID={testID} style={muted ? styles.muted : styles.text}>
      {children}
    </Text>
  );
}

/** Why a change failed, said as it shows. */
export function Failure({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return (
    <Text style={styles.problem} accessibilityRole="alert" accessibilityLiveRegion="polite">
      {children}
    </Text>
  );
}

/**
 * One fact about a plugin: its name, and a short value. `info` is the
 * longer text, which stays behind an info button until asked for.
 */
function Fact({
  name,
  about,
  info,
  under,
  children,
}: {
  name: string;
  about?: string;
  info?: string;
  under?: ReactNode;
  children: ReactNode;
}) {
  const styles = useStyles();
  const [told, setTold] = useState(false);
  return (
    <View style={styles.fact}>
      <Text style={styles.factName}>{name}</Text>
      <View style={styles.factValue}>
        <View style={styles.wrapRow}>
          {children}
          {info && about ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={about}
              accessibilityState={{ expanded: told }}
              hitSlop={8}
              onPress={() => setTold(!told)}
              style={({ pressed }) => [styles.info, pressed && styles.dimmed]}
            >
              <Text style={styles.infoLabel}>i</Text>
            </Pressable>
          ) : null}
        </View>
        {told && info ? (
          <Text style={styles.muted} accessibilityLiveRegion="polite">
            {info}
          </Text>
        ) : null}
        {under}
      </View>
    </View>
  );
}

/**
 * What a plugin is, as the plugin's screen and an installed plugin's About
 * this plugin both say it (the web's `PluginFacts`): its Kind, what it
 * Asks for (not for a theme, which runs no code), the devices it Works on,
 * and where it is From. `children` are further facts, after these.
 */
export function PluginFacts({
  w,
  manifest,
  from,
  provenance,
  hash,
  children,
}: {
  w: PluginWords;
  manifest: Manifest;
  from: InstalledFrom;
  /** Whether the server has said which plugins are the catalog's, is yet to, or couldn't. */
  provenance: 'known' | 'checking' | 'unavailable';
  /** The version shown, for who signed it. */
  hash: string;
  children?: ReactNode;
}) {
  const styles = useStyles();
  const kind = trustLevel(manifest);
  return (
    <View style={styles.facts}>
      <Fact name={w.factKind} about={w.aboutKind} info={kindTrust(w, kind)}>
        <Badge label={kindLabel(w, kind)} />
      </Fact>
      {kind !== 'theme' && (
        <Fact name={w.factAsksFor}>
          <Said>{asksFact(w, manifest.access)}</Said>
        </Fact>
      )}
      <Fact
        name={w.factWorksOn}
        under={
          <>
            {manifest.platforms?.note ? <Said muted>{manifest.platforms.note}</Said> : null}
            {manifest.platforms?.[DEVICE] === 'none' && <Failure>{w.factNotHere}</Failure>}
          </>
        }
      >
        {deviceTagTexts(w, manifest.platforms).map((tag) => (
          <Badge key={tag} label={tag} />
        ))}
      </Fact>
      <FromFact w={w} from={from} provenance={provenance} hash={hash} />
      {children}
    </View>
  );
}

function FromFact({
  w,
  from,
  provenance,
  hash,
}: {
  w: PluginWords;
  from: InstalledFrom;
  provenance: 'known' | 'checking' | 'unavailable';
  hash: string;
}) {
  const styles = useStyles();
  if (from.kind === 'catalog')
    return (
      <Fact name={w.factFrom} about={w.aboutFrom} info={catalogNote(w, from.listed, hash)}>
        <Text style={styles.strong}>
          {from.listed.author?.login ? `@${from.listed.author.login}` : w.factCatalog}
        </Text>
      </Fact>
    );
  if (from.kind === 'server')
    return (
      <Fact
        name={w.factFrom}
        about={w.aboutFrom}
        info={`${filled(from.mine ? w.factServerMine : w.factServer, { owner: from.owner })}${
          from.onlyMe ? ` ${w.factOnlyYou}` : ''
        }`}
      >
        <Text style={styles.strong}>{w.factThisServer}</Text>
      </Fact>
    );
  return (
    <Fact name={w.factFrom}>
      <Said>
        {w.factLibrary}
        {provenance === 'unavailable'
          ? ` ${w.catalogUnknown}`
          : provenance === 'checking'
            ? ` ${w.catalogChecking}`
            : ''}
      </Said>
    </Fact>
  );
}

/** A fact of its own, after the others: the ID, the versions. */
export { Fact as PluginFact };

/**
 * A library plugin's versions, newest first, each with its number, date,
 * size and hash, the one installed marked, and one the catalog pulled with
 * the catalog's reason. `onRemove` gives each Remove version, where the
 * person may remove one and there is more than one.
 */
export function PluginVersions({
  w,
  plugin,
  installed,
  catalog,
  onRemove,
}: {
  w: PluginWords;
  plugin: LibraryPlugin;
  installed: string | null;
  catalog: CatalogInfo | undefined;
  onRemove?: ((hash: string) => void) | null;
}) {
  const styles = useStyles();
  return (
    <View style={styles.versions}>
      {plugin.versions.map((version) => {
        const pulled = catalog?.pulled.find(
          (pull) => pull.id === plugin.id && (pull.hash === null || pull.hash === version.hash),
        )?.reason;
        return (
          <View key={version.hash} style={styles.version}>
            <Said>
              {filled(version.hash === installed ? w.versionLineInstalled : w.versionLine, {
                version: version.manifest.version,
                date: dayOf(version.uploadedAt),
                size: sizeText(version.size),
              })}
            </Said>
            <Text style={styles.hash} selectable>
              {version.hash}
            </Text>
            {pulled ? <Said>{filled(w.versionPulled, { why: pulled })}</Said> : null}
            {onRemove && plugin.versions.length > 1 && (
              <View style={styles.wrapRow}>
                <SmallButton
                  testID={`remove-version-${version.manifest.version}`}
                  label={w.removeVersion}
                  onPress={() => onRemove(version.hash)}
                />
              </View>
            )}
          </View>
        );
      })}
    </View>
  );
}

/** The parts of the app a manifest replaces, by the names this app knows. */
const replacedParts = (w: PluginWords, manifest: Manifest) =>
  replacedRegions(manifest).map(
    (region) =>
      ({
        rail: w.partRail,
        'space.sidebar': w.partSpaceSidebar,
        'space.home': w.partSpaceHome,
        'folder.view': w.partFolderView,
        'page.reader': w.partPageReader,
        'search.results': w.partSearchResults,
      })[region] ?? region,
  );

/**
 * Ask the person to approve a library version before it runs (the web's
 * `Approval`): its name, version, trust level, the most page access it may
 * ask for, the devices it says it works on (warning when a phone isn't
 * one), what it replaces and draws, the hash approved, where it comes
 * from, and for an update what it replaces, with any change of level or
 * access. `onApprove` runs the install; the sheet stays until it is done.
 */
export function ApprovalSheet({
  w,
  request,
  catalog,
  catalogFailed,
  busy,
  onCancel,
  onApprove,
  publish,
  children,
}: {
  w: PluginWords;
  request: LibraryRequest;
  /**
   * The workshop's Publish (#1272), which uploads the version and installs
   * it: its title and button, in place of Install's; it isn't from the
   * catalog, so the sheet says nothing of it.
   */
  publish?: { title: string; verb: string };
  /** More to choose before approving, as Publish's Shared or Only me. */
  children?: ReactNode;
  /** What the server says of the catalog; undefined while it is asked, or where it couldn't say. */
  catalog: CatalogInfo | undefined;
  catalogFailed: boolean;
  busy: boolean;
  onCancel: () => void;
  onApprove: () => void;
}) {
  const styles = useStyles();
  const language = useShownLanguage();
  const { manifest } = request;
  const verb = request.replaces ? 'update' : 'install';
  const parts = replacedParts(w, manifest);
  const fences = fencesOf(manifest);
  const from = catalog?.plugins.find((plugin) => plugin.id === request.id);
  const update = updateText(w, request);
  return (
    <Sheet
      testID="approval"
      title={filled(
        publish ? publish.title : verb === 'update' ? w.approvalUpdate : w.approvalInstall,
        { name: manifest.name, version: manifest.version },
      )}
      held={busy}
      onClose={onCancel}
      footer={
        <>
          <Button
            testID="approval-cancel"
            quiet
            label={w.cancel}
            disabled={busy}
            onPress={onCancel}
          />
          <Button
            testID="approval-confirm"
            label={publish ? publish.verb : verb === 'update' ? w.update : w.install}
            busy={busy}
            onPress={onApprove}
          />
        </>
      }
    >
      <Said muted>{manifest.description ?? manifest.id}</Said>
      <View style={styles.wrapRow}>
        <Badge label={kindLabel(w, request.level)} />
      </View>
      <Said>{kindTrust(w, request.level)}</Said>
      <Said>{asksSentence(w, manifest.access)}</Said>
      <View style={styles.wrapRow}>
        {deviceTagTexts(w, manifest.platforms).map((tag) => (
          <Badge key={tag} label={tag} />
        ))}
      </View>
      <Said>
        {devicesSentence(w, manifest.platforms, language)}
        {manifest.platforms?.note ? ` ${manifest.platforms.note}` : ''}
      </Said>
      {manifest.platforms?.[DEVICE] === 'none' && <Failure>{w.devicesNotHere}</Failure>}
      {parts.length > 0 && (
        <Said>{filled(w.approvalReplaces, { parts: listOf(parts, 'conjunction', language) })}</Said>
      )}
      {fences.length > 0 && (
        <Said>
          {filled(w.approvalFences, { languages: listOf(fences, 'conjunction', language) })}
        </Said>
      )}
      {update ? <Said>{update}</Said> : null}
      <Said muted>{filled(w.approvalHash, { hash: request.hash })}</Said>
      {publish ? null : from ? (
        <Said muted>{catalogNote(w, from, request.hash)}</Said>
      ) : catalog ? null : (
        <Said muted>{catalogFailed ? w.catalogUnknown : w.catalogChecking}</Said>
      )}
      {children}
    </Sheet>
  );
}

/**
 * Changes to plugins, one at a time in the session (`workIn`), as the web's
 * `useInstalledActions`: `run` sends one, then reads the library afresh and
 * tells the pages, which run the plugins as they are now. A string it
 * returns is said; `UNCHANGED` skips the refresh. Offline, it says it needs
 * a connection and sends nothing; the server having ended the session
 * signs the phone out. A screen gone starts nothing.
 */
export function usePluginActs(tools: PagesTools) {
  const queries = useQueryClient();
  const work = workIn(tools.ctx);
  const busy = useSyncExternalStore(work.subscribe, work.busy);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  /** Run `work`, named `what` while it runs. Resolves whether it went through. */
  const run = async (what: string, action: () => Promise<unknown>): Promise<boolean> => {
    if (!mounted.current || work.busy() !== null) return false;
    if (!live(tools)) {
      setError(tools.words.pagePublish.needsConnection);
      setNotice(null);
      return false;
    }
    setError(null);
    setNotice(null);
    let done = true;
    let signedOut = false;
    const ran = await work.run(what, async () => {
      let changed = true;
      try {
        const said = await action();
        if (said === UNCHANGED) changed = false;
        else if (mounted.current && typeof said === 'string') setNotice(said);
      } catch (caught) {
        done = false;
        if (caught instanceof ApiError && caught.code === 'unauthenticated') {
          signedOut = true;
          return;
        }
        if (mounted.current) setError(pluginMessage(tools.words, caught));
      }
      if (!changed) return;
      // What changed shows once the library is read again, before the next
      // change may start; the pages run the plugins as they are now.
      tools.plugins?.changed();
      await queries.invalidateQueries({ queryKey: PLUGINS_KEY }).catch(() => {});
    });
    if (signedOut) tools.signedOut();
    return ran && done;
  };
  return {
    busy,
    run,
    error,
    setError,
    said: (
      <>
        {error ? <Failure>{error}</Failure> : null}
        {notice ? <Said>{notice}</Said> : null}
      </>
    ),
  };
}

export const usePluginStyles = () => useStyles();

const useStyles = themed((colors) => ({
  grow: { flex: 1, gap: 2 },
  text: { fontSize: 15, lineHeight: 21, color: colors.foreground },
  strong: { fontSize: 15, fontWeight: '700', color: colors.foreground },
  muted: { fontSize: 14, lineHeight: 20, color: colors.muted },
  problem: { fontSize: 14, lineHeight: 20, color: colors.problem },
  dimmed: { opacity: 0.6 },
  wrapRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  badge: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.5,
    color: colors.muted,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 1,
    overflow: 'hidden',
  },
  badgeOn: { color: colors.primary, borderColor: colors.primary },
  badgeAttention: { color: colors.problem, borderColor: colors.problem },
  notice: {
    gap: space.small,
    padding: space.medium,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  noticeAttention: { borderColor: colors.problem },
  noticeUpdate: { borderColor: colors.primary },
  noticeText: { fontSize: 15, lineHeight: 21, color: colors.foreground },
  noticeActions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.small },
  card: {
    gap: space.small,
    padding: space.medium,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  cardTitle: { fontSize: 12, fontWeight: '700', letterSpacing: 0.6, color: colors.muted },
  line: { flexDirection: 'row', alignItems: 'center', gap: space.small },
  facts: { gap: space.small + 2 },
  fact: { flexDirection: 'row', gap: space.small },
  factName: { width: 84, fontSize: 13, color: colors.muted, paddingTop: 2 },
  factValue: { flex: 1, gap: 4 },
  info: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: colors.muted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  infoLabel: { fontSize: 12, fontWeight: '700', color: colors.muted },
  versions: { gap: space.small + 2 },
  version: { gap: 2 },
  hash: { fontSize: 12, color: colors.muted, fontFamily: 'monospace' },
}));
