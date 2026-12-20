// The plugin workshop on the phone (#1272), under You, as the web's
// workshop page (`packages/ui/src/routes/_app/_vault/workshop.tsx`,
// `packages/ui/src/workshop/*`): the person's plugin drafts, and a draft
// opened in the workshop, with which version its preview runs, what its
// builds said, its sample pages with the plugin running in them, its
// versions and its files. What the workshop does is the client's
// (`@wikistow/client/workshop`); how the phone builds and previews is
// `workshop.ts`. A plugin's code runs only in the sample page's sandboxed
// frames, as the person's own plugins do, never in the app.
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@wikistow/client/api';
import type { Version, WorkshopModel, WorkshopState } from '@wikistow/client/workshop';
import {
  agoOf,
  draftToReplace,
  startDraft,
  type DraftStart,
} from '@wikistow/client/workshop-drafts';
import { pluginDraftRoutes } from '@wikistow/contracts';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { pluginMessage } from '../plugin-settings';
import { named } from '../sharing';
import { space, themed } from '../theme';
import { filled, useShownLanguage, type Words } from '../words';
import { openPhoneWorkshop, type PhoneWorkshop, type WorkshopText } from '../workshop';
import { aiStatusOptions } from './AssistantScreen';
import { pluginFrameText } from './page-plugins';
import type { PagesTools } from './PagesTab';
import { Button, Problem } from './parts';
import { SamplePreview } from './SamplePreview';
import { Heading, Line, Note, SmallButton, Status, useStyles as useParts } from './sharing-parts';
import { useConfirm } from './WaitingChanges';
import { WorkshopBuilder } from './WorkshopBuilder';
import type { YouParams } from './YouTab';

type Screen<R extends keyof YouParams> = NativeStackScreenProps<YouParams, R> & {
  tools: PagesTools;
};

type DraftSummary = pluginDraftRoutes.DraftSummary;

/** The person's drafts, most recently changed first, as the web's `draftsQuery`. */
export const DRAFTS_KEY = ['plugin-drafts'];

/** Whether `error` is the server saying the session ended. */
const ended = (error: unknown) => error instanceof ApiError && error.code === 'unauthenticated';

/**
 * Run `send`, and sign the phone out if the server says the session ended,
 * as the assistant's and the plugins' screens do.
 */
async function signedIn<T>(tools: PagesTools, send: () => Promise<T>): Promise<T> {
  try {
    return await send();
  } catch (error) {
    if (ended(error)) tools.signedOut();
    throw error;
  }
}

const draftsOptions = (tools: PagesTools) => ({
  queryKey: DRAFTS_KEY,
  queryFn: () =>
    signedIn(tools, async () => (await tools.ctx.api.call(pluginDraftRoutes.listDrafts)).drafts),
});

/** What went wrong, in the phone's words where it has them, else as the workshop said it. */
export function workshopMessage(words: Words, error: unknown): string {
  const said = pluginMessage(words, error);
  if (said !== words.authErrors.generic || error instanceof ApiError) return said;
  return error instanceof Error && error.message ? error.message : said;
}

/** When a draft changed, as the list says it: "Changed 5 min ago". */
function changedText(w: WorkshopText, iso: string, language: string) {
  const ago = agoOf(iso);
  if (ago.kind === 'justNow') return w.changedJustNow;
  if (ago.kind === 'on')
    return filled(w.changedOn, { date: new Date(ago.iso).toLocaleDateString(language) });
  const text = { minutes: w.changedMinutes, hours: w.changedHours, days: w.changedDays }[ago.kind];
  return filled(text, { count: String(ago.count) });
}

/**
 * The workshop: whether the server has AI, which the workshop's assistant
 * needs, then the person's drafts, as the web's workshop page lists them.
 */
export function WorkshopScreen({ navigation, tools }: Screen<'Workshop'>) {
  const parts = useParts();
  const w = tools.words.workshop;
  const status = useQuery(aiStatusOptions(tools));
  return (
    <ScrollView contentContainerStyle={parts.screen} testID="workshop">
      {/* What the server last said: a refresh that fails meanwhile, as offline, takes nothing away. */}
      {!status.data && status.error ? (
        <Problem>{w.aiFailed}</Problem>
      ) : !status.data ? (
        <ActivityIndicator />
      ) : !status.data.enabled ? (
        <Line muted>{w.aiOff}</Line>
      ) : (
        <>
          <Line>{w.intro}</Line>
          <DraftsList
            tools={tools}
            open={(draft) =>
              navigation.navigate('WorkshopDraft', { draftId: draft.id, name: draft.name })
            }
          />
        </>
      )}
    </ScrollView>
  );
}

/**
 * The person's drafts, each with how long ago it changed, **Open** and
 * **Delete**, under **New plugin**, as the web's `DraftsList`. With 10
 * drafts already, a new one asks first whether to delete the one changed
 * longest ago, which the server deletes with the new one made.
 */
function DraftsList({ tools, open }: { tools: PagesTools; open: (draft: DraftSummary) => void }) {
  const parts = useParts();
  const queries = useQueryClient();
  const language = useShownLanguage();
  const { words } = tools;
  const w = words.workshop;
  const drafts = useQuery(draftsOptions(tools));
  const [confirm, ask] = useConfirm(words);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** Make a draft from `from` and open it, asking first at the limit. */
  const start = async (from: DraftStart) => {
    setError(null);
    setBusy(true);
    try {
      const listed = await queries.fetchQuery({ ...draftsOptions(tools), staleTime: 0 });
      const oldest = draftToReplace(listed);
      if (
        oldest &&
        !(await ask(
          w.draftsFullTitle,
          filled(w.draftsFullNote, {
            count: String(pluginDraftRoutes.MAX_DRAFTS),
            name: named(oldest.name),
          }),
          w.draftsDeleteAndStart,
          w.draftsCancel,
        ))
      )
        return;
      const draft = await signedIn(tools, () => startDraft(tools.ctx.api, from, oldest?.id));
      if (mounted.current) open(draft);
    } catch (failure) {
      if (mounted.current) setError(workshopMessage(words, failure));
    } finally {
      if (mounted.current) setBusy(false);
      await queries.invalidateQueries({ queryKey: DRAFTS_KEY });
    }
  };

  const remove = async (draft: DraftSummary) => {
    setError(null);
    const agreed = await ask(
      w.draftsDeleteTitle,
      filled(w.draftsDeleteNote, { name: named(draft.name) }),
      w.draftsDelete,
      w.draftsCancel,
    );
    if (!agreed) return;
    setBusy(true);
    try {
      await signedIn(tools, () =>
        tools.ctx.api.call(pluginDraftRoutes.deleteDraft, { params: { draftId: draft.id } }),
      );
      // Gone from the list at once, so it can't be opened while the list reloads.
      queries.setQueryData<DraftSummary[]>(DRAFTS_KEY, (was) =>
        was?.filter((one) => one.id !== draft.id),
      );
    } catch (failure) {
      if (mounted.current) setError(workshopMessage(words, failure));
    } finally {
      if (mounted.current) setBusy(false);
      await queries.invalidateQueries({ queryKey: DRAFTS_KEY });
    }
  };

  return (
    <View style={parts.stack} testID="workshop-drafts">
      <View style={parts.buttons}>
        <View style={styles.grow}>
          <Heading>{w.draftsTitle}</Heading>
        </View>
        <SmallButton
          testID="workshop-new"
          label={w.draftsNew}
          disabled={busy}
          onPress={() => void start({})}
        />
      </View>
      {drafts.error ? <Problem>{workshopMessage(words, drafts.error)}</Problem> : null}
      {error ? <Problem>{error}</Problem> : null}
      {drafts.data?.length === 0 && <Line muted>{w.draftsNone}</Line>}
      {drafts.data?.map((draft) => (
        <View key={draft.id} style={parts.row} testID={`workshop-draft-${draft.id}`}>
          <View style={styles.grow}>
            <Line bold>{named(draft.name)}</Line>
            <Line muted>{changedText(w, draft.updatedAt, language)}</Line>
          </View>
          <SmallButton
            testID={`workshop-open-${draft.id}`}
            label={w.draftsOpen}
            disabled={busy}
            onPress={() => open(draft)}
          />
          <SmallButton
            testID={`workshop-delete-${draft.id}`}
            label={w.draftsDelete}
            warn
            disabled={busy}
            onPress={() => void remove(draft)}
          />
        </View>
      ))}
      {confirm}
    </View>
  );
}

/** The workshop's state as it changes, or null until it opens. */
function useWorkshop(phone: PhoneWorkshop | null): WorkshopState | null {
  const workshop = phone?.workshop;
  return useSyncExternalStore(
    (listener) => workshop?.subscribe(listener) ?? (() => {}),
    () => workshop?.state() ?? null,
  );
}

/**
 * A draft open in the workshop, as the web's preview beside its
 * conversation: which version runs, what its last build said, the sample
 * pages with the plugin running in them, every version, and the draft's
 * files. Open while the screen is: leaving it ends the workshop, as
 * ending the web's does. The draft stays on the server.
 */
export function WorkshopDraftScreen({ route, navigation, tools }: Screen<'WorkshopDraft'>) {
  const parts = useParts();
  const queries = useQueryClient();
  const { draftId, sharedBy = null } = route.params;
  const { words } = tools;
  const w = words.workshop;
  const [phone, setPhone] = useState<PhoneWorkshop | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [confirm, ask] = useConfirm(words, 600);
  const asking = useRef(ask);
  asking.current = ask;

  useEffect(() => {
    let gone = false;
    let opened: PhoneWorkshop | null = null;
    void openPhoneWorkshop({
      api: tools.ctx.api,
      draftId,
      sharedBy,
      words: w,
      errorMessage: (error) => {
        // The draft read as it opens: the server saying the session ended signs the phone out.
        if (ended(error)) tools.signedOut();
        return workshopMessage(words, error);
      },
      runtime: pluginFrameText,
      askTrash: (request, signal) => {
        const t = words.pluginTrash;
        const one = request.pages.length === 1;
        const count = String(request.pages.length);
        const list = request.pages
          .map(({ title }) => `• ${named(title?.trim() ? title : words.pages.untitled)}`)
          .join('\n');
        if (signal.aborted) return Promise.resolve(false);
        return asking.current(
          filled(one ? t.titleOne : t.titleMany, { count }),
          `${filled(one ? t.asksOne : t.asksMany, { name: named(request.plugin), count })}\n\n${list}`,
          t.move,
          one ? t.keepOne : t.keepMany,
        );
      },
    }).then(
      (made) => {
        if (gone) return made.end();
        opened = made;
        setPhone(made);
      },
      (error: unknown) => {
        if (!gone) setFailed(workshopMessage(words, error));
      },
    );
    return () => {
      gone = true;
      opened?.end();
    };
    // One workshop for the screen's draft: the words it says are the language's at opening.
  }, [tools.ctx.api, draftId, sharedBy]);

  const state = useWorkshop(phone);
  const name = state?.draft?.name ?? route.params.name;
  useEffect(() => {
    navigation.setOptions({ title: named(name) });
  }, [navigation, name]);
  // The drafts list follows its saves, as the web's does.
  const changedAt = state?.draft?.updatedAt;
  useEffect(() => {
    if (changedAt) void queries.invalidateQueries({ queryKey: DRAFTS_KEY });
  }, [queries, changedAt, name]);

  if (failed) {
    return (
      <View style={parts.screen}>
        <Problem>{failed}</Problem>
      </View>
    );
  }
  if (!phone || !state) return <ActivityIndicator style={styles.loading} />;
  const { workshop } = phone;
  return (
    <>
      <WorkshopBuilder queue={phone.builds} />
      <ScrollView contentContainerStyle={parts.screen} testID="workshop-draft">
        <PreviewStatus w={w} workshop={workshop} state={state} />
        {state.running && (
          <>
            <Problems w={w} workshop={workshop} state={state} />
            <Samples tools={tools} phone={phone} />
          </>
        )}
        <Versions tools={tools} workshop={workshop} state={state} />
        <Files w={w} state={state} />
      </ScrollView>
      {confirm}
    </>
  );
}

const levelText = (w: WorkshopText, level: string) =>
  level === 'theme' ? w.levelTheme : level === 'script' ? w.levelScript : w.levelApp;

/** Which version runs, whether the last build failed, and what it said, as the web's `Status`. */
function PreviewStatus({
  w,
  workshop,
  state,
}: {
  w: WorkshopText;
  workshop: WorkshopModel;
  state: WorkshopState;
}) {
  const parts = useParts();
  const { phase, failure, problem, opening, versions, running, building } = state;
  const latest = versions.at(-1);
  const newest = versions.findLast((version) => version.plugin !== null);
  const plugin = running?.plugin;
  if (phase === 'failed') return <Problem>{failure ?? w.notStarted}</Problem>;
  return (
    <View style={parts.stack} testID="workshop-status">
      {plugin ? (
        <>
          <View style={parts.buttons}>
            <Status testID="workshop-previewing">
              {filled(w.previewing, { version: String(running.version) })}
            </Status>
            <SmallButton
              testID="workshop-unload"
              label={w.unload}
              onPress={() => void workshop.unload()}
            />
          </View>
          <Line>
            <Text style={parts.bold}>{named(plugin.manifest.name)}</Text> {plugin.manifest.version}{' '}
            · {levelText(w, plugin.level)}
          </Line>
          {workshop.sharedBy !== null && (
            <Line muted>{filled(w.onlyOwner, { name: named(workshop.sharedBy) })}</Line>
          )}
        </>
      ) : (
        <Line muted>
          {opening ? w.opening : versions.length === 0 ? w.nothingBuilt : w.nothing}
        </Line>
      )}
      {building && <Line muted>{w.building}</Line>}
      {problem ? <Problem>{problem}</Problem> : null}
      {latest && !latest.plugin && !latest.history && (
        <Note>
          {filled(w.notBuilt, { version: String(latest.version) })}
          {running && running.version < latest.version
            ? ` ${filled(running.version === newest?.version ? w.stillShowsLast : w.stillShows, {
                version: String(running.version),
              })}`
            : ''}
          {latest.diagnostics.length > 0 ? `\n\n${diagnosticsText(w, latest)}` : ''}
        </Note>
      )}
    </View>
  );
}

/** What a build said, a line each, as the web lists it. */
function diagnosticsText(w: WorkshopText, version: Version) {
  return version.diagnostics
    .map(
      (each) =>
        `${each.severity === 'warning' ? `${w.warning} ` : ''}${
          each.file
            ? `${each.file}${each.line === null ? '' : `:${each.line}:${each.column ?? 1}`} `
            : ''
        }${each.message}`,
    )
    .join('\n');
}

/** Whether its app code may run, and what went wrong as it ran, as the web's `Problems`. */
function Problems({
  w,
  workshop,
  state,
}: {
  w: WorkshopText;
  workshop: WorkshopModel;
  state: WorkshopState;
}) {
  const parts = useParts();
  const own = useStyles();
  const plugin = state.running?.plugin;
  if (!plugin) return null;
  return (
    <>
      {plugin.manifest.ui && !state.appCode && <Note>{w.appCode}</Note>}
      {plugin.manifest.ui && !state.appCode && (
        <View style={parts.buttons}>
          <Button
            testID="workshop-run-app-code"
            label={w.runAppCode}
            onPress={() => void workshop.allowAppCode(true)}
          />
        </View>
      )}
      {plugin.manifest.ui && state.appCode && (
        <View style={parts.buttons}>
          <View style={styles.grow}>
            <Line muted>{w.appCodeRuns}</Line>
          </View>
          <SmallButton
            testID="workshop-stop-app-code"
            label={w.stopAppCode}
            onPress={() => void workshop.allowAppCode(false)}
          />
        </View>
      )}
      {state.errors.map((error, index) => (
        <Text key={index} style={[parts.mono, own.problem]}>
          {error}
        </Text>
      ))}
    </>
  );
}

/** The sample pages, each to show with the plugin running in it, and **New sample**. */
function Samples({ tools, phone }: { tools: PagesTools; phone: PhoneWorkshop }) {
  const parts = useParts();
  const w = tools.words.workshop;
  const { workshop } = phone;
  const samples = useSyncExternalStore(workshop.samples.subscribe, workshop.samples.get);
  const [selected, setSelected] = useState<string | null>(null);
  const sample = samples.find((page) => page.pageId === selected) ?? samples[0] ?? null;
  return (
    <View style={parts.stack} testID="workshop-samples">
      <Heading>{w.samples}</Heading>
      <View style={parts.buttons}>
        {samples.map((page) => (
          <SmallButton
            key={page.pageId}
            testID={`workshop-sample-${page.pageId}`}
            label={`${page === sample ? '● ' : ''}${named(page.title)}`}
            onPress={() => setSelected(page.pageId)}
          />
        ))}
        <SmallButton
          testID="workshop-new-sample"
          label={w.newSample}
          onPress={() =>
            setSelected(workshop.samples.put({ title: w.sampleTitle, markdown: '' }).pageId)
          }
        />
      </View>
      {sample ? (
        <>
          <Line muted>
            {sample.copyOf ? filled(w.copyOf, { title: named(sample.copyOf) }) : w.sample}
          </Line>
          <SamplePreview
            tools={tools}
            plugins={phone.plugins}
            sample={sample}
            onOpen={setSelected}
            onLeft={(pageId) => {
              if (pageId === sample.pageId) setSelected(null);
            }}
          />
        </>
      ) : (
        <Line muted>{w.noSamples}</Line>
      )}
    </View>
  );
}

/**
 * Every build, newest first, as the web's `Versions`: each that built can
 * be previewed again, by the hash the person sees. One kept from before
 * whose build isn't kept is history only.
 */
function Versions({
  tools,
  workshop,
  state,
}: {
  tools: PagesTools;
  workshop: WorkshopModel;
  state: WorkshopState;
}) {
  const parts = useParts();
  const w = tools.words.workshop;
  const [problem, setProblem] = useState<string | null>(null);
  const { versions, running } = state;
  if (versions.length === 0) return null;
  return (
    <View style={parts.stack} testID="workshop-versions">
      <Heading>{w.versions}</Heading>
      {problem ? <Problem>{problem}</Problem> : null}
      {[...versions].reverse().map((version) => (
        <View
          key={version.version}
          style={[parts.note, styles.version]}
          testID={`workshop-version-${version.version}`}
          accessibilityLabel={filled(w.version, { version: String(version.version) })}
        >
          <View style={parts.buttons}>
            <Text style={[parts.line, parts.bold]}>v{version.version}</Text>
            <View style={styles.grow}>
              <Line>
                {version.plugin
                  ? `${named(version.plugin.manifest.name)} ${version.plugin.manifest.version}`
                  : version.history
                    ? `${named(version.history.name)} ${version.history.version} · ${w.notKept}`
                    : w.didNotBuild}
                {running?.version === version.version ? ` · ${w.inPreview}` : ''}
              </Line>
            </View>
            {version.plugin && running?.version !== version.version && (
              <SmallButton
                testID={`workshop-preview-${version.version}`}
                label={w.preview}
                onPress={() => {
                  setProblem(null);
                  workshop.load(version.version).catch((error: unknown) => {
                    setProblem(workshopMessage(tools.words, error));
                  });
                }}
              />
            )}
          </View>
          {version.hash && (
            <Text style={parts.small} selectable>
              {filled(w.hash, { hash: version.hash })}
            </Text>
          )}
          {(version.plugin || version.history) && version.diagnostics.length > 0 ? (
            <Text style={parts.mono}>{diagnosticsText(w, version)}</Text>
          ) : null}
        </View>
      ))}
    </View>
  );
}

/** The draft's files as saved, each to read, as the web's `Files`. */
function Files({ w, state }: { w: WorkshopText; state: WorkshopState }) {
  const parts = useParts();
  const [path, setPath] = useState<string | null>(null);
  const paths = useMemo(
    () => [...state.files.keys(), ...state.binary.keys()].sort(),
    [state.files, state.binary],
  );
  if (state.phase !== 'ready' || paths.length === 0) return null;
  const text = path === null ? undefined : state.files.get(path);
  const bytes = path === null ? undefined : state.binary.get(path);
  return (
    <View style={parts.stack} testID="workshop-files">
      <Heading>{w.files}</Heading>
      <View style={parts.buttons}>
        {paths.map((file) => (
          <SmallButton
            key={file}
            testID={`workshop-file-${file}`}
            label={`${path === file ? '● ' : ''}${file}`}
            onPress={() => setPath(path === file ? null : file)}
          />
        ))}
      </View>
      {path && text !== undefined && (
        // Both ways, within the screen's own scrolling, as the web's `overflow-auto`.
        <ScrollView
          nestedScrollEnabled
          style={[parts.note, styles.code]}
          testID="workshop-file-text"
        >
          <ScrollView horizontal nestedScrollEnabled>
            <Text style={parts.mono} selectable>
              {text}
            </Text>
          </ScrollView>
        </ScrollView>
      )}
      {path && bytes !== undefined && (
        <Line muted>
          {filled(w.binaryFile, {
            size: sizeText(bytes.length),
            path: path.slice('public/'.length),
          })}
        </Line>
      )}
    </View>
  );
}

/** A size in bytes as a person reads it. */
function sizeText(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10 * 1024 ? 1 : 0)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

const useStyles = themed((colors) => ({
  problem: { color: colors.problem },
}));

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  loading: { marginTop: space.large },
  version: { gap: space.small },
  code: { maxHeight: 420, padding: space.small },
});
