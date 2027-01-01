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
import {
  StrictMode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { beforeRead } from './before-read';
import {
  appPicker,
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
import type { AttachmentRef, QuoteText } from '@wikistow/client';

// Each Comment the toolbar sends, told apart by its number (`commented`).
let nextComment = 0;
// Whether the app offers Comment (`commentable`), heard from the start: the
// app may say so before the editor has mounted, as while its words load.
let commentableNow = false;
const commentableHeard = new Set<(on: boolean) => void>();
listen((message) => {
  if (message.type !== 'commentable') return;
  commentableNow = message.on;
  for (const heard of commentableHeard) heard(message.on);
});
// Whether files are chosen in the app's picker (`appPicker`), heard from the start too.
let appPicksNow = false;
const appPicksHeard = new Set<() => void>();
listen((message) => {
  if (message.type !== 'appPicker') return;
  appPicksNow = message.on;
  for (const heard of appPicksHeard) heard();
});
const onAppPicks = (heard: () => void) => {
  appPicksHeard.add(heard);
  return () => void appPicksHeard.delete(heard);
};
import { followKeyboard } from './keyboard';
import { LinkChooser } from '@/page/editor/link-chooser';
import { PendingWork } from '@/page/editor/pending-work';
import { FindBar, PageFind, PageFindContext } from '@/page/find/find-bar';
import { candidatesFor, linkHeadings } from '@/page/editor/link-model';
import { readHeadings } from '@/page/page-reader';
import type { PropertyKeys } from '@/page/properties-box';
import { MergeView } from '@/page/merge/merge-view';
import type { Theirs } from '@/page/merge/merge-model';
import {
  bannerAttachment,
  COVER_NAMESPACE,
  coverOf,
  PageId,
  pageMerge,
  searchOperations,
  SpaceId,
  type PagePayload,
} from '@wikistow/client';
import { AttachmentsPanel, TitleField } from '@/page/draft-parts';
import { PickFilesContext } from '@/page/pick-files';
import { PluginsContext } from '@/plugins/runtime';
import { editorPlugins, useEditorToolbar } from './plugins/editor-plugins';
import { MergeOnly, type MergeOnlyMessage } from './merge-only';
import { SentIndex } from './sent-index';

/**
 * Take the focus from the field that has it, which says its edit as it
 * loses it, with all that follows in the page done once this returns: a
 * hidden page's own turn may never come (`beforeRead`). True if it was in a
 * plugin's frame, whose edit comes as a message later.
 */
const leaveField = (): boolean => {
  const focused = document.activeElement;
  // The editors' own is within a shadow root, whose host the page names.
  let inner = focused;
  while (inner?.shadowRoot?.activeElement) inner = inner.shadowRoot.activeElement;
  flushSync(() => {
    if (focused instanceof HTMLElement) focused.blur();
  });
  return inner instanceof HTMLIFrameElement;
};

/** Frames left whose last edit the page hasn't had a turn to hear (`beforeRead`). */
const framesLeft = new PendingWork();

/** A file's link in the page, an image shown where it is (as the web's `attachmentLink`). */
function attachmentLink(ref: AttachmentRef) {
  const text = ref.name.replace(/[[\]\\]/g, '\\$&');
  return `${ref.mediaType.startsWith('image/') ? '!' : ''}[${text}](${ATTACHMENT_SCHEME}${ref.id})`;
}

/** What links may name, and the table the next save starts from (`Opening`). */
type Linking = Pick<Opening, 'pages' | 'targets' | 'table' | 'canCreate' | 'parentId'>;

/** The files a payload's cover shows, which the Attachments panel leaves out, as the web's. */
function coverFiles(payload: Pick<PagePayload, 'extensions' | 'attachments'>): string[] {
  const cover = coverOf(payload);
  const ids: (string | null)[] = [bannerAttachment(cover), cover.icon?.attachmentId ?? null];
  return ids.filter((id) => id !== null);
}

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
  // The index, asked of the app once, for another page's headings or Add
  // property's keys; the app sends it again as it changes.
  const indexWanted = useRef(false);
  const wantIndex = useCallback(() => {
    if (indexWanted.current) return;
    indexWanted.current = true;
    send({ type: 'wantIndex' });
  }, []);
  // Query tables and references to other pages, from the index the app sent.
  const { spaceId, pageId } = opening.page;
  const opened = indexed === 'failed' ? null : indexed;
  const index = useMemo(() => (opened ? indexOf(spaceId, opened) : null), [spaceId, opened]);
  // The index as it is now, which another page's headings are read from as
  // a link asks for them.
  const [sent] = useState(() => new SentIndex<searchOperations.PageIndex>());
  useEffect(() => sent.set(indexed === 'failed' ? 'failed' : index), [sent, indexed, index]);
  const links = useMemo<LinkAssist>(
    () => ({
      pages: linking.pages,
      targets: () => targets,
      selfId: opening.page.pageId,
      table,
      // Another page's, in the visual editor (the source editor offers
      // none, #1498), as the index the app sent holds them (#1355): in the
      // version this person may see, or a change waiting on the phone, as
      // its tables and references are. Before the app has sent one, it is
      // asked for, and the link's headings wait for it, as the web's wait
      // for the page's read.
      // The app reads them after it builds the index: an ask waits for
      // the linked page's, which the app reads first.
      headings: async (linked) => {
        const page = [SpaceId.parse(spaceId), PageId.parse(linked)] as const;
        const want = () => {
          wantIndex();
          send({ type: 'wantHeadings', pageId: linked });
        };
        const now = await sent.read(want, (index) => index.headings(...page) !== null);
        return linkHeadings(now?.headings(...page) ?? []);
      },
      // This one's as typed, read as the web's (`readHeadings`).
      ownHeadings: async (markdown) => linkHeadings(await readHeadings(markdown)),
      // The same lookup, at once: the visual editor keeps no headings it no
      // longer gives, so a heading the app's index no longer has isn't offered.
      headingsNow: (linked) => {
        const names = sent.now()?.headings(SpaceId.parse(spaceId), PageId.parse(linked));
        return names ? linkHeadings(names) : null;
      },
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
    [opening, linking.pages, targets, table, pick, sent, wantIndex, spaceId],
  );
  const others = useMemo(
    () => editorOtherPages(index, { spaceId, selfId: pageId, pages: linking.pages, links: table }),
    [index, spaceId, pageId, linking.pages, table],
  );
  const folders = opened?.folders ?? null;
  const failed = indexed === 'failed';
  // Add property's suggestions: the keys the pages in this page's folder
  // use, from the index, which the app sends once they are wanted, as the
  // web's builds it then (`usePropertyKeys`).
  const { parentId } = linking;
  const propertyKeys = useMemo<PropertyKeys>(
    () => ({
      keys:
        parentId === undefined || !index
          ? undefined
          : index.keys({
              spaceId: SpaceId.parse(spaceId),
              folderId: parentId as NonNullable<
                Parameters<typeof index.keys>[0]['folderId']
              > | null,
            }),
      load: wantIndex,
    }),
    [index, spaceId, parentId, wantIndex],
  );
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
  // Plugins' buttons in the format toolbar, for the draft as opened (#1270).
  const toolbar = useEditorToolbar(opening.page, opening.revision ?? '', surface);
  // The draft's title, as typed: said to the app with each change, which
  // saves it with the text, as the web's title field does.
  const [title, setTitle] = useState(opening.title);
  const titleNow = useRef(title);
  titleNow.current = title;
  const typeTitle = (typed: string) => {
    if (merged.current) return;
    setTitle(typed);
    titleNow.current = typed;
    send({ type: 'title', title: typed });
  };
  // The page's files, with those added here since it opened, less those removed.
  const [files, setFiles] = useState<AttachmentRef[]>(opening.attachments);
  // As they are now, which a merge reads as it opens, as it reads the text.
  const filesNow = useRef(files);
  filesNow.current = files;
  // Those the cover shows, which the Attachments panel leaves out.
  const [cover, setCover] = useState(() =>
    coverFiles({
      extensions: { [COVER_NAMESPACE]: opening.cover } as PagePayload['extensions'],
      attachments: opening.attachments,
    }),
  );
  const listed = useMemo(() => files.filter((ref) => !cover.includes(ref.id)), [files, cover]);
  // The cover changed in the app's sheet: the panel follows at once, also
  // for a change sent before the editor listened, as while its words loaded.
  useEffect(() => {
    const follow = ({ cover: shown, added = [] }: CoverMessage) => {
      // An image uploaded for the cover is one of the draft's files, which
      // the panel lists once the cover no longer shows it.
      const fresh = added.filter((ref) => !filesNow.current.some((each) => each.id === ref.id));
      if (fresh.length > 0) {
        filesNow.current = [...filesNow.current, ...fresh];
        setFiles(filesNow.current);
      }
      setCover(
        coverFiles({
          extensions: { [COVER_NAMESPACE]: shown } as PagePayload['extensions'],
          attachments: filesNow.current,
        }),
      );
    };
    const early = takeEarlyCover();
    if (early) follow(early);
    return listen((message) => {
      if (message.type === 'cover') follow(message);
    });
  }, []);
  const attachments = useMemo<AttachmentAssist>(
    () => ({ list: files, listed, url: (ref) => imageUrl(ref.id) }),
    [files, listed],
  );
  // Remove, in the Attachments panel: out of the list the next save sends,
  // its link left in the text, as the web's.
  const removeFile = (id: string) => {
    if (merged.current) return;
    setFiles((now) => now.filter((ref) => ref.id !== id));
    filesNow.current = filesNow.current.filter((ref) => ref.id !== id);
    send({ type: 'remove', id });
  };
  // Whether files are being added, as the panel's Attach says.
  const [addingNow, setAddingNow] = useState(0);
  // Files the person chose or pasted: added through the app, then linked
  // where the editor says, or at the end of the page where it can't. Done,
  // as the editor's told, once every one is added or refused.
  // Files being added now, which a merge waits for.
  const adding = useRef(0);
  const addFiles = (chosen: File[], place: (markdown: string) => boolean) => {
    if (merged.current) {
      for (const file of chosen) send({ type: 'fileRefused', name: file.name, tooLarge: false });
      return Promise.resolve();
    }
    adding.current += 1;
    setAddingNow((count) => count + 1);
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
        setAddingNow((count) => count - 1);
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
    filesNow.current = [...filesNow.current, ...added];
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
  // Files chosen before the vault locked go in at the end, as where the
  // cursor was went with the page they were chosen in (#1891).
  const addAtEnd = useRef<(files: File[]) => void>(() => {});
  addAtEnd.current = (files) => void addFiles(files, () => false);
  useEffect(() => appPicker.onEnd((files) => addAtEnd.current(files)), []);
  // A merge the app opened, shown over the editor, which stays as it is
  // beneath, until it is saved or cancelled.
  const [merging, setMerging] = useState<{
    merge: pageMerge.Merge;
    who: Theirs;
    attachments: AttachmentRef[];
    /** The text it was made from, which it saves over only as it is. */
    from: string | undefined;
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
  // A long paste being checked, apart from files being added, for a read
  // that waits for pastes alone (recovery's, #1395, and leaving's, #1859).
  const [pastes] = useState(() => new PendingWork());
  // What was typed in the open merge's Edit… (`onTyped`), which a `read` says.
  const typed = useRef<{ place: string; text: string }[]>([]);
  // The editor back in reach, as a merge closes.
  const closeMerge = () => {
    merged.current = false;
    typed.current = [];
    mergeDialog.current?.close();
    setMergeOpening(false);
    setMerging(null);
  };
  const startMerge = useCallback((message: MergeMessage) => {
    const { base, theirs, who } = message;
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
      // The person's own as the editor holds it now, title and files too:
      // typing, a Remove, went on while the app read the versions.
      const markdown = surface.current?.read();
      const yours = {
        ...message.yours,
        ...(markdown !== undefined && { markdown }),
        title: titleNow.current,
        attachments: filesNow.current,
      };
      let merge: pageMerge.Merge;
      try {
        merge = pageMerge.mergePayloads(base, yours, theirs);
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
  // and a property's field once it loses focus, so it does first.
  useEffect(
    () =>
      listen((message) => {
        if (message.type !== 'read') return;
        void (async () => {
          await beforeRead(message.settled, {
            leaveField,
            frames: framesLeft,
            pastes,
            all: () => surface.current,
          });
          const markdown = surface.current?.read() ?? opening.markdown;
          send({
            type: 'text',
            id: message.id,
            markdown,
            title: titleNow.current,
            places: typed.current,
          });
        })();
      }),
    [opening, pastes],
  );
  // Comment on a passage, in the toolbar, while the app offers it (#1259):
  // it saves the draft first, then opens the page's comments with the quote.
  const [commentable, setCommentable] = useState(commentableNow);
  const comments = useRef(new Map<number, () => void>());
  useEffect(() => {
    setCommentable(commentableNow);
    commentableHeard.add(setCommentable);
    const stop = listen((message) => {
      if (message.type !== 'commented') return;
      comments.current.get(message.id)?.();
      comments.current.delete(message.id);
    });
    return () => {
      commentableHeard.delete(setCommentable);
      stop();
    };
  }, []);
  const onComment = useCallback(
    (quote: QuoteText) =>
      new Promise<void>((resolve) => {
        const id = (nextComment += 1);
        comments.current.set(id, resolve);
        send({ type: 'comment', id, quote });
      }),
    [],
  );
  // A plugin's change, as the app saves it (#1270): in place, and said back,
  // after anything the editor said before it.
  useEffect(
    () =>
      listen((message) => {
        if (message.type !== 'revise') return;
        const handle = surface.current;
        // Typed, pasted or merged since the app read it: the app refuses the change.
        if (merged.current || !handle || handle.pending?.() || handle.read() !== message.from) {
          send({ type: 'revised', id: message.id, ok: false });
          return;
        }
        send({ type: 'revised', id: message.id, ok: true });
        if (message.title !== undefined) {
          setTitle(message.title);
          titleNow.current = message.title;
          send({ type: 'title', title: message.title, plugin: true });
        }
        if (message.markdown !== undefined) {
          handle.replace(message.markdown);
          send({ type: 'changed', markdown: message.markdown, plugin: true });
        }
      }),
    [],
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
            onTyped={(now) => {
              typed.current = now;
            }}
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
                send({ type: 'mergeRefused' });
                return;
              }
              closeMerge();
              // Shown at once, as the web's: the app saves it on top of theirs.
              setFiles(payload.attachments);
              setCover(coverFiles(payload));
              setTitle(payload.title);
              surface.current?.replace(payload.markdown);
              send({ type: 'merged', payload });
            }}
          />
        )}
      </dialog>
      {/* Out of reach while merging, as the web hides it: kept as it is beneath.
          In a column, as the web's draft view lays it out: the title, the
          editor, then the Attachments panel. */}
      <div style={{ display: merging ? 'none' : 'flex', flexDirection: 'column', gap: 16 }}>
        <FindBar find={find} />
        <div className="px-3 pt-2">
          <TitleField title={title} onChange={typeTitle} />
        </div>
        <PageEditor
          ref={surface}
          initial={opening.markdown}
          onChange={(markdown) => send({ type: 'changed', markdown })}
          page={opening.page as Parameters<typeof PageEditor>[0]['page']}
          status={null}
          links={mergeOpening || merging ? lastLinks.current : links}
          attachments={attachments}
          onFiles={addFiles}
          propertyKeys={propertyKeys}
          otherPages={others}
          queryTable={queryTable}
          onComment={commentable ? onComment : null}
          onWork={(doing) => pastes.add(doing)}
          toolbar={toolbar}
        />
        <div className="px-3 pb-4">
          <AttachmentsPanel
            listed={listed}
            adding={addingNow > 0}
            onAttach={(chosen) => void addFiles(chosen, () => false)}
            onRemove={removeFile}
          />
        </div>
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

type CoverMessage = Extract<ToEditor, { type: 'cover' }>;

// The cover as last changed in the app before the editor listened (#1244):
// only the latest counts, as each says the whole cover, with every image
// uploaded for it meanwhile (#1363).
let earlyCover: CoverMessage | null = null;
let coversTaken = false;
listen((message) => {
  if (message.type !== 'cover' || coversTaken) return;
  const added = [...(earlyCover?.added ?? []), ...(message.added ?? [])];
  earlyCover = { ...message, added };
});
function takeEarlyCover(): CoverMessage | null {
  coversTaken = true;
  const early = earlyCover;
  earlyCover = null;
  return early;
}

/**
 * The app's palette, as the web's theme sets it: the UI's styles read
 * `data-theme`; and a plugin's theme over it (#1270), its stylesheet after
 * the editor's styles, as the web loads one after the app's.
 */
function showPalette(palette: string, theme = '') {
  document.documentElement.dataset['theme'] = palette;
  let style = document.querySelector<HTMLStyleElement>('style[data-plugin-theme]');
  if (!theme) return style?.remove();
  if (!style) {
    style = document.createElement('style');
    style.dataset['pluginTheme'] = '';
    document.head.append(style);
  }
  style.textContent = theme;
}

/** The palette or theme changed with the editor open: so does what its plugins' frames draw. */
function restyle(palette: string, theme?: string) {
  showPalette(palette, theme);
  editorPlugins.restyle();
}

function Root() {
  const [opening, setOpening] = useState<Opening | null>(null);
  // A merge on its own, with no editor (#1274), once its words have loaded.
  const [mergeOnly, setMergeOnly] = useState<MergeOnlyMessage | null>(null);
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
          const { pages, targets, table, canCreate, parentId } = message;
          early.current = { pages, targets, table, canCreate, parentId };
          onLinks(() => ({ pages, targets, table, canCreate, parentId }));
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
        if (message.type === 'look') {
          restyle(message.palette, message.theme);
          return;
        }
        if (message.type === 'mergeOnly') {
          showPalette(message.palette, message.theme);
          void showLanguage(message.language as ShownLanguage).finally(() => setMergeOnly(message));
          return;
        }
        if (message.type !== 'open') return;
        showPalette(message.opening.palette, message.opening.theme);
        // In the app's language, once its words have loaded.
        void showLanguage(message.opening.language as ShownLanguage).finally(() =>
          setOpening({ ...message.opening, ...early.current }),
        );
      }),
    [onLinks],
  );
  useEffect(() => send({ type: 'ready' }), []);
  const appPicks = useSyncExternalStore(onAppPicks, () => appPicksNow);
  if (mergeOnly) return <MergeOnly message={mergeOnly} />;
  return opening ? (
    <PickFilesContext value={appPicks ? appPicker.pick : null}>
      <Editor key={opening.page.pageId} opening={opening} onLinks={onLinks} indexed={indexed} />
    </PickFilesContext>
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
      {/* The page's plugins, which its blocks, spans and toolbar draw from (#1270). */}
      <PluginsContext value={editorPlugins.runtime}>
        <RouterProvider router={router} />
      </PluginsContext>
    </QueryClientProvider>
  </StrictMode>,
);
