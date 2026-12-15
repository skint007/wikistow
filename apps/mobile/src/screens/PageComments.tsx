import { Ionicons } from '@expo/vector-icons';
import type { CommentQuote, IdentityId } from '@wikistow/client';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { Alert, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import type WebView from 'react-native-webview';
import {
  badgeOf,
  passagesAt,
  passagesOf,
  quoteIn,
  selectionOf,
  unsentKey,
  type Chosen,
  type CommentsPage,
} from '../comments';
import { colors, space } from '../theme';
import { filled } from '../words';
import { CommentsSheet, usePageComments } from './CommentsSheet';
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
  live,
  owner,
  commentable,
  view,
  onNewComments,
}: {
  tools: PagesTools;
  /** Null while no version of the page shows. */
  page: CommentsPage | null;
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
  // The passage chosen for the new comment, in the page and view it was chosen in.
  const newKey = page ? unsentKey(page, 'new') : null;
  const [chosen, setChosen] = useState<{ key: string; quote: CommentQuote } | null>(null);
  const quote = chosen && chosen.key === newKey ? chosen.quote : null;
  // What's selected in the page now, as its script said.
  const [selected, setSelected] = useState<Chosen | null>(null);
  const [at, setAt] = useState<ReadonlyMap<string, number | null> | undefined>(undefined);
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
  useEffect(send, [passages, send]);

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
      if (message.type === 'selection') setSelected(selectionOf(message['quote']));
      else if (message.type === 'passages') setAt(passagesAt(message['at']));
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
  const onSelection = () => {
    if (!page || !selected) return;
    if (selected === 'too-long') {
      Alert.alert(words.comments.comment, filled(words.comments.tooLong, { count: '500' }));
      return;
    }
    if (!live()) {
      Alert.alert(words.comments.comment, words.comments.needsConnection);
      return;
    }
    setChosen({ key: unsentKey(page, 'new'), quote: quoteIn(page.version.revisionId, selected) });
    openSheet();
  };
  const shown = page && (
    <>
      {commentable && selected !== null && !sheet.open && (
        <CommentOnSelection
          label={words.comments.comment}
          accessibilityLabel={words.comments.onSelection}
          dimmed={selected === 'too-long' || !online}
          onPress={onSelection}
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
        dropQuote={() => setChosen(null)}
        showing={sheet.showing}
        passagesAt={at}
        onShow={(thread) => {
          toShow.current = thread;
          setSheet({ open: false, showing: null });
        }}
        onNewComments={() => {
          setSheet({ open: false, showing: null });
          onNewComments();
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
  onPress,
}: {
  label: string;
  accessibilityLabel: string;
  dimmed: boolean;
  onPress: () => void;
}) {
  return (
    <View style={styles.float} pointerEvents="box-none">
      <Pressable
        testID="comment-on-selection"
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        // Pressed at once: the selection may go as the WebView loses the touch.
        onPressIn={Platform.OS === 'android' ? onPress : undefined}
        onPress={Platform.OS === 'android' ? undefined : onPress}
        style={({ pressed }) => [styles.button, (pressed || dimmed) && styles.dimmed]}
      >
        <Ionicons name="chatbubble-outline" size={18} color={colors.onPrimary} />
        <Text style={styles.label}>{label}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  float: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: space.small,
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
});
