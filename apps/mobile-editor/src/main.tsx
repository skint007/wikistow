import { showLanguage } from '@/i18n/i18n';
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
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { imageUrl, listen, send, upload, type Opening, type ToEditor } from './bridge';
import { ATTACHMENT_SCHEME } from '@/page/attachments';
import type { AttachmentRef } from '@wikistow/client';
import { followKeyboard } from './keyboard';
import { LinkChooser } from '@/page/editor/link-chooser';
import { candidatesFor } from '@/page/editor/link-model';
import { MergeView } from '@/page/merge/merge-view';
import type { Theirs } from '@/page/merge/merge-model';
import { pageMerge } from '@wikistow/client';
import { applyChange } from '@wikistow/client/live';
import { EditorLive } from './live';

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
}: {
  opening: Opening;
  /** Shows a change to what links may name before the app says it, as a pick. */
  onLinks: (change: (now: Linking) => Linking) => void;
}) {
  // As opened, then as the app says after a page is made, a link picked or a save.
  const linking = opening;
  const [choosing, setChoosing] = useState<{ key: string; target: string } | null>(null);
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
      create: opening.canCreate ? (title) => send({ type: 'create', title }) : null,
      pick,
      choose: setChoosing,
    }),
    [opening, linking.pages, targets, table, pick],
  );
  const surface = useRef<EditorSurfaceHandle | null>(null);
  // The live session the app joined, while the editor takes part in it.
  const [live] = useState(() => (opening.live ? new EditorLive(opening.live) : null));
  const [inSession, setInSession] = useState(live !== null);
  useEffect(() => {
    const take = (message: ToEditor) => {
      if (message.type === 'replace') {
        // The draft to go on from, once the session is over: not said back.
        surface.current?.replace(message.markdown);
        return;
      }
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
    return () => {
      liveHeard = false;
      stop();
    };
  }, [live]);
  // Someone else's change in the session: the parts the editors don't bind
  // to (the frontmatter, as Properties holds it) shown as the document has
  // them, as the web's session shows them (`#fromDocument`).
  useEffect(() => {
    if (!live) return;
    return live.onRemote(() => {
      const handle = surface.current;
      const shown = handle?.parts?.();
      const parts = live.parts();
      if (!handle?.replaceParts || !shown) return;
      if (shown.frontmatter !== parts.frontmatter || shown.body !== parts.body) {
        handle.replaceParts(parts);
      }
    });
  }, [live]);
  // The page's files, with those added here since it opened.
  const [files, setFiles] = useState<AttachmentRef[]>(opening.attachments);
  const attachments = useMemo<AttachmentAssist>(
    () => ({ list: files, url: (ref) => imageUrl(ref.id) }),
    [files],
  );
  // Files the person chose or pasted: added through the app, then linked
  // where the editor says, or at the end of the page where it can't. Done,
  // as the editor's told, once every one is added or refused.
  // Files being added now, which a merge waits for, and whether a merge
  // is opening or shown, while the editor takes none: the merge saves only
  // over the text and files it was made from.
  const adding = useRef(0);
  const merged = useRef(false);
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
        if (handle) send({ type: 'changed', markdown: handle.read() });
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
    setFiles((now) => [...now, ...added]);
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
        send({ type: 'changed', markdown });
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
  useEffect(
    () =>
      listen((message) => {
        if (message.type !== 'merge') return;
        const { base, theirs, who, maxFiles } = message;
        // Files still going in would land beneath the merge, which would save over them.
        if (adding.current > 0) {
          send({ type: 'mergeCancelled', why: 'changed' });
          return;
        }
        merged.current = true;
        // Nothing chosen for a link meanwhile: its dialog would sit over the merge.
        setChoosing(null);
        // Read afresh, as for `read`: a property's field says its edit once
        // it loses focus, so it does first.
        const focused = document.activeElement;
        if (focused instanceof HTMLElement) focused.blur();
        setTimeout(() => {
          // The person's own as the editor holds it now: typing went on
          // while the app read the versions.
          const markdown = surface.current?.read();
          const yours = markdown === undefined ? message.yours : { ...message.yours, markdown };
          let merge: pageMerge.Merge;
          try {
            merge = pageMerge.mergePayloads(base, yours, theirs);
          } catch {
            merged.current = false;
            send({ type: 'mergeCancelled', why: 'failed' });
            return;
          }
          setMerging({
            merge,
            who,
            attachments: [...yours.attachments, ...theirs.attachments],
            from: markdown,
            maxFiles,
          });
        }, 0);
      }),
    [],
  );
  // Read afresh: the visual editor says an edit only once it is checked,
  // and a property's field once it loses focus, so it does first.
  useEffect(
    () =>
      listen((message) => {
        if (message.type !== 'read') return;
        const focused = document.activeElement;
        if (focused instanceof HTMLElement) focused.blur();
        setTimeout(() => {
          const markdown = surface.current?.read() ?? opening.markdown;
          send({ type: 'text', id: message.id, markdown });
        }, 0);
      }),
    [opening],
  );
  return (
    <>
      {merging && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-background p-4">
          <MergeView
            merge={merging.merge}
            theirs={merging.who}
            pictures={{ url: (ref) => imageUrl(ref.id), attachments: merging.attachments }}
            onCancel={() => {
              merged.current = false;
              setMerging(null);
              send({ type: 'mergeCancelled', why: null });
            }}
            onSave={(payload) => {
              // Refused, the merge stays as the person left it, what they
              // typed at a place included, to copy before they cancel: the
              // app says why. Something went into the editor beneath it
              // since, as a paste checked late, which saving would lose.
              if (surface.current?.read() !== merging.from) {
                send({ type: 'mergeRefused', why: 'changed' });
                return;
              }
              // Both versions' files together may be more than one may list,
              // and the phone can't take a file out: it can't be saved here.
              if (payload.attachments.length > merging.maxFiles) {
                send({ type: 'mergeRefused', why: 'tooMany' });
                return;
              }
              merged.current = false;
              setMerging(null);
              // Shown at once, as the web's: the app saves it on top of theirs.
              setFiles(payload.attachments);
              surface.current?.replace(payload.markdown);
              send({ type: 'merged', payload });
            }}
          />
        </div>
      )}
      {/* Out of reach while merging, as the web hides it: kept as it is beneath. */}
      <div style={{ display: merging ? 'none' : 'contents' }} inert={merging !== null}>
        <PageEditor
          ref={surface}
          initial={opening.markdown}
          onChange={(markdown) => {
            // In the session, into its document first, as the web's session puts it.
            if (live && inSession) live.edited(markdown, surface.current?.parts?.());
            send({ type: 'changed', markdown });
          }}
          live={inSession ? live?.source : null}
          page={opening.page as Parameters<typeof PageEditor>[0]['page']}
          status={null}
          links={links}
          attachments={attachments}
          onFiles={addFiles}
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
    </>
  );
}

// What the app says for the editor before it is there to hear it, as while
// its words load: a live session's changes, who's editing, its end, and the
// text to go on from. The editor takes them in order once it listens.
const LIVE_TYPES = new Set(['liveUpdate', 'liveChange', 'livePeople', 'liveEnd', 'replace']);
const waitingLive: ToEditor[] = [];
let liveHeard = false;

function Root() {
  const [opening, setOpening] = useState<Opening | null>(null);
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
        if (message.type === 'hold') {
          // Nothing typed meanwhile, which saving what was said would leave out.
          const page = document.getElementById('root');
          if (page) page.inert = message.on;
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
  return opening ? <Editor key={opening.page.pageId} opening={opening} onLinks={onLinks} /> : null;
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
createRoot(root).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
