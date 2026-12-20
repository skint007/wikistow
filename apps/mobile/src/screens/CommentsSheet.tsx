import { Ionicons } from '@expo/vector-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CommentQuote,
  IdentityId,
  LinkablePage,
  QuoteText,
  commentOperations,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
  type ReactNode,
} from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  authorName,
  boxLabel,
  commentMessage,
  commentsKey,
  NEW_COMMENTS,
  NeedsConnection,
  StillOpening,
  textProblem,
  unsent,
  unsentKey,
  type CommentsPage,
} from '../comments';
import { noteActivity } from '../activity';
import { isolated, shown } from '../pages';
import { space, themed, useColors } from '../theme';
import { filled, type Words } from '../words';
import type { PagesTools } from './PagesTab';
import { CommentText, shownText } from './CommentText';
import type { CommentLink } from '../comment-markdown';

type Thread = commentOperations.ShownThread;
type Comment = commentOperations.ShownComment;
type Rules = PagesTools['library']['comments']['rules'];
type Viewer = Parameters<Rules['canComment']>[0];

/** When a comment was written, in the phone's language, as the page's notes say when. */
export function commentTime(iso: string): string {
  const at = new Date(iso);
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
      at,
    );
  } catch {
    return at.toLocaleString();
  }
}

/**
 * A page's threads, opened against the region of the version on screen
 * (decision 4), as the web's `pageCommentsQuery`: nothing is asked until
 * that version has opened, nor offline, as comments need the server.
 */
export function usePageComments(tools: PagesTools, page: CommentsPage, live: boolean) {
  const { ctx, library } = tools;
  const { spaceId, pageId, region, version } = page;
  return useQuery({
    queryKey: commentsKey(pageId, region, page.editor),
    queryFn: () => {
      if (!region) throw new StillOpening();
      return library.comments.pageComments(ctx, { spaceId, pageId, region, version });
    },
    enabled: region !== null && live,
    // Comments need the server: a failure says so, rather than trying again and again.
    retry: false,
  });
}

/** How each author is named, once the directory and the agents among them are looked up. */
function useAuthorNames(tools: PagesTools, ids: readonly IdentityId[]) {
  const { ctx, library, words } = tools;
  const people = useQuery({
    queryKey: ['comment-people', ...ids],
    queryFn: async () =>
      new Map(
        (await library.comments.lookupPeople(ctx, ids)).map((entry) => [entry.identity.id, entry]),
      ),
    enabled: ids.length > 0,
  });
  const agents = useQuery({
    queryKey: ['comment-agents', ...ids],
    queryFn: () => library.comments.agentAuthors(ctx, ids),
    enabled: ids.length > 0,
  });
  return (id: IdentityId) =>
    authorName(ctx, id, {
      people: people.data,
      agents: agents.data,
      words,
      naming: library.comments.naming,
      isolated: (name) => isolated(shown(name)),
    });
}

export type CommentsSheetProps = {
  tools: PagesTools;
  page: CommentsPage;
  /** Online, and the session confirmed. */
  live: () => boolean;
  /** An owner of the space: deletes any comment. */
  owner: boolean;
  open: boolean;
  close: () => void;
  /** The passage the new comment is on, chosen in this page and view, or null. */
  quote: CommentQuote | null;
  /**
   * Comment on the page instead; or, given the quote that went with a
   * comment sent, let it go only if it is still the one chosen.
   */
  dropQuote: (sent?: CommentQuote) => void;
  /** The thread to bring into view as the sheet opens, as from a tap on its passage. */
  showing: string | null;
  /**
   * Where each thread's passage is in the page on screen, by thread: null
   * where it isn't there now; undefined while that can't be told.
   */
  passagesAt?: ReadonlyMap<string, number | null> | undefined;
  /**
   * The page finds threads' passages (`passagesAt`), which order the
   * threads: a thread to show waits for that order before it is scrolled to.
   */
  findsPassages?: boolean;
  /** Select the thread's passage in the page, the sheet gone; none where the page can't. */
  onShow?: ((thread: string) => void) | null;
  /**
   * New comments, across the person's pages; none over the editor, from
   * which another page's editor could open above this one's.
   */
  onNewComments: (() => void) | null;
  /** The pages the viewer can open in the space (`linkablePages`), which comments' wikilinks name; null until known. */
  pages: readonly LinkablePage[] | null;
  /** Follow a link in a comment: a page, the sheet gone, or the browser. */
  onLink: (to: CommentLink) => void;
};

/**
 * The page's comments (ADR 0014, decision 13), as a sheet over the page,
 * as the web's panel is on a phone-sized window: a box for a new comment,
 * on the page or on a passage chosen in it, saying whom it is for; the
 * open threads, in the order of their passages, then the resolved ones
 * folded; and New comments. Opening them marks the page's comments seen.
 */
export function CommentsSheet(props: CommentsSheetProps) {
  const styles = useStyles();
  const { open, close, onShow, onNewComments, onLink } = props;
  // Android's sheet takes the whole screen, under the status bar: iOS's is a page sheet below it.
  const insets = useSafeAreaInsets();
  // How many of its boxes are sending: the sheet stays until each has its
  // answer, so no box is opened again on a comment still on its way.
  const [sending, setSending] = useState(0);
  const onSending = (now: boolean) => setSending((count) => Math.max(0, count + (now ? 1 : -1)));
  const idle = sending === 0;
  const staying = {
    close: () => {
      if (idle) close();
    },
    // A link, read out by a screen reader too, goes nowhere while a comment is on its way.
    onLink: (to: CommentLink) => {
      if (idle) onLink(to);
    },
    onShow: onShow
      ? (thread: string) => {
          if (idle) onShow(thread);
        }
      : null,
    onNewComments: onNewComments
      ? () => {
          if (idle) onNewComments();
        }
      : null,
  };
  return (
    <Modal
      visible={open}
      animationType="slide"
      presentationStyle={Platform.OS === 'ios' ? 'pageSheet' : 'fullScreen'}
      onRequestClose={staying.close}
    >
      <KeyboardAvoidingView
        style={[
          styles.sheet,
          Platform.OS === 'android' && { paddingTop: insets.top, paddingBottom: insets.bottom },
        ]}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        {/* Afresh for another page or view, as the web keys its panel: no box keeps another's text. */}
        {open && (
          <Threads
            key={`${props.page.pageId} ${props.page.view}`}
            {...props}
            {...staying}
            sending={!idle}
            onSending={onSending}
          />
        )}
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** The sheet's heading: Comments, with how many threads are open, and Close. */
function Heading({
  said,
  count,
  close,
  waiting,
}: {
  said: Words['comments'];
  count: number;
  close: () => void;
  /** A comment is on its way: Close waits for it. */
  waiting: boolean;
}) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <View style={styles.header}>
      <Ionicons name="chatbubble-outline" size={20} color={colors.primary} />
      <Text style={styles.title} accessibilityRole="header" testID="comments-heading">
        {said.button}
        {count > 0 && <Text style={styles.titleCount}> · {count}</Text>}
      </Text>
      <Pressable
        testID="comments-close"
        accessibilityRole="button"
        accessibilityLabel={said.close}
        accessibilityState={{ disabled: waiting, busy: waiting }}
        disabled={waiting}
        onPress={close}
        hitSlop={8}
        style={({ pressed }) => [styles.close, (pressed || waiting) && styles.dimmed]}
      >
        <Ionicons name="close" size={24} color={colors.foreground} />
      </Pressable>
    </View>
  );
}

function Threads({
  tools,
  close,
  sending: anySending,
  onSending,
  page,
  live: isLive,
  owner,
  quote,
  dropQuote,
  showing,
  passagesAt,
  findsPassages = false,
  onShow,
  onNewComments,
  pages,
  onLink,
}: CommentsSheetProps & { sending: boolean; onSending: (now: boolean) => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { ctx, library, words, connection } = tools;
  const said = words.comments;
  const rules = library.comments.rules;
  const queries = useQueryClient();
  const live = useSyncExternalStore(connection.subscribe, isLive);
  const viewer: Viewer = {
    me: ctx.identity.public.id as IdentityId,
    agents: new Set(ctx.contacts.book.payloads.shared.agents.map((a) => a.enrollment.agent.id)),
    view: page.view,
    editor: page.editor,
    owner,
    published: page.published,
  };
  const query = usePageComments(tools, page, live);
  const threads = query.data?.threads;
  // Where the version on screen is, as its comments were checked against it.
  const region = query.data?.region ?? page.region;
  const writing = { ...page, region };
  // Opening the page's comments marks them seen, on every device; so does
  // anything new arriving while they're open.
  const fresh = query.data
    ? rules.commentsBadge(query.data.threads, { me: viewer.me, seenAt: query.data.seenAt }).fresh
    : false;
  const marked = useRef(false);
  const key = commentsKey(page.pageId, page.region, page.editor);
  useEffect(() => {
    if (!query.isSuccess || (marked.current && !fresh)) return;
    marked.current = true;
    void library.comments
      .markSeen(ctx, page.pageId)
      .then(() => {
        queries.setQueryData<typeof query.data>(
          key,
          (old) => old && { ...old, seenAt: rules.newestOf(old) },
        );
        return queries.invalidateQueries({ queryKey: NEW_COMMENTS });
      })
      .catch(() => {});
    // `key` is made of these.
  }, [ctx, queries, library, rules, page.pageId, page.region, query.isSuccess, fresh]);
  const authors = useMemo(
    () =>
      [
        ...new Set(
          (threads ?? [])
            .flatMap((t) => [t.first, ...t.replies])
            .map(rules.shownAuthor)
            .filter((id): id is IdentityId => id !== null),
        ),
      ].sort(),
    [threads, rules],
  );
  const names = useAuthorNames(tools, authors);
  const { open: opened, resolved } = rules.ordered(
    threads ?? [],
    (t) => passagesAt?.get(t.thread) ?? null,
  );
  const [dropped, setDropped] = useState(false);
  const [unfolded, setUnfolded] = useState(false);
  // A thread named as the sheet opened comes into view, unfolded if resolved.
  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  const places = useRef(new Map<string, number>());
  const [toShow, setToShow] = useState(showing);
  useEffect(() => setToShow(showing), [showing]);
  useEffect(() => {
    if (!toShow || !threads) return;
    if (resolved.some((t) => t.thread === toShow)) setUnfolded(true);
  }, [toShow, threads, resolved]);
  // Threads on passages are ordered once the page has found every one of
  // them (`passagesAt` covers each quoted thread): the one to show is
  // scrolled to in that order, and again each time it is laid out
  // elsewhere, until the person scrolls the sheet themselves.
  const ordering =
    findsPassages &&
    (threads ?? []).some((t) => rules.quoteOf(t) !== null && !passagesAt?.has(t.thread));
  const scrollTo = (y: number) =>
    list.current?.scrollTo({ y: Math.max(0, y - space.small), animated: false });
  const placed = (thread: string, y: number) => {
    places.current.set(thread, y);
    if (thread === toShow && !ordering) scrollTo(y);
  };
  useEffect(() => {
    const y = toShow ? places.current.get(toShow) : undefined;
    if (!ordering && y !== undefined) scrollTo(y);
    // Once ordered; a thread laid out since says where it is (`placed`).
  }, [ordering]);
  const changed = () => {
    void queries.invalidateQueries({ queryKey: ['comments', page.pageId] });
    void queries.invalidateQueries({ queryKey: NEW_COMMENTS });
  };
  const gone = query.error instanceof ApiError && query.error.code === 'not-found';
  const count = threads ? rules.commentsBadge(threads, { me: viewer.me, seenAt: null }).count : 0;
  const newKey = unsentKey(page, 'new');
  const shared: Shared = {
    tools,
    page: writing,
    viewer,
    names,
    live: isLive,
    onChanged: changed,
    onSending,
    sending: anySending,
    pages,
    onLink,
  };
  // While any comment of the sheet is sent, the new one's passage stays with it.
  const quoteShown = quote && (
    <View style={styles.row}>
      <QuoteShown quote={quote} />
      <Pressable
        testID="comments-drop-quote"
        accessibilityRole="button"
        accessibilityLabel={said.onPageInstead}
        accessibilityState={{ disabled: anySending }}
        disabled={anySending}
        onPress={() => dropQuote()}
        hitSlop={8}
        style={({ pressed }) => [styles.icon, (pressed || anySending) && styles.dimmed]}
      >
        <Ionicons name="close" size={18} color={colors.muted} />
      </Pressable>
    </View>
  );

  return (
    <>
      <Heading said={said} count={count} close={close} waiting={anySending} />
      <ScrollView
        ref={list}
        testID="comments-sheet"
        keyboardShouldPersistTaps="handled"
        onScrollBeginDrag={() => setToShow(null)}
      >
        {/* While a comment is on its way, the sheet scrolls but takes nothing
            else: no box goes and comes back, by any control, on a send still running. */}
        <View style={styles.list} pointerEvents={anySending ? 'none' : 'box-none'}>
          {!live ? (
            <Text style={styles.note}>{said.needsConnection}</Text>
          ) : gone ? (
            // A server from before comments, or a page unpublished or deleted meanwhile (decision 11).
            <Text style={styles.note}>{said.gone}</Text>
          ) : (
            <>
              {rules.canComment(viewer) && (
                <CommentBox
                  key={newKey}
                  tools={tools}
                  unsent={newKey}
                  anySending={anySending}
                  label={boxLabel(words, rules.audienceOfView(page.view), 'comment')}
                  action={said.comment}
                  autoFocus={quote !== null}
                  // A passage chosen takes the focus to the box, as on the web.
                  focusOn={
                    quote && `${quote.revisionId} ${quote.prefix}${quote.exact}${quote.suffix}`
                  }
                  onBusy={onSending}
                  quote={quoteShown}
                  testID="comments-new"
                  send={async (text) => {
                    if (!isLive()) throw new NeedsConnection();
                    if (!region) throw new StillOpening();
                    setDropped(false);
                    let withoutQuote = false;
                    await library.comments.addComment(
                      ctx,
                      { spaceId: page.spaceId, pageId: page.pageId, region, version: page.version },
                      {
                        audience: rules.audienceOfView(page.view),
                        text,
                        // Only this page and view's own, chosen here (decision 13).
                        quote: quote ?? undefined,
                        onQuoteDropped: () => (withoutQuote = true),
                      },
                    );
                    if (quote) dropQuote(quote);
                    setDropped(withoutQuote);
                    changed();
                  }}
                />
              )}
              {dropped && (
                <Text style={styles.note} accessibilityLiveRegion="polite">
                  {said.sentWithoutPassage}
                </Text>
              )}
              {query.isPending && region !== null && <ActivityIndicator color={colors.primary} />}
              {query.error && !gone && (
                <Text style={styles.problem}>{commentMessage(words, query.error)}</Text>
              )}
              {threads?.length === 0 && <Text style={styles.note}>{said.none}</Text>}
              {opened.map((thread) => (
                <View
                  key={thread.thread}
                  onLayout={(e) => placed(thread.thread, e.nativeEvent.layout.y)}
                >
                  <ThreadCard
                    thread={thread}
                    at={passagesAt ? passagesAt.get(thread.thread) : undefined}
                    onShow={onShow ?? null}
                    {...shared}
                  />
                </View>
              ))}
              {resolved.length > 0 && (
                <Pressable
                  testID="comments-resolved"
                  accessibilityRole="button"
                  // Not while a comment is sending: folding would close its box.
                  accessibilityState={{ expanded: unfolded, disabled: anySending }}
                  disabled={anySending}
                  onPress={() => {
                    // Folded by hand: a thread shown on opening no longer holds it open.
                    setToShow(null);
                    setUnfolded((was) => !was);
                  }}
                  style={({ pressed }) => [styles.fold, pressed && styles.dimmed]}
                >
                  <Ionicons
                    name={unfolded ? 'chevron-down' : 'chevron-forward'}
                    size={16}
                    color={colors.muted}
                  />
                  <Text style={styles.foldLabel}>
                    {filled(said.resolved, { count: String(resolved.length) })}
                  </Text>
                </Pressable>
              )}
              {unfolded &&
                resolved.map((thread) => (
                  <View
                    key={thread.thread}
                    onLayout={(e) => placed(thread.thread, e.nativeEvent.layout.y)}
                  >
                    <ThreadCard
                      thread={thread}
                      at={passagesAt ? passagesAt.get(thread.thread) : undefined}
                      onShow={onShow ?? null}
                      {...shared}
                    />
                  </View>
                ))}
            </>
          )}
          {onNewComments && (
            <Pressable
              testID="comments-new-comments"
              accessibilityRole="link"
              accessibilityState={{ disabled: anySending }}
              disabled={anySending}
              onPress={onNewComments}
              style={({ pressed }) => [styles.link, pressed && styles.dimmed]}
            >
              <Text style={styles.linkLabel}>{said.newTitle} ›</Text>
            </Pressable>
          )}
        </View>
      </ScrollView>
    </>
  );
}

type Shared = {
  tools: PagesTools;
  page: CommentsPage;
  viewer: Viewer;
  names: (id: IdentityId) => string;
  live: () => boolean;
  onChanged: () => void;
  /** A box starts or stops sending (`CommentsSheet` stays meanwhile). */
  onSending: (now: boolean) => void;
  /** Any box of the sheet is sending. */
  sending: boolean;
  pages: readonly LinkablePage[] | null;
  onLink: (to: CommentLink) => void;
};

/** A passage's text, dimmed, as a comment's quote shows it. */
function QuoteShown({ quote }: { quote: QuoteText }) {
  const styles = useStyles();
  return (
    <Text style={styles.quote} numberOfLines={3}>
      “{shownText(quote.exact)}”
    </Text>
  );
}

/**
 * One thread: its pill, its passage, its first comment with Resolve or
 * Open again, its replies, and Reply….
 */
function ThreadCard({
  thread,
  at,
  onShow,
  ...shared
}: {
  thread: Thread;
  /** Where its passage is in the page on screen: null for not there now, undefined for can't tell. */
  at: number | null | undefined;
  onShow: ((thread: string) => void) | null;
} & Shared) {
  const styles = useStyles();
  const { tools, page, viewer, live, onChanged } = shared;
  const { ctx, library, words } = tools;
  const said = words.comments;
  const rules = library.comments.rules;
  const quote = rules.quoteOf(thread);
  const [replying, setReplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pill = rules.pillOf(thread, viewer);
  const first = thread.first.state;
  const resolve = (resolved: boolean) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void (async () => {
      if (!live()) throw new NeedsConnection();
      await library.comments.resolveThread(ctx, thread.thread, resolved);
      onChanged();
    })()
      .catch((caught: unknown) => setError(commentMessage(words, caught)))
      .finally(() => setBusy(false));
  };
  return (
    <View
      testID={`comments-thread-${thread.thread}`}
      accessibilityLabel={said.thread}
      style={[styles.card, thread.resolved && styles.resolvedCard]}
    >
      {(pill || thread.beforeUnpublish) && (
        <View style={styles.pills}>
          {pill && (
            <Text
              style={styles.pill}
              accessibilityHint={pill === 'Editors' ? said.pillEditorsHint : said.pillReadersHint}
            >
              {pill === 'Editors' ? said.pillEditors : said.pillReaders}
            </Text>
          )}
          {thread.beforeUnpublish && <Text style={styles.small}>{said.beforeUnpublish}</Text>}
        </View>
      )}
      {quote && (
        <View style={styles.passage}>
          <QuoteShown quote={quote} />
          {at === null && <Text style={styles.small}>{said.passageGone}</Text>}
          {typeof at === 'number' && onShow && (
            <Pressable
              testID={`comments-show-${thread.thread}`}
              accessibilityRole="button"
              accessibilityState={{ disabled: shared.sending }}
              disabled={shared.sending}
              onPress={() => onShow(thread.thread)}
              style={({ pressed }) => [styles.textButton, pressed && styles.dimmed]}
            >
              <Text style={styles.textButtonLabel}>{said.show}</Text>
            </Pressable>
          )}
        </View>
      )}
      <CommentItem
        comment={thread.first}
        audience={thread.audience}
        {...shared}
        resolve={
          rules.canResolve(thread, viewer)
            ? { resolved: thread.resolved !== null, busy, onResolve: resolve }
            : null
        }
      />
      {thread.replies.length > 0 && (
        <View style={styles.replies}>
          {thread.replies.map((reply) => (
            <CommentItem
              key={reply.commentId}
              comment={reply}
              audience={thread.audience}
              {...shared}
              resolve={null}
            />
          ))}
        </View>
      )}
      {error && <Text style={styles.problem}>{error}</Text>}
      {rules.canReply(thread, viewer) &&
        first.kind === 'opened' &&
        (replying ? (
          <CommentBox
            tools={tools}
            unsent={unsentKey(page, `reply ${thread.thread}`)}
            onBusy={shared.onSending}
            anySending={shared.sending}
            label={boxLabel(words, thread.audience, 'reply')}
            action={said.reply}
            autoFocus
            testID={`comments-reply-box-${thread.thread}`}
            onCancel={() => setReplying(false)}
            send={async (text) => {
              if (!live()) throw new NeedsConnection();
              if (!page.region) throw new StillOpening();
              await library.comments.addComment(
                ctx,
                {
                  spaceId: page.spaceId,
                  pageId: page.pageId,
                  region: page.region,
                  version: page.version,
                },
                {
                  // A reply takes its thread's audience, from its first comment as opened.
                  audience: first.payload.audience,
                  text,
                  reply: { thread: thread.thread, threadAuthor: first.authorId },
                },
              );
              setReplying(false);
              onChanged();
            }}
          />
        ) : (
          <Pressable
            testID={`comments-reply-${thread.thread}`}
            accessibilityRole="button"
            accessibilityState={{ disabled: shared.sending }}
            disabled={shared.sending}
            onPress={() => setReplying(true)}
            style={({ pressed }) => [styles.textButton, pressed && styles.dimmed]}
          >
            <Text style={styles.textButtonLabel}>{said.replyOpen}</Text>
          </Pressable>
        ))}
    </View>
  );
}

/** One comment: who wrote it and when, its text, its menu, and for a first comment Resolve. */
function CommentItem({
  comment,
  audience,
  tools,
  page,
  viewer,
  names,
  live,
  onChanged,
  onSending,
  sending,
  resolve,
  pages,
  onLink,
}: {
  comment: Comment;
  audience: 'draft' | 'published';
  resolve: { resolved: boolean; busy: boolean; onResolve: (resolved: boolean) => void } | null;
} & Shared) {
  const colors = useColors();
  const styles = useStyles();
  const { ctx, library, words } = tools;
  const said = words.comments;
  const rules = library.comments.rules;
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { state } = comment;
  const author = rules.authorOf(comment);
  const signed = rules.shownAuthor(comment);
  const mayEdit = rules.canEdit(comment, viewer);
  const mayDelete = rules.canDelete(comment, viewer);
  const remove = () => {
    setError(null);
    void (async () => {
      if (!live()) throw new NeedsConnection();
      await library.comments.deleteComment(ctx, comment.commentId);
      onChanged();
    })().catch((caught: unknown) => setError(commentMessage(words, caught)));
  };
  // The comment's actions, as the web's menu has them: Edit for its author, Delete for its author and owners.
  const actions = () =>
    Alert.alert(said.actions, undefined, [
      ...(mayEdit ? [{ text: said.edit, onPress: () => setEditing(true) }] : []),
      ...(mayDelete ? [{ text: said.delete, style: 'destructive' as const, onPress: remove }] : []),
      { text: words.edit.cancel, style: 'cancel' as const },
    ]);
  const by =
    author === null ? said.deleted : signed === null ? said.someone : names(signed as IdentityId);
  return (
    <View style={styles.comment} testID={`comment-${comment.commentId}`}>
      <View style={styles.row}>
        <Text style={styles.meta} numberOfLines={2}>
          <Text style={styles.author}>{by}</Text>
          {author !== null && ` · ${commentTime(comment.createdAt)}`}
          {(state.kind === 'opened' || state.kind === 'newer-format') &&
            state.edited &&
            ` ${said.edited}`}
        </Text>
        {resolve && (
          <Pressable
            testID={`comment-resolve-${comment.commentId}`}
            accessibilityRole="button"
            accessibilityLabel={resolve.resolved ? said.openAgain : said.resolve}
            accessibilityState={{ busy: resolve.busy, disabled: sending }}
            disabled={sending}
            onPress={() => resolve.onResolve(!resolve.resolved)}
            hitSlop={6}
            style={({ pressed }) => [
              styles.icon,
              (pressed || resolve.busy || sending) && styles.dimmed,
            ]}
          >
            <Ionicons
              name={resolve.resolved ? 'refresh' : 'checkmark'}
              size={18}
              color={colors.foreground}
            />
          </Pressable>
        )}
        {(mayEdit || mayDelete) && (
          <Pressable
            testID={`comment-actions-${comment.commentId}`}
            accessibilityRole="button"
            accessibilityLabel={said.actions}
            accessibilityState={{ disabled: sending }}
            disabled={sending}
            onPress={actions}
            hitSlop={6}
            style={({ pressed }) => [styles.icon, (pressed || sending) && styles.dimmed]}
          >
            <Ionicons name="ellipsis-horizontal" size={18} color={colors.foreground} />
          </Pressable>
        )}
      </View>
      {state.kind === 'opened' &&
        (editing ? (
          <CommentBox
            tools={tools}
            unsent={unsentKey(page, `edit ${comment.commentId}`)}
            onBusy={onSending}
            anySending={sending}
            initial={state.payload.text}
            label={boxLabel(words, audience, 'comment')}
            action={said.save}
            autoFocus
            testID={`comment-edit-box-${comment.commentId}`}
            onCancel={() => setEditing(false)}
            send={async (text) => {
              if (!live()) throw new NeedsConnection();
              await library.comments.editComment(
                ctx,
                { ...page, region: page.region ?? state.region },
                { commentId: comment.commentId, state },
                text,
              );
              setEditing(false);
              onChanged();
            }}
          />
        ) : (
          <CommentText
            tools={tools}
            text={state.payload.text}
            spaceId={page.spaceId}
            pageId={page.pageId}
            pages={pages}
            onLink={onLink}
          />
        ))}
      {state.kind === 'newer-format' && <Text style={styles.note}>{said.newerFormat}</Text>}
      {state.kind === 'unreadable' && <Text style={styles.note}>{said.unreadableComment}</Text>}
      {error && <Text style={styles.problem}>{error}</Text>}
    </View>
  );
}

/**
 * A box for a comment, a reply or an edit, saying whom it is for. It keeps
 * what is typed for its page, view and box only (`unsent`), in memory, as
 * the web's does. Its button sends it.
 */
function CommentBox({
  tools,
  unsent: box,
  initial = '',
  label,
  action,
  autoFocus = false,
  focusOn = null,
  onBusy,
  anySending = false,
  quote,
  onCancel,
  send,
  testID,
}: {
  tools: PagesTools;
  unsent: string;
  initial?: string;
  label: string;
  action: string;
  autoFocus?: boolean;
  /** Changes whenever the box should take the focus, as after a passage is chosen. */
  focusOn?: string | null;
  /** Told as it starts and ends sending. */
  onBusy?: (busy: boolean) => void;
  /** Any box of the sheet is sending, this one or another. */
  anySending?: boolean;
  quote?: ReactNode;
  onCancel?: () => void;
  send: (text: string) => Promise<void>;
  testID: string;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { ctx, words, library } = tools;
  const [text, setText] = useState(() => unsent.get(ctx, box) || initial);
  const [busy, setBusyHere] = useState(false);
  const setBusy = (now: boolean) => {
    setBusyHere(now);
    onBusy?.(now);
  };
  // Every box waits while any comment of the sheet is on its way, its own
  // or another's, whatever reaches it: touch, keyboard or a screen reader.
  const held = busy || anySending;
  // A box come back while a send ran (as its thread moved) shows what that
  // send left once it is done; one opened before keeps what is typed in it.
  const cameDuring = useRef(anySending);
  useEffect(() => {
    if (anySending || !cameDuring.current) return;
    cameDuring.current = false;
    setText(unsent.get(ctx, box) || initial);
  }, [anySending]);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const focused = useRef(focusOn);
  useEffect(() => {
    if (focusOn === focused.current) return;
    focused.current = focusOn;
    if (focusOn) input.current?.focus();
  }, [focusOn]);
  const change = (next: string) => {
    // Typing is someone using the app, as in the editor: the idle lock waits.
    noteActivity();
    setText(next);
    unsent.set(ctx, box, next === initial ? '' : next);
  };
  const empty = text.trim() === '';
  const submit = () => {
    if (empty || held) return;
    const problem = textProblem(words, text, library.comments);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    void send(text)
      .then(() => {
        unsent.set(ctx, box, '');
        setText('');
      })
      .catch((caught: unknown) => setError(commentMessage(words, caught)))
      .finally(() => setBusy(false));
  };
  return (
    <View style={styles.box}>
      {quote}
      <TextInput
        ref={input}
        testID={testID}
        accessibilityLabel={label}
        placeholder={label}
        placeholderTextColor={colors.muted}
        value={text}
        onChangeText={change}
        multiline
        autoFocus={autoFocus}
        editable={!held}
        maxLength={20_000}
        style={styles.input}
      />
      {error && <Text style={styles.problem}>{error}</Text>}
      <View style={styles.boxButtons}>
        {onCancel && (
          <Pressable
            testID={`${testID}-cancel`}
            accessibilityRole="button"
            // Not while sending: the box would go, and come back as if nothing were on its way.
            accessibilityState={{ disabled: held }}
            disabled={held}
            onPress={onCancel}
            style={({ pressed }) => [styles.quietButton, (pressed || held) && styles.dimmed]}
          >
            <Text style={styles.quietLabel}>{words.edit.cancel}</Text>
          </Pressable>
        )}
        <Pressable
          testID={`${testID}-send`}
          accessibilityRole="button"
          accessibilityState={{ disabled: empty || held, busy }}
          disabled={empty || held}
          onPress={submit}
          style={({ pressed }) => [styles.sendButton, (pressed || empty || held) && styles.dimmed]}
        >
          {busy ? (
            <ActivityIndicator color={colors.onPrimary} />
          ) : (
            <Text style={styles.sendLabel}>{action}</Text>
          )}
        </Pressable>
      </View>
    </View>
  );
}

const useStyles = themed((colors) => ({
  sheet: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.small,
    paddingHorizontal: space.medium,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  title: { flex: 1, fontSize: 18, fontWeight: '800', color: colors.foreground },
  close: { padding: 4 },
  list: { padding: space.medium, gap: 12 },
  titleCount: { fontWeight: '700', color: colors.muted },
  note: { fontSize: 15, color: colors.muted },
  problem: { fontSize: 14, color: colors.problem },
  small: { fontSize: 13, color: colors.muted },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  icon: { padding: 4 },
  dimmed: { opacity: 0.55 },
  card: {
    gap: 8,
    padding: 12,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  resolvedCard: { opacity: 0.8 },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
  pill: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.muted,
    backgroundColor: colors.background,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
    overflow: 'hidden',
  },
  passage: { gap: 4 },
  quote: {
    flex: 1,
    fontSize: 14,
    color: colors.muted,
    borderLeftWidth: 2,
    borderLeftColor: colors.border,
    paddingLeft: 8,
  },
  replies: { gap: 8, borderLeftWidth: 2, borderLeftColor: colors.border, paddingLeft: 12 },
  comment: { gap: 4 },
  meta: { flex: 1, fontSize: 13, color: colors.muted },
  author: { fontWeight: '700', color: colors.foreground },
  textButton: { alignSelf: 'flex-start', paddingVertical: 4 },
  textButtonLabel: { fontSize: 15, fontWeight: '700', color: colors.muted },
  fold: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 4 },
  foldLabel: { fontSize: 15, fontWeight: '700', color: colors.muted },
  link: { alignSelf: 'flex-start', paddingVertical: 8 },
  linkLabel: { fontSize: 15, fontWeight: '700', color: colors.primary },
  box: { gap: 8 },
  input: {
    minHeight: 44,
    maxHeight: 200,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    color: colors.foreground,
    textAlignVertical: 'top',
  },
  boxButtons: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  quietButton: { paddingHorizontal: 12, paddingVertical: 8 },
  quietLabel: { fontSize: 15, fontWeight: '600', color: colors.foreground },
  sendButton: {
    minWidth: 88,
    alignItems: 'center',
    borderRadius: 10,
    backgroundColor: colors.primary,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  sendLabel: { fontSize: 15, fontWeight: '700', color: colors.onPrimary },
}));
