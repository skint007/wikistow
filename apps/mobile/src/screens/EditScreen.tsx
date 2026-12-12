import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQueryClient } from '@tanstack/react-query';
import type { AttachmentRef, LinkablePage, RevisionId } from '@wikistow/client';
import type { PageId, SpaceId } from '@wikistow/contracts';
import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import { type ComponentRef, useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { phoneLanguage } from '../device';
import { EditSession, type EditBase } from '../editing';
import { pageAddress } from '../pages';
import { colors, space } from '../theme';
import { catalogFor } from '../words';
import { Button, Problem } from './parts';
import type { PagesParams, PagesTools } from './PagesTab';

/** The editor page, built by `apps/mobile-editor` into one file. */
const EDITOR = require('../../assets/editor/index.html') as number;

/**
 * Where the editor page says it is: an address no request can reach (the
 * page's CSP allows none), but not an opaque one, so its Markdown worker
 * can start from a `blob:`.
 */
const EDITOR_BASE = 'https://editor.wikistow.invalid/';

/** The largest image the editor is given, as the reader's (`PagesTab.tsx`). */
const IMAGE_LIMIT = 8 * 1024 * 1024;

let editorHtml: Promise<string> | null = null;
function loadEditor(): Promise<string> {
  editorHtml ??= (async () => {
    const asset = Asset.fromModule(EDITOR);
    await asset.downloadAsync();
    if (!asset.localUri) throw new Error('The editor is missing');
    return new File(asset.localUri).text();
  })();
  editorHtml.catch(() => {
    editorHtml = null;
  });
  return editorHtml;
}

/** What the editor opens on: the draft, from the server, and what its wikilinks may name. */
type Prepared =
  | {
      kind: 'draft';
      ref: { spaceId: SpaceId; pageId: PageId };
      base: EditBase;
      attachments: AttachmentRef[];
      pages: LinkablePage[] | null;
      table: [string, string][];
    }
  /** Saved by a newer version of WikiStow, or not this person's to edit. */
  | { kind: 'newer' | 'readOnly' };

async function prepare(tools: PagesTools, pageId: PageId): Promise<Prepared> {
  const { ctx, library } = tools;
  const info = await library.loadPage(ctx, pageId);
  const draftHead = info.heads.draftHead as RevisionId | null;
  if (info.role === 'reader' || !draftHead) return { kind: 'readOnly' };
  const ref = { spaceId: info.spaceId, pageId };
  // From the server, not what's kept: the draft edits build on is the newest.
  const revision = await library.openRevisionOf(ctx, ref, 'draft', draftHead, { fresh: true });
  if (revision.opened.kind !== 'current') return { kind: 'newer' };
  const { payload } = revision.opened;
  const tree = await library.loadTree(ctx, info.spaceId).catch(() => null);
  const { reader } = library;
  const table = reader.linkTableOf({ extensions: payload.extensions as never });
  return {
    kind: 'draft',
    ref,
    base: { revisionId: draftHead, region: revision.region, payload },
    attachments: payload.attachments,
    pages: tree ? reader.linkablePages(tree) : null,
    table: [...table],
  };
}

const base64 = (bytes: Uint8Array): string => {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
};

type Message =
  | { type: 'ready' }
  | { type: 'changed'; markdown: string }
  | { type: 'attachment'; id: string };

type Props = NativeStackScreenProps<PagesParams, 'Edit'> & { tools: PagesTools };

/**
 * A page's draft in the web app's editor (`apps/mobile-editor`), in a
 * WebView with script: the source and visual editors, and Properties.
 * Saved as drafts as the web saves them (`EditSession`), online only.
 */
export function EditScreen({ route, navigation, tools }: Props) {
  const { pageId } = route.params;
  const { words, library, ctx, server, openInBrowser, connection } = tools;
  const queries = useQueryClient();
  const [html, setHtml] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [failed, setFailed] = useState(false);
  const [status, setStatus] = useState<EditSession['status']>('saved');
  const session = useRef<EditSession | null>(null);
  const view = useRef<ComponentRef<typeof WebView>>(null);

  const open = useCallback(() => {
    setFailed(false);
    void Promise.all([loadEditor(), prepare(tools, pageId)]).then(
      ([page, draft]) => {
        if (draft.kind === 'draft') {
          session.current = new EditSession(
            library.editing,
            draft.base,
            (input) => library.saveDraft(ctx, { page: draft.ref, ...input }),
            setStatus,
          );
        }
        setHtml(page);
        setPrepared(draft);
      },
      () => setFailed(true),
    );
  }, [tools, pageId, library, ctx]);
  useEffect(open, [open]);

  // Back online, what failed is saved again.
  useEffect(
    () =>
      connection.subscribe(() => {
        if (connection.get().online && session.current?.status === 'error') {
          void session.current.retry();
        }
      }),
    [connection],
  );

  // Leaving saves what's waiting; what still isn't saved is asked about.
  useEffect(
    () =>
      navigation.addListener('beforeRemove', (event) => {
        const editing = session.current;
        const done = () =>
          editing === null || (editing.unsaved() === null && editing.status === 'saved');
        if (done()) return;
        event.preventDefault();
        void editing?.flush().then(() => {
          const leave = () => navigation.dispatch(event.data.action);
          if (done()) return leave();
          Alert.alert(words.edit.error, words.edit.leaveUnsaved, [
            { text: words.edit.cancel, style: 'cancel' },
            { text: words.edit.discard, style: 'destructive', onPress: leave },
          ]);
        });
      }),
    [navigation, words],
  );
  // What was saved shows on the page once it is back.
  useEffect(
    () => () => {
      void queries.invalidateQueries({ queryKey: ['page'] });
    },
    [queries],
  );

  useEffect(() => {
    navigation.setOptions({ title: words.edit.edit });
  }, [navigation, words]);

  const post = (message: unknown) => {
    const text = JSON.stringify(JSON.stringify(message));
    view.current?.injectJavaScript(`window.wikistowReceive(${text}); true;`);
  };

  const image = async (id: string): Promise<string | null> => {
    if (prepared?.kind !== 'draft') return null;
    const attachment = prepared.attachments.find((each) => each.id === id);
    if (!attachment || attachment.size > IMAGE_LIMIT) return null;
    try {
      const bytes = await library.readAttachment(ctx, prepared.ref, 'draft', attachment);
      if (bytes.length > IMAGE_LIMIT) return null;
      return `data:${attachment.mediaType};base64,${base64(bytes)}`;
    } catch {
      return null;
    }
  };

  const take = (event: WebViewMessageEvent) => {
    if (prepared?.kind !== 'draft') return;
    const message = JSON.parse(event.nativeEvent.data) as Message;
    if (message.type === 'ready') {
      post({
        type: 'open',
        opening: {
          page: prepared.ref,
          markdown: prepared.base.payload.markdown,
          attachments: prepared.attachments,
          pages: prepared.pages,
          table: prepared.table,
          language: catalogFor(phoneLanguage()),
        },
      });
    } else if (message.type === 'changed') {
      session.current?.edit(message.markdown);
    } else if (message.type === 'attachment') {
      void image(message.id).then((url) => post({ type: 'attachment', id: message.id, url }));
    }
  };

  const inBrowser = () =>
    void openInBrowser(pageAddress(server, route.params.spaceId, pageId)).catch(() => {});

  if (failed) {
    return (
      <ScrollView contentContainerStyle={styles.middle}>
        <Problem>{words.edit.error}</Problem>
        <Button label={words.unlock.retry} onPress={open} />
      </ScrollView>
    );
  }
  if (!html || !prepared) {
    return (
      <View style={styles.middle}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }
  if (prepared.kind !== 'draft') {
    return (
      <ScrollView contentContainerStyle={styles.middle}>
        <Text style={styles.hint}>{words.pages.newerFormat}</Text>
        <Button label={words.unlock.openBrowser} onPress={inBrowser} />
      </ScrollView>
    );
  }
  const stopped = status === 'conflict' || status === 'error' || status === 'too-large';
  const said =
    status === 'conflict'
      ? words.edit.conflictMine
      : status === 'too-large'
        ? words.edit.tooLarge
        : words.edit[status];
  return (
    <View style={styles.grow}>
      <View style={[styles.status, stopped && styles.stopped]} testID="edit-status">
        <Text style={[styles.statusText, stopped && styles.stoppedText]}>{said}</Text>
        {status === 'error' && (
          <Button label={words.unlock.retry} quiet onPress={() => void session.current?.retry()} />
        )}
        {status === 'conflict' && (
          <Button label={words.unlock.openBrowser} quiet onPress={inBrowser} />
        )}
      </View>
      <WebView
        ref={view}
        testID="page-editor"
        style={styles.grow}
        source={{ html, baseUrl: EDITOR_BASE }}
        originWhitelist={[EDITOR_BASE.slice(0, -1)]}
        onShouldStartLoadWithRequest={({ url }) =>
          url.startsWith(EDITOR_BASE) || url === 'about:blank'
        }
        onMessage={take}
        setSupportMultipleWindows={false}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, backgroundColor: colors.background },
  middle: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.edge,
    gap: space.medium,
  },
  hint: { color: colors.muted, fontSize: 15, textAlign: 'center' },
  status: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.small,
    paddingHorizontal: space.medium,
    paddingVertical: 6,
  },
  stopped: { backgroundColor: colors.card },
  statusText: { flex: 1, color: colors.muted, fontSize: 13 },
  stoppedText: { color: colors.foreground },
});
