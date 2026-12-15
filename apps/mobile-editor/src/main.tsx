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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { imageUrl, listen, send, upload, type IndexOpening, type Opening } from './bridge';
import { EditorQueryTable, editorOtherPages, indexOf } from './query-table';
import { ATTACHMENT_SCHEME } from '@/page/attachments';
import type { AttachmentRef } from '@wikistow/client';
import { followKeyboard } from './keyboard';
import { LinkChooser } from '@/page/editor/link-chooser';
import { FindBar, PageFind, PageFindContext } from '@/page/find/find-bar';
import { candidatesFor } from '@/page/editor/link-model';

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
  // The page's files, with those added here since it opened.
  const [files, setFiles] = useState<AttachmentRef[]>(opening.attachments);
  const attachments = useMemo<AttachmentAssist>(
    () => ({ list: files, url: (ref) => imageUrl(ref.id) }),
    [files],
  );
  // Files the person chose or pasted: added through the app, then linked
  // where the editor says, or at the end of the page where it can't. Done,
  // as the editor's told, once every one is added or refused.
  const addFiles = (chosen: File[], place: (markdown: string) => boolean) =>
    (async () => {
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
      }
    })();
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
      // At the end instead, said as an edit: `replace` doesn't say it.
      const handle = surface.current;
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
      <FindBar find={find} />
      <PageEditor
        ref={surface}
        initial={opening.markdown}
        onChange={(markdown) => send({ type: 'changed', markdown })}
        page={opening.page as Parameters<typeof PageEditor>[0]['page']}
        status={null}
        links={links}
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
    </PageFindContext>
  );
}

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
