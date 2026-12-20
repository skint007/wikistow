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
import type { Version, WorkshopModel, WorkshopState } from '@wikistow/client/workshop';
import { agoOf } from '@wikistow/client/workshop-drafts';
import { pluginDraftRoutes } from '@wikistow/contracts';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { named } from '../sharing';
import { space, themed } from '../theme';
import { filled, useShownLanguage } from '../words';
import { openPhoneWorkshop, type PhoneWorkshop, type WorkshopText } from '../workshop';
import { aiStatusOptions } from './AssistantScreen';
import { pluginFrameText } from './page-plugins';
import type { PagesTools } from './PagesTab';
import { Button, Problem } from './parts';
import { SamplePreview } from './SamplePreview';
import { Heading, Line, Note, SmallButton, Status, useStyles as useParts } from './sharing-parts';
import { useConfirm } from './WaitingChanges';
import { openWorkshops } from './WorkshopChatScreen';
import { aiSessionOpener } from '../assistant';
import { workshopReference } from './workshop-parts';
import { afresh, DRAFTS_KEY, ended, signedIn, workshopMessage } from './workshop-parts';
import { ProposalsList, Propose, Publish, SharedDraftsList, useStartDraft } from './WorkshopPeople';
import type { YouParams } from './YouTab';

type Screen<R extends keyof YouParams> = NativeStackScreenProps<YouParams, R> & {
  tools: PagesTools;
};

type DraftSummary = pluginDraftRoutes.DraftSummary;

/** The space the samples are in, as the client names it (`SAMPLE_SPACE`). */
const SAMPLE_SPACE = 'workshop-samples';

const draftsOptions = (tools: PagesTools) => ({
  queryKey: DRAFTS_KEY,
  // Read afresh on every screen, as the web reads it on every mount.
  staleTime: 0,
  queryFn: () =>
    signedIn(tools, async () => (await tools.ctx.api.call(pluginDraftRoutes.listDrafts)).drafts),
});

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
          <ProposalsList tools={tools} />
          <DraftsList
            tools={tools}
            open={(draft) =>
              navigation.navigate('WorkshopDraft', { draftId: draft.id, name: draft.name })
            }
            share={(draft) =>
              navigation.navigate('WorkshopShare', { draftId: draft.id, name: draft.name })
            }
          />
          <SharedDraftsList tools={tools} />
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
function DraftsList({
  tools,
  open,
  share,
}: {
  tools: PagesTools;
  open: (draft: DraftSummary) => void;
  share: (draft: DraftSummary) => void;
}) {
  const parts = useParts();
  const queries = useQueryClient();
  const language = useShownLanguage();
  const { words } = tools;
  const w = words.workshop;
  const drafts = useQuery(draftsOptions(tools));
  const [confirm, ask] = useConfirm(words);
  const newDraft = useStartDraft(tools, open);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const busy = removing || newDraft.busy;
  /** Forget what last went wrong, as another action starts. */
  const fresh = () => {
    setError(null);
    newDraft.clear();
  };

  const remove = async (draft: DraftSummary) => {
    fresh();
    const agreed = await ask(
      w.draftsDeleteTitle,
      filled(w.draftsDeleteNote, { name: named(draft.name) }),
      w.draftsDelete,
      w.draftsCancel,
    );
    if (!agreed) return;
    setRemoving(true);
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
      if (mounted.current) setRemoving(false);
      await afresh(queries, DRAFTS_KEY);
    }
  };
  const shown = newDraft.error ?? error;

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
          onPress={() => {
            fresh();
            void newDraft.start({});
          }}
        />
      </View>
      {drafts.error ? <Problem>{workshopMessage(words, drafts.error)}</Problem> : null}
      {shown ? <Problem>{shown}</Problem> : null}
      {drafts.data?.length === 0 && <Line muted>{w.draftsNone}</Line>}
      {drafts.data?.map((draft) => (
        // Its name above its buttons, which wrap: three never squeeze it out of view.
        <View key={draft.id} style={styles.draft} testID={`workshop-draft-${draft.id}`}>
          <Line bold>{named(draft.name)}</Line>
          <Line muted>{changedText(w, draft.updatedAt, language)}</Line>
          <View style={parts.buttons}>
            <SmallButton
              testID={`workshop-share-${draft.id}`}
              label={w.share}
              onPress={() => share(draft)}
            />
            <SmallButton
              testID={`workshop-open-${draft.id}`}
              label={w.draftsOpen}
              disabled={busy}
              onPress={() => {
                fresh();
                open(draft);
              }}
            />
            <SmallButton
              testID={`workshop-delete-${draft.id}`}
              label={w.draftsDelete}
              warn
              disabled={busy}
              onPress={() => void remove(draft)}
            />
          </View>
        </View>
      ))}
      {confirm}
      {newDraft.confirm}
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
  // Counts openings: Clear conversation opens the draft afresh, its files as they are.
  const [opening, setOpening] = useState(0);

  useEffect(() => {
    let gone = false;
    let opened: PhoneWorkshop | null = null;
    setPhone(null);
    const lib = tools.library.assistant;
    const send: typeof fetch = tools.fetch ?? ((url, init) => fetch(url, init));
    void openPhoneWorkshop({
      api: tools.ctx.api,
      openSession: aiSessionOpener(lib, tools.server, send),
      reference: workshopReference,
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
        openWorkshops.set(made.workshop.id, {
          phone: made,
          reopen: () => setOpening((count) => count + 1),
        });
        setPhone(made);
      },
      (error: unknown) => {
        if (!gone) setFailed(workshopMessage(words, error));
      },
    );
    return () => {
      gone = true;
      if (opened) openWorkshops.delete(opened.workshop.id);
      opened?.end();
    };
    // One workshop for the screen's draft: the words it says are the language's at opening.
  }, [tools.ctx.api, draftId, sharedBy, opening]);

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
      <ScrollView contentContainerStyle={parts.screen} testID="workshop-draft">
        <View style={parts.buttons}>
          <Button
            testID="workshop-assistant"
            label={words.assistant.title}
            // Once the draft is open: its tools work only on a draft that is.
            disabled={state.phase !== 'ready'}
            onPress={() => navigation.navigate('WorkshopChat', { workshopId: workshop.id })}
          />
        </View>
        <PreviewStatus tools={tools} workshop={workshop} state={state} />
        <Propose tools={tools} workshop={workshop} state={state} />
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
            {workshop.sharedBy === null && (
              <Publish tools={tools} workshop={workshop} version={running} />
            )}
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
  // A command's `host.app.navigate` opens a sample here, as the web's preview does.
  useEffect(() => phone.plugins.onOpened(setSelected), [phone.plugins]);
  // Where its plugin sees the person: on the sample shown, as the web's preview routes it.
  const shownId = sample?.pageId ?? null;
  useEffect(() => {
    phone.runtime.show(shownId === null ? null : { spaceId: SAMPLE_SPACE, pageId: shownId });
  }, [phone.runtime, shownId]);
  useEffect(() => () => phone.runtime.show(null), [phone.runtime]);
  /** How the last command failed, kept here: it may have taken its sample away. */
  const [failed, setFailed] = useState<string | null>(null);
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
          <Commands tools={tools} phone={phone} pageId={sample.pageId} onFailed={setFailed} />
        </>
      ) : (
        <Line muted>{w.noSamples}</Line>
      )}
      {failed ? <Problem>{failed}</Problem> : null}
    </View>
  );
}

/**
 * The running version's commands, each run on the sample shown, in its
 * draft, as the web's preview's page menu runs them, in the workshop's
 * runtime (#1439): what the sample page shows meanwhile doesn't stop one.
 */
function Commands({
  tools,
  phone,
  pageId,
  onFailed,
}: {
  tools: PagesTools;
  phone: PhoneWorkshop;
  pageId: string;
  /** How one failed, or null as another runs. */
  onFailed: (text: string | null) => void;
}) {
  const parts = useParts();
  const { words } = tools;
  const { runtime, workshop } = phone;
  const commands = useSyncExternalStore(runtime.subscribe, () => runtime.commands());
  if (commands.length === 0) return null;
  return (
    <View style={parts.stack} testID="workshop-commands">
      <Heading>{words.workshopCommands.commands}</Heading>
      <View style={parts.buttons}>
        {commands.map((command) => (
          <SmallButton
            key={`${command.pluginId}:${command.id}`}
            testID={`workshop-command-${command.id}`}
            label={command.title}
            onPress={() => {
              onFailed(null);
              workshop.runCommand(command.id, pageId).catch((error: unknown) => {
                onFailed(
                  filled(words.pluginMenu.commandFailed, {
                    name: named(command.name),
                    title: named(command.title),
                    message: (error instanceof Error && error.message) || words.pluginMenu.itFailed,
                  }),
                );
              });
            }}
          />
        ))}
      </View>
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
  draft: { gap: 4 },
  loading: { marginTop: space.large },
  version: { gap: space.small },
  code: { maxHeight: 420, padding: space.small },
});
