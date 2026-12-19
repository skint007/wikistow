import { Fragment, useMemo, type ReactNode } from 'react';
import { Platform, ScrollView, Text, View } from 'react-native';
import {
  commentBlocks,
  type CommentBlock,
  type CommentLink,
  type CommentRun,
} from '../comment-markdown';
import { shown } from '../pages';
import { themed } from '../theme';
import type { Words } from '../words';
import type { PagesTools } from './PagesTab';

/** Text as written, its line breaks and tabs kept, anything unsafe shown by its code point. */
export const shownText = (text: string) =>
  text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.split('\t').map(shown).join('\t'))
    .join('\n');

type Said = Words['commentMarkdown'];

/**
 * A comment's text (#1339), drawn as the web's `CommentText` draws it
 * (ADR 0014, decision 4): Markdown without raw HTML, images or anything
 * that loads; each wikilink a link to the page it names among `pages`,
 * the pages the viewer can open, by title. A link goes where `onLink`
 * takes it; none, where nothing may follow one now.
 */
export function CommentText({
  tools,
  text,
  spaceId,
  pageId,
  pages,
  onLink,
}: {
  tools: PagesTools;
  text: string;
  spaceId: string;
  pageId: string;
  /** The pages the viewer can open in the space (`linkablePages`), or null until known. */
  pages: readonly { id: string; title: string | null; folders: readonly string[] }[] | null;
  onLink: (to: CommentLink) => void;
}) {
  const styles = useStyles();
  const { library, server, words } = tools;
  const blocks = useMemo(
    () =>
      commentBlocks(
        library.reader.commentTree(text, {
          pages,
          selfId: pageId,
          spaceOf: () => spaceId as never,
        }),
        server,
        { spaceId, pageId },
      ),
    [library, text, pages, pageId, spaceId, server],
  );
  const draw = { styles, said: words.commentMarkdown, onLink };
  return <View style={styles.text}>{blocks.map((block, at) => drawBlock(block, at, draw))}</View>;
}

type Draw = {
  styles: ReturnType<typeof useStyles>;
  said: Said;
  onLink: (to: CommentLink) => void;
};

function drawBlock(block: CommentBlock, key: number, draw: Draw): ReactNode {
  const { styles, said } = draw;
  switch (block.kind) {
    case 'paragraph':
      return (
        <Text key={key} selectable style={styles.line}>
          {drawRuns(block.runs, draw)}
        </Text>
      );
    case 'heading':
      return (
        <Text key={key} selectable style={[styles.line, styles.heading]} accessibilityRole="header">
          {drawRuns(block.runs, draw)}
        </Text>
      );
    case 'code':
      return (
        <ScrollView key={key} horizontal style={styles.codeBlock}>
          <Text selectable style={styles.codeText}>
            {shownText(block.text)}
          </Text>
        </ScrollView>
      );
    case 'quote':
      return (
        <View key={key} style={styles.quote}>
          {block.blocks.map((inner, at) => drawBlock(inner, at, draw))}
        </View>
      );
    case 'list':
      return (
        <View key={key} style={styles.list}>
          {block.items.map((item, at) => (
            <View key={at} style={styles.item}>
              {/* Its number, or its bullet, as the web's lists keep them for tasks too. */}
              <Text style={styles.marker}>{block.ordered ? `${block.start + at}.` : '•'}</Text>
              {/* A task's box is drawn, never live, as the web's comments draw it. */}
              {item.checked !== null && (
                <Text
                  style={styles.marker}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: item.checked }}
                >
                  {item.checked ? '☑' : '☐'}
                </Text>
              )}
              <View style={styles.itemBody}>
                {item.blocks.map((inner, n) => drawBlock(inner, n, draw))}
              </View>
            </View>
          ))}
        </View>
      );
    case 'rule':
      return <View key={key} style={styles.rule} />;
    case 'table':
      // A wide table scrolls sideways in its own box, as the web's does.
      return (
        <ScrollView key={key} horizontal style={styles.table}>
          <View>
            {block.rows.map((row, at) => (
              <View
                key={at}
                style={[
                  styles.tableRow,
                  // The header's width, a short row's missing cells left empty.
                  { width: block.columns * CELL },
                  at > 0 && styles.tableRule,
                ]}
              >
                {row.map((cell, n) => (
                  <Text
                    key={n}
                    selectable
                    style={[styles.line, styles.cell, at === 0 && styles.headCell]}
                  >
                    {drawRuns(cell, draw)}
                  </Text>
                ))}
              </View>
            ))}
          </View>
        </ScrollView>
      );
    case 'notes':
      return (
        <View key={key} style={styles.notes} accessibilityLabel={said.footnotes}>
          <Text style={styles.notesTitle} accessibilityRole="header">
            {said.footnotes}
          </Text>
          {block.notes.map((note) => (
            <View key={note.n} style={styles.item}>
              <Text style={styles.marker}>{`${note.n}.`}</Text>
              <View style={styles.itemBody}>
                {note.blocks.map((inner, n) => drawBlock(inner, n, draw))}
              </View>
            </View>
          ))}
        </View>
      );
  }
}

function drawRuns(runs: readonly CommentRun[], draw: Draw): ReactNode {
  const { styles, said, onLink } = draw;
  return runs.map((run, at) => {
    switch (run.kind) {
      case 'text':
        return <Fragment key={at}>{shownText(run.text)}</Fragment>;
      case 'strong':
        return (
          <Text key={at} style={styles.strong}>
            {drawRuns(run.runs, draw)}
          </Text>
        );
      case 'emphasis':
        return (
          <Text key={at} style={styles.emphasis}>
            {drawRuns(run.runs, draw)}
          </Text>
        );
      case 'delete':
        return (
          <Text key={at} style={styles.delete}>
            {drawRuns(run.runs, draw)}
          </Text>
        );
      case 'code':
        return (
          <Text key={at} style={styles.code}>
            {shownText(run.text)}
          </Text>
        );
      case 'break':
        return <Fragment key={at}>{'\n'}</Fragment>;
      case 'image':
        return (
          <Text key={at} style={styles.image}>
            [{shownText(run.alt ?? said.image)}]
          </Text>
        );
      case 'note':
        return (
          <Text key={at} style={styles.noteRef}>
            [{run.n}]
          </Text>
        );
      case 'link':
        return (
          <Text
            key={at}
            style={styles.link}
            accessibilityRole="link"
            onPress={() => onLink(run.to)}
          >
            {drawRuns(run.runs, draw)}
          </Text>
        );
    }
  });
}

const mono = Platform.select({ ios: 'Menlo', default: 'monospace' });
/** Every table cell's width, so each column lines up under its heading. */
const CELL = 140;

const useStyles = themed((colors) => ({
  text: { gap: 8 },
  line: { fontSize: 16, lineHeight: 22, color: colors.foreground },
  heading: { fontWeight: '800' },
  strong: { fontWeight: '700' },
  emphasis: { fontStyle: 'italic' },
  delete: { textDecorationLine: 'line-through' },
  code: {
    fontFamily: mono,
    fontSize: 14,
    backgroundColor: colors.background,
    color: colors.foreground,
  },
  codeBlock: {
    backgroundColor: colors.background,
    borderRadius: 8,
    padding: 8,
  },
  codeText: { fontFamily: mono, fontSize: 14, lineHeight: 20, color: colors.foreground },
  quote: {
    borderStartWidth: 3,
    borderStartColor: colors.border,
    paddingStart: 10,
    gap: 8,
  },
  list: { gap: 4 },
  item: { flexDirection: 'row', gap: 6 },
  marker: { fontSize: 16, lineHeight: 22, color: colors.muted, minWidth: 18 },
  itemBody: { flex: 1, gap: 4 },
  rule: { height: 1, backgroundColor: colors.border },
  table: { borderWidth: 1, borderColor: colors.border, borderRadius: 8 },
  tableRow: { flexDirection: 'row' },
  tableRule: { borderTopWidth: 1, borderTopColor: colors.border },
  cell: { paddingHorizontal: 8, paddingVertical: 4, width: CELL },
  headCell: { fontWeight: '700' },
  notes: { gap: 4, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 6 },
  notesTitle: { fontSize: 13, fontWeight: '700', color: colors.muted },
  image: { color: colors.muted },
  noteRef: { fontSize: 12, color: colors.primary },
  link: { color: colors.primary, textDecorationLine: 'underline' },
}));
