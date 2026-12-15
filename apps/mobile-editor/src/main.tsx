import { showLanguage, useT } from '@/i18n/i18n';
import type { ShownLanguage } from '@/i18n/languages';
import { PageEditor } from '@/page/editor/page-editor';
import {
  lineBreakOf,
  type AttachmentAssist,
  type EditorSurfaceHandle,
  type LinkAssist,
} from '@/page/editor/surface';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import '@wikistow/ui/styles.css';
import './keyboard.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  imageUrl,
  listen,
  send,
  upload,
  type IndexOpening,
  type Opening,
  type ToEditor,
} from './bridge';
import { EditorQueryTable, editorOtherPages, indexOf } from './query-table';
import { ATTACHMENT_SCHEME } from '@/page/attachments';
import type { AttachmentRef } from '@wikistow/client';
import { followKeyboard } from './keyboard';
import { LinkChooser } from '@/page/editor/link-chooser';
import { FindBar, PageFind, PageFindContext } from '@/page/find/find-bar';
import { candidatesFor } from '@/page/editor/link-model';
import { MergeView } from '@/page/merge/merge-view';
import type { Theirs } from '@/page/merge/merge-model';
import { pageMerge } from '@wikistow/client';
import { applyChange } from '@wikistow/client/live';
import { EditorLive } from './live';
import { PendingWork } from '@/page/editor/pending-work';

/** Whether two lists name the same files, in the same order. */
const sameFiles = (a: readonly AttachmentRef[], b: readonly AttachmentRef[]) =>
  a.length === b.length && a.every((ref, i) => ref.id === b[i]!.id);

/** A file's link in the page, an image shown where it is (as the web's `attachmentLink`). */
function attachmentLink(ref: AttachmentRef) {
  const text = ref.name.replace(/[[\]\\]/g, '\\$&');
  return `${ref.mediaType.startsWith('image/') ? '!' : ''}[${text}](${ATTACHMENT_SCHEME}${ref.id})`;
}

/** What links may name, and the table the next save starts from (`Opening`). */
type Linking = Pick<Opening, 'pages' | 'targets' | 'table' | 'canCreate'>;

function Editor({
  opening,
  onLinks,
  indexed,
}: {
  opening: Opening;
  /** Shows a change to what links may name before the app says it, as a pick. */
  onLinks: (change: (now: Linking) => Linking) => void;
  /** The space's pages as the phone's index holds them, null until the app sends them, or why not. */
  indexed: IndexOpening | 'failed' | null;
}) {
  // As opened, then as the app says after a page is made, a link picked or a save.
  const linking = opening;
  const { t } = useT('editor');
  const [choosing, setChoosing] = useState<{ key: string; target: string } | null>(null);
  // Whether a merge is opening or shown: the editor then takes no files, makes
  // no page and opens no chooser, as the merge saves only over the text and
  // files it was made from, and a chooser would sit over it.
  const merged = useRef(false);
  // Not while held: the chooser is outside what holding makes inert, and a
  // pick then would come after the text leaving saves was read.
  useEffect(
    () =>
      listen((message) => {
        if (message.type === 'hold' && message.on) setChoosing(null);
      }),
    [],
  );
  const targets = useMemo(
    () => (linking.targets ? new Set(linking.targets) : null),
    [linking.targets],
  );
  const table = useMemo(() => new Map(linking.table), [linking.table]);
  // Said to the app, which saves it with the next draft; shown here at once.
  const pick = useCallback(
    (key: string, pageId: string) => {
      if (!targets?.has(pageId)) return;
      send({ type: 'pick', key, pageId });
      onLinks((now) => ({
        ...now,
        table: [...now.table.filter(([each]) => each !== key), [key, pageId]],
      }));
    },
    [targets, onLinks],
  );
  const links = useMemo<LinkAssist>(
    () => ({
      pages: linking.pages,
      targets: () => targets,
      selfId: opening.page.pageId,
      table,
      headings: async () => [],
      ownHeadings: async () => [],
      // Made by the app, which then says what links may name.
      create: opening.canCreate
        ? (title) => {
            if (!merged.current) send({ type: 'create', title });
          }
        : null,
      pick,
      choose: (link) => {
        if (!merged.current) setChoosing(link);
      },
    }),
    [opening, linking.pages, targets, table, pick],
  );
  // Query tables and references to other pages, from the index the app sent.
  const { spaceId, pageId } = opening.page;
  const opened = indexed === 'failed' ? null : indexed;
  const index = useMemo(() => (opened ? indexOf(spaceId, opened) : null), [spaceId, opened]);
  const others = useMemo(
    () => editorOtherPages(index, { spaceId, selfId: pageId, pages: linking.pages, links: table }),
    [index, spaceId, pageId, linking.pages, table],
  );
  const folders = opened?.folders ?? null;
  const failed = indexed === 'failed';
  const queryTable = useCallback(
    (source: string) => (
      <EditorQueryTable
        source={source}
        index={index}
        failed={failed}
        folders={folders}
        scope={{ spaceId, pages: linking.pages, editor: true }}
      />
    ),
    [index, failed, folders, spaceId, linking.pages],
  );
  const surface = useRef<EditorSurfaceHandle | null>(null);
  // Long pastes and drops the visual editor is still checking, which change
  // the text only once done: a settled read waits for them (`read`).
  const [checking] = useState(() => new PendingWork());
  // Whether the editor said an edit since its text was last read settled,
  // as going on outside a session reads it.
  const editedSinceRead = useRef(false);
  // The editor's text said to the app; once the session's copy is closed,
  // marked so (`ended`): newer than anything the copy held.
  // Anything said counts as an edit since the settled read: a file's link
  // put in at the end too, which a hand-over's text then never puts over.
  const say = (markdown: string) => {
    editedSinceRead.current = true;
    send({ type: 'changed', markdown, ...(live?.copy.closed && { ended: true }) });
  };
  // The live session the app joined, while the editor takes part in it.
  const [live] = useState(() => (opening.live ? new EditorLive(opening.live) : null));
  const [inSession, setInSession] = useState(live !== null);
  // The page's files, with those added here since it opened, and in a
  // session those anyone added, as its document lists them.
  const [files, setFiles] = useState<AttachmentRef[]>(opening.attachments);
  // The files the draft lists outside the session, exactly, as the app says
  // them once a session is over: a file added here since comes after, as it lands.
  const withFiles = (listed: readonly AttachmentRef[]) =>
    setFiles((now) => (sameFiles(now, listed) ? now : [...listed]));
  // A change in the session's document that the editors may not show at
  // once (someone else's, a file's link put at the end): the parts they
  // don't bind to (the frontmatter, as Properties holds it), and the body
  // where it differs, shown as the document has them, as the web's session
  // shows them (`#fromDocument`).
  const fromDocument = useCallback(() => {
    if (!live || live.copy.closed) return;
    const handle = surface.current;
    const shown = handle?.parts?.();
    const parts = live.parts();
    if (handle?.replaceParts && shown) {
      if (shown.frontmatter !== parts.frontmatter || shown.body !== parts.body) {
        handle.replaceParts(parts);
      }
    }
    // In the session, exactly the files the document lists: one someone
    // took out is gone, and one added here is there once.
    const listed = live.attachments();
    setFiles((now) => (sameFiles(now, listed) ? now : listed));
  }, [live]);
  useEffect(() => {
    // Heard before what came while it opened is taken in, and once after.
    const unheard = live?.onRemote(fromDocument);
    const take = (message: ToEditor) => {
      if (message.type === 'replace') {
        // The draft to go on from, once the session is over: not said back,
        // with the files it lists, as a head someone else saved may add.
        if (message.attachments) withFiles(message.attachments);
        const handle = surface.current;
        if (!handle) return;
        // Only over the text it was decided on: anything else the editor
        // holds now is the person's, said as an edit and kept, never put over.
        const now = handle.read();
        if (message.from !== undefined && editedSinceRead.current && now !== message.from) {
          say(now);
          return;
        }
        handle.replace(message.markdown);
        return;
      }
      // The files the draft gone on from lists, once the session is over, as the text may not change.
      if (message.type === 'files') return withFiles(message.attachments);
      if (!live) return;
      if (message.type === 'liveUpdate' || message.type === 'liveChange') live.take(message);
      else if (message.type === 'livePeople') live.people(message.people);
      else if (message.type === 'liveEnd') {
        live.close();
        setInSession(false);
      }
    };
    const stop = listen(take);
    // What came for it while it opened, in order, then all as it comes.
    for (const message of waitingLive.splice(0)) take(message);
    liveHeard = true;
    // The document as it is now, whatever of it came before this heard it.
    fromDocument();
    return () => {
      liveHeard = false;
      unheard?.();
      stop();
    };
  }, [live, fromDocument]);
  const attachments = useMemo<AttachmentAssist>(
    () => ({ list: files, url: (ref) => imageUrl(ref.id) }),
    [files],
  );
  // Files the person chose or pasted: added through the app, then linked
  // where the editor says, or at the end of the page where it can't. Done,
  // as the editor's told, once every one is added or refused.
  // Files being added now, which a merge waits for.
  const adding = useRef(0);
  const addFiles = (chosen: File[], place: (markdown: string) => boolean) => {
    if (merged.current) {
      for (const file of chosen) send({ type: 'fileRefused', name: file.name });
      return Promise.resolve();
    }
    adding.current += 1;
    return (async () => {
      // Leaving waits until their links are in and said.
      send({ type: 'adding', on: true });
      try {
        await addAll(chosen, place);
      } finally {
        // Said before the bracket closes: the visual editor says its edits
        // a moment later, and the app counts the files added once it closes.
        const handle = surface.current;
        if (handle) say(handle.read());
        send({ type: 'adding', on: false });
        adding.current -= 1;
      }
    })();
  };
  const addAll = async (chosen: File[], place: (markdown: string) => boolean) => {
    const added: AttachmentRef[] = [];
    for (const file of chosen) {
      const ref = await upload(file);
      if (ref) added.push(ref);
    }
    if (added.length === 0) return;
    setFiles((now) => [...now, ...added.filter((ref) => !now.some((held) => held.id === ref.id))]);
    const links = added.map(attachmentLink);
    // One line each where the editor puts them, as the web's: a blank line
    // would split the table or list they go in.
    if (!place(links.join('\n'))) {
      const handle = surface.current;
      const parts = handle?.parts?.();
      if (live && !live.copy.closed && parts) {
        // At the end of the body, as the web's session puts them in a live
        // session (`#append`): into the document, which the editors show.
        const body = [parts.body.trimEnd(), ...links]
          .filter(Boolean)
          .join(lineBreakOf(parts.frontmatter ?? parts.body).repeat(2));
        live.copy.edit((document) => applyChange(document, { texts: { body } }));
        // Shown at once, as the web's `#append`: an editor that shows it only
        // at its next check would undo it with the person's next keystroke.
        fromDocument();
        return;
      }
      // At the end instead, said as an edit: `replace` doesn't say it.
      if (handle) {
        // In the page's own line breaks, as the web's `#append`.
        const text = handle.read();
        const markdown = [text.trimEnd(), ...links]
          .filter(Boolean)
          .join(lineBreakOf(text).repeat(2));
        handle.replace(markdown);
        say(markdown);
      }
    }
  };
  // A merge the app opened, shown over the editor, which stays as it is
  // beneath, until it is saved or cancelled.
  const [merging, setMerging] = useState<{
    merge: pageMerge.Merge;
    who: Theirs;
    attachments: AttachmentRef[];
    /** The text it was made from, which it saves over only as it is. */
    from: string | undefined;
    maxFiles: number;
  } | null>(null);
  // What links may name as the editor shows them: kept as they were while a
  // merge opens or shows, so its completion list doesn't open again over it.
  const lastLinks = useRef(links);
  useEffect(() => {
    if (!merged.current) lastLinks.current = links;
  });
  // The merge, in a modal dialog from the moment it comes until it closes:
  // in the top layer, it leaves everything else out of reach (`inert`), the
  // editor and anything drawn outside it alike, as a link's suggestions are.
  const mergeDialog = useRef<HTMLDialogElement | null>(null);
  const [mergeOpening, setMergeOpening] = useState(false);
  // The editor back in reach, as a merge closes.
  const closeMerge = () => {
    merged.current = false;
    mergeDialog.current?.close();
    setMergeOpening(false);
    setMerging(null);
  };
  const startMerge = useCallback((message: MergeMessage) => {
    const { base, theirs, who, maxFiles } = message;
    // Files still going in would land beneath the merge, which would save over them.
    if (adding.current > 0) {
      send({ type: 'mergeCancelled', why: 'changed' });
      return;
    }
    merged.current = true;
    // From now on the editor takes nothing: no typing, property edit or
    // tap goes in after the merge takes its text. Opened at once, not on
    // the next draw, saying it merges until the merge shows.
    const dialog = mergeDialog.current;
    if (dialog && !dialog.open) dialog.showModal();
    setMergeOpening(true);
    // Nothing chosen for a link meanwhile: its dialog would sit over the merge.
    setChoosing(null);
    // Read afresh, as for `read`: a property's field says its edit once
    // it loses focus, so it does first.
    const blur = () => {
      const focused = document.activeElement;
      if (focused instanceof HTMLElement) focused.blur();
    };
    blur();
    const turn = () => new Promise((resolve) => setTimeout(resolve, 0));
    void (async () => {
      await turn();
      // A long paste still being checked goes in first (`pending`): the
      // merge's save replaces the text, and would lose it. A field it left
      // focused says its edit as it loses focus, again after.
      for (let handle = surface.current; handle?.pending?.(); handle = surface.current) {
        await handle.settled?.();
        blur();
        await turn();
      }
      // The person's own as the editor holds it now: typing went on
      // while the app read the versions.
      const markdown = surface.current?.read();
      const yours = markdown === undefined ? message.yours : { ...message.yours, markdown };
      let merge: pageMerge.Merge;
      try {
        const run = () => pageMerge.mergePayloads(base, yours, theirs);
        // From a base a live session kept, as the web's merge reads one.
        merge = message.kept ? pageMerge.addsOverlap(run) : run();
      } catch {
        closeMerge();
        send({ type: 'mergeCancelled', why: 'failed' });
        return;
      }
      setMergeOpening(false);
      setMerging({
        merge,
        who,
        attachments: [...yours.attachments, ...theirs.attachments],
        from: markdown,
        maxFiles,
      });
    })();
  }, []);
  useEffect(() => {
    // One that came before the editor listened, as while its words loaded.
    const early = takeEarlyMerge();
    if (early) startMerge(early);
    return listen((message) => {
      if (message.type === 'merge') startMerge(message);
      // Held while leaving saves: the dialog, in the top layer, isn't
      // within what holding makes inert, so it is held too.
      else if (message.type === 'hold' && mergeDialog.current) {
        mergeDialog.current.inert = message.on;
      }
    });
  }, [startMerge]);
  // Read afresh: the visual editor says an edit only once it is checked,
  // and a property's field once it loses focus, so it does first. Settled
  // (`settle`), a long paste still being checked goes in first too.
  useEffect(
    () =>
      listen((message) => {
        if (message.type !== 'read') return;
        const focused = document.activeElement;
        if (focused instanceof HTMLElement) focused.blur();
        void (message.settle ? checking.settled() : Promise.resolve()).then(() =>
          setTimeout(() => {
            const markdown = surface.current?.read() ?? opening.markdown;
            if (message.settle) editedSinceRead.current = false;
            send({ type: 'text', id: message.id, markdown });
          }, 0),
        );
      }),
    [opening, checking],
  );
  // Find on page, with replace, over the editor, as the web's page has it:
  // the editor shown is what it searches (`useFindTarget`), and the app's
  // Find button opens it.
  const [find] = useState(() => new PageFind());
  useEffect(
    () =>
      listen((message) => {
        if (message.type === 'find') find.open();
      }),
    [find],
  );
  return (
    <PageFindContext value={find}>
      <dialog
        ref={mergeDialog}
        aria-label={t('draft.merge')}
        className="bg-background text-foreground"
        style={{
          margin: 0,
          padding: 16,
          border: 'none',
          width: '100%',
          height: '100%',
          maxWidth: 'none',
          maxHeight: 'none',
          overflowY: 'auto',
        }}
        // Not closed by a key or a tap outside it: only Cancel or Save closes
        // it. One closed otherwise all the same, as a browser may after
        // repeated Escape, opens again while the merge is the person's.
        {...{ closedby: 'none' }}
        onCancel={(event) => event.preventDefault()}
        onClose={() => {
          const dialog = mergeDialog.current;
          if (merged.current && dialog && !dialog.open) dialog.showModal();
        }}
      >
        {!merging && mergeOpening && (
          <p className="text-sm text-muted-foreground">{t('draft.merging')}</p>
        )}
        {merging && (
          <MergeView
            merge={merging.merge}
            theirs={merging.who}
            pictures={{ url: (ref) => imageUrl(ref.id), attachments: merging.attachments }}
            onCancel={() => {
              closeMerge();
              send({ type: 'mergeCancelled', why: null });
            }}
            onSave={(payload) => {
              // Refused, the merge stays as the person left it, what they
              // typed at a place included, to copy before they cancel: the
              // app says why. Something went into the editor beneath it
              // since, as a paste checked late, which saving would lose.
              // Work still under way in it, as a paste being checked, would
              // go in after the merge replaced the text, and be lost.
              if (surface.current?.pending?.() || surface.current?.read() !== merging.from) {
                send({ type: 'mergeRefused', why: 'changed' });
                return;
              }
              // Both versions' files together may be more than one may list,
              // and the phone can't take a file out: it can't be saved here.
              if (payload.attachments.length > merging.maxFiles) {
                send({ type: 'mergeRefused', why: 'tooMany' });
                return;
              }
              closeMerge();
              // Shown at once, as the web's: the app saves it on top of theirs.
              setFiles(payload.attachments);
              surface.current?.replace(payload.markdown);
              send({ type: 'merged', payload });
            }}
          />
        )}
      </dialog>
      {/* Out of reach while merging, as the web hides it: kept as it is beneath. */}
      <div style={{ display: merging ? 'none' : 'contents' }}>
        <FindBar find={find} />
        <PageEditor
          ref={surface}
          initial={opening.markdown}
          onWork={(work) => checking.add(work)}
          onChange={(markdown) => {
            // In the session, into its document first, as the web's session puts it.
            if (live && inSession) live.edited(markdown, surface.current?.parts?.());
            say(markdown);
          }}
          live={inSession ? live?.source : null}
          page={opening.page as Parameters<typeof PageEditor>[0]['page']}
          status={null}
          links={mergeOpening || merging ? lastLinks.current : links}
          attachments={attachments}
          onFiles={addFiles}
          otherPages={others}
          queryTable={queryTable}
        />
        {/* Which page an ambiguous link means, as the web's editor asks. */}
        <LinkChooser
          link={choosing}
          candidates={
            choosing
              ? candidatesFor(choosing.target, {
                  pages: linking.pages ?? [],
                  selfId: opening.page.pageId,
                })
              : []
          }
          chosen={choosing ? (table.get(choosing.key) ?? null) : null}
          allowed={targets}
          onPick={(pageId) => {
            if (choosing) pick(choosing.key, pageId);
            setChoosing(null);
          }}
          onOpenChange={(open) => {
            if (!open) setChoosing(null);
          }}
        />
      </div>
    </PageFindContext>
  );
}

type MergeMessage = Extract<ToEditor, { type: 'merge' }>;

// A merge the app asked for before the editor listened, as while its words
// load: the editor takes it as it starts listening.
let earlyMerge: MergeMessage | null = null;
let mergesTaken = false;
listen((message) => {
  if (message.type === 'merge' && !mergesTaken) earlyMerge = message;
});
function takeEarlyMerge(): MergeMessage | null {
  mergesTaken = true;
  const early = earlyMerge;
  earlyMerge = null;
  return early;
}

// What the app says for the editor before it is there to hear it, as while
// its words load: a live session's changes, who's editing, its end, and the
// text to go on from. The editor takes them in order once it listens.
const LIVE_TYPES = new Set([
  'liveUpdate',
  'liveChange',
  'livePeople',
  'liveEnd',
  'replace',
  'files',
]);
const waitingLive: ToEditor[] = [];
let liveHeard = false;

function Root() {
  const [opening, setOpening] = useState<Opening | null>(null);
  const [indexed, setIndexed] = useState<IndexOpening | 'failed' | null>(null);
  // What the app said of links before the editor opened, as it does when a
  // page made meanwhile lands while the words load: taken in when it opens.
  const early = useRef<Linking | null>(null);
  const onLinks = useCallback(
    (change: (now: Linking) => Linking) =>
      setOpening((now) => (now ? { ...now, ...change(now) } : now)),
    [],
  );
  useEffect(
    () =>
      listen((message) => {
        // Over: nothing typed until the app has gone on outside the
        // session and lets go (`hold`), as it holds the editor then.
        if (message.type === 'liveEnd') document.body.inert = true;
        if (LIVE_TYPES.has(message.type)) {
          if (!liveHeard) waitingLive.push(message);
          return;
        }
        if (message.type === 'links') {
          const { pages, targets, table, canCreate } = message;
          early.current = { pages, targets, table, canCreate };
          onLinks(() => ({ pages, targets, table, canCreate }));
          return;
        }
        if (message.type === 'index') {
          // A build that failed takes the index's place, as it does in the
          // app's Search and reader: nothing listed from what may no longer
          // be allowed.
          setIndexed(message.index ?? (message.failed ? 'failed' : null));
          return;
        }
        if (message.type === 'hold') {
          // Nothing typed meanwhile, which saving what was said would leave out:
          // the whole page, the find bar's Replace too, which isn't in `#root`.
          document.body.inert = message.on;
          return;
        }
        if (message.type !== 'open') return;
        // In the app's language, once its words have loaded.
        void showLanguage(message.opening.language as ShownLanguage).finally(() =>
          setOpening({ ...message.opening, ...early.current }),
        );
      }),
    [onLinks],
  );
  useEffect(() => send({ type: 'ready' }), []);
  return opening ? (
    <Editor key={opening.page.pageId} opening={opening} onLinks={onLinks} indexed={indexed} />
  ) : null;
}

// A link in the draft, or one the editor draws (a tag's search, a page in a
// property), goes nowhere: the editor is the only page here, and the app
// opens nothing for it. Stopped before the WebView is asked.
document.addEventListener(
  'click',
  (event) => {
    if (event.target instanceof Element && event.target.closest('a[href]')) {
      event.preventDefault();
    }
  },
  true,
);
window.open = () => null;

// The format toolbar rides the keyboard while typing (`keyboard.css`).
followKeyboard();

// The UI's links are the router's (`Link`), as in the web app: here a
// router of its own, in memory, whose one route is the editor.
const router = createRouter({
  routeTree: createRootRoute({ component: Root }),
  history: createMemoryHistory({ initialEntries: ['/'] }),
});

const root = document.getElementById('root');
if (!root) throw new Error('missing #root');
// What the UI's drawing keeps as queries, as the web app's: a diagram drawn
// (`page/diagram.tsx`), kept while the editor is open. Nothing here asks
// the server, so nothing is tried again.
const queries = new QueryClient({
  defaultOptions: { queries: { retry: false, networkMode: 'always' } },
});

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queries}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
