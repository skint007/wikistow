import { Ionicons } from '@expo/vector-icons';
import type { CommentQuote, IdentityId, LinkablePage } from '@wikistow/client';
import type { CommentLink } from '../comment-markdown';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { Alert, Pressable, Text, View } from 'react-native';
import type WebView from 'react-native-webview';
import {
  badgeOf,
  passagesAt,
  passagesOf,
  quoteIn,
  selectionOf,
  unsentKey,
  unsentQuotes,
  type Chosen,
  type CommentsPage,
} from '../comments';
import { space, themed, useColors } from '../theme';
import { filled } from '../words';
import { CommentsSheet, usePageComments } from './CommentsSheet';
import { usePageBarRoom } from './PageBar';
import type { PagesTools } from './PagesTab';

/** What the page's Comment action reads (`PageActions`): the page, its count, and how to open the sheet. */
export type PageComments = {
  page: CommentsPage;
  badge: { count: number; fresh: boolean };
  open: () => void;
};

/**
 * Comments on the page as read (#1259): the sheet of its threads; its
 * passages found and underlined by the reader's own script, a tap on one
 * opening its thread; and **Comment** over a passage selected in it, as
 * the web's reader floats its own over a selection. The script tells what
 * the selection quotes as it changes (`selection`), by the web's rules.
 */
export function useReaderComments({
  tools,
  page,
  read,
  live,
  owner,
  commentable,
  view,
  onNewComments,
  pages,
  onLink,
}: {
  tools: PagesTools;
  /** Null while no version of the page shows. */
  page: CommentsPage | null;
  /**
   * The read the page's document was made from (`ReadPage.mark`), which its
   * script names with each message: one from a document drawn before is
   * about another version, and is let go.
   */
  read: string | null;
  live: () => boolean;
  owner: boolean;
  /**
   * Whether a passage selected here can be commented on: readers while the
   * page is published; in the draft, its editors, once no change of the
   * page waits on this phone, as the draft a quote names must hold its text.
   */
  commentable: boolean;
  /** The reader's WebView, whose script finds passages. */
  view: React.RefObject<React.ComponentRef<typeof WebView> | null>;
  onNewComments: () => void;
  /** The pages the viewer can open in the space, which comments' wikilinks name; null until known. */
  pages: readonly LinkablePage[] | null;
  /** Follow a link in a comment: a page once the sheet has gone, the browser over it. */
  onLink: (to: CommentLink) => void;
}): {
  comments: PageComments | null;
  /** What the reader's script said that isn't the parts' (`usePartsIn`'s `said`). */
  said: (message: { type: string } & Record<string, unknown>) => void;
  /** The page was drawn afresh: its passages go to it again. */
  drawn: () => void;
  /** Open the sheet on a thread, as New comments opens one. */
  openThread: (thread: string) => void;
  /** The sheet and Comment over a selection, drawn over the page. */
  shown: ReactNode;
} {
  const { ctx, library, words, connection } = tools;
  const rules = library.comments.rules;
  const online = useSyncExternalStore(connection.subscribe, live);
  const empty: CommentsPage = page ?? {
    spaceId: '' as CommentsPage['spaceId'],
    pageId: '' as CommentsPage['pageId'],
    view: 'published',
    region: null,
    version: { revisionId: '' as CommentsPage['version']['revisionId'], audience: 'published' },
    editor: false,
    published: false,
  };
  const query = usePageComments(tools, empty, online && page !== null);
  const threads = page ? query.data?.threads : undefined;
  const [sheet, setSheet] = useState<{ open: boolean; showing: string | null }>({
    open: false,
    showing: null,
  });
  // The passage chosen for the new comment, kept with its unsent text for the
  // page and view it was chosen in (`unsentQuotes`).
  const newKey = page ? unsentKey(page, 'new') : null;
  const [, setQuotes] = useState(0);
  const quote = newKey ? unsentQuotes.get(ctx, newKey) : null;
  const choose = (key: string, chosen: CommentQuote | null) => {
    unsentQuotes.set(ctx, key, chosen);
    setQuotes((count) => count + 1);
  };
  // What's selected in the page now, as its script said, with the version
  // and view it was selected in, as the page showed when it was said.
  const [selected, setSelected] = useState<{
    chosen: Chosen;
    key: string;
    revisionId: CommentsPage['version']['revisionId'];
  } | null>(null);
  const [at, setAt] = useState<ReadonlyMap<string, number | null> | undefined>(undefined);
  const now = useRef({ page, read });
  now.current = { page, read };
  // A page drawn afresh, or another one, has none of what was said of the last.
  const pageKey = page ? `${page.pageId} ${page.view} ${page.version.revisionId}` : null;
  useEffect(() => {
    setSelected(null);
    setAt(undefined);
  }, [pageKey]);

  // Each thread's passage goes to the page to be found, and underlined while open.
  const passages = threads ? JSON.stringify(passagesOf(threads, rules)) : null;
  const latest = useRef(passages);
  latest.current = passages;
  const send = useCallback(() => {
    if (latest.current === null) return;
    view.current?.injectJavaScript(
      `window.wikistowPassages && window.wikistowPassages(${latest.current}); true;`,
    );
  }, [view]);
  // Again for another version shown, whose page may be the same document,
  // not drawn afresh: what it said of passages went with the last version.
  useEffect(send, [passages, send, pageKey]);

  // Selected in the passage the person chose: shown once the sheet has gone,
  // as Android tells nothing as its sheet closes.
  const toShow = useRef<string | null>(null);
  useEffect(() => {
    if (sheet.open || !toShow.current) return;
    const key = toShow.current;
    toShow.current = null;
    view.current?.injectJavaScript(
      `window.wikistowShowPassage && window.wikistowShowPassage(${JSON.stringify(key)}); true;`,
    );
  }, [sheet.open, view]);

  const openSheet = useCallback((showing: string | null = null) => {
    setSheet({ open: true, showing });
  }, []);
  const said = useCallback(
    (message: { type: string } & Record<string, unknown>) => {
      // Only from the document shown now, of the version shown now.
      const { page: shownPage, read: shownRead } = now.current;
      if (!shownPage || shownRead === null || message['read'] !== shownRead) return;
      if (message.type === 'selection') {
        const chosen = selectionOf(message['quote']);
        // Not while Comment is pressed: the selection may go as the touch leaves the page.
        if (!pressing.current) setHeld(null);
        setSelected(
          chosen && {
            chosen,
            key: unsentKey(shownPage, 'new'),
            revisionId: shownPage.version.revisionId,
          },
        );
      } else if (message.type === 'passages') setAt(passagesAt(message['at']));
      else if (message.type === 'passage' && typeof message['key'] === 'string')
        openSheet(message['key']);
    },
    [openSheet],
  );

  const comments: PageComments | null = page && {
    page,
    badge: badgeOf(page ? query.data : undefined, ctx.identity.public.id as IdentityId, rules),
    open: () => openSheet(),
  };
  // Said of the version and view on screen: one said of another is gone.
  // The selection as a press on Comment began, kept until it ends: the
  // WebView may let go of it as the touch leaves it.
  const [held, setHeld] = useState<typeof selected>(null);
  const pressing = useRef(false);
  const pressed = held ?? selected;
  const selection =
    page && pressed && pressed.key === newKey && pressed.revisionId === page.version.revisionId
      ? pressed.chosen
      : null;
  const onSelection = () => {
    if (!page || !selection || !newKey) return;
    if (selection === 'too-long') {
      Alert.alert(words.comments.comment, filled(words.comments.tooLong, { count: '500' }));
      return;
    }
    if (!live()) {
      Alert.alert(words.comments.comment, words.comments.needsConnection);
      return;
    }
    choose(newKey, quoteIn(page.version.revisionId, selection));
    openSheet();
  };
  const shown = page && (
    <>
      {commentable && selection !== null && !sheet.open && (
        <CommentOnSelection
          label={words.comments.comment}
          accessibilityLabel={words.comments.onSelection}
          dimmed={selection === 'too-long' || !online}
          onPressIn={() => {
            pressing.current = true;
            setHeld(selected);
          }}
          onPressOut={() => {
            pressing.current = false;
            // A press let go elsewhere: after the press, if there was one, what was held goes.
            setTimeout(() => {
              if (!pressing.current) setHeld(null);
            }, 0);
          }}
          onPress={() => {
            onSelection();
            setHeld(null);
          }}
        />
      )}
      <CommentsSheet
        tools={tools}
        page={page}
        live={live}
        owner={owner}
        open={sheet.open}
        close={() => setSheet({ open: false, showing: null })}
        quote={quote}
        dropQuote={(sent) => {
          if (!newKey) return;
          // After a send, only the passage that went: one chosen since stays.
          if (sent && unsentQuotes.get(ctx, newKey) !== sent) return;
          choose(newKey, null);
        }}
        showing={sheet.showing}
        passagesAt={at}
        findsPassages
        onShow={(thread) => {
          toShow.current = thread;
          setSheet({ open: false, showing: null });
        }}
        onNewComments={() => {
          setSheet({ open: false, showing: null });
          onNewComments();
        }}
        pages={pages}
        onLink={(to) => {
          // A page opens in the sheet's place, as New comments does; the browser over it.
          if (to.kind === 'page') setSheet({ open: false, showing: null });
          onLink(to);
        }}
      />
    </>
  );
  return { comments, said, drawn: send, openThread: openSheet, shown };
}

/**
 * **Comment**, over the page's bar while a passage is selected in the page:
 * clear of the selection and of the phone's own menu over it, which the app
 * can't add to (decision 13). Dimmed, a press says why.
 */
function CommentOnSelection({
  label,
  accessibilityLabel,
  dimmed,
  onPressIn,
  onPressOut,
  onPress,
}: {
  label: string;
  accessibilityLabel: string;
  dimmed: boolean;
  /** The touch began: what's selected is held for the press, until it ends. */
  onPressIn: () => void;
  onPressOut: () => void;
  onPress: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const room = usePageBarRoom();
  return (
    // Above the page's bar, where that floats over the page (#1518).
    <View style={[styles.float, { bottom: space.small + room }]} pointerEvents="box-none">
      <Pressable
        testID="comment-on-selection"
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        onPressIn={onPressIn}
        onPressOut={onPressOut}
        // A press, or a screen reader's activation, which only presses.
        onPress={onPress}
        style={({ pressed }) => [styles.button, (pressed || dimmed) && styles.dimmed]}
      >
        <Ionicons name="chatbubble-outline" size={18} color={colors.onPrimary} />
        <Text style={styles.label}>{label}</Text>
      </Pressable>
    </View>
  );
}

const useStyles = themed((colors) => ({
  float: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 999,
    backgroundColor: colors.primary,
    paddingHorizontal: 16,
    paddingVertical: 10,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  dimmed: { opacity: 0.55 },
  label: { fontSize: 15, fontWeight: '700', color: colors.onPrimary },
}));
