// An assistant's reply (#1274), as the web's `ReplyText` reads it (#879):
// Markdown read as a comment is (`readComment`: GitHub's syntax and
// wikilinks, no raw HTML, math or alerts), drawn natively, so nothing in it
// loads or runs. Raw HTML and images show as their text. A wikilink to a
// page the assistant's spaces hold, by title, opens it; a web address
// opens in the browser; anything else is its text. Code and tables wider
// than the screen scroll sideways in their own box.
import { memo, type ReactNode } from 'react';
import { Platform, ScrollView, Text, View } from 'react-native';
import { space, themed } from '../theme';
import { useStyles as useParts } from './sharing-parts';

/** The mdast nodes drawn here, loosely: only what is read of each. */
export type MdNode = {
  type: string;
  value?: string;
  depth?: number;
  ordered?: boolean | null;
  start?: number | null;
  checked?: boolean | null;
  url?: string;
  alt?: string | null;
  label?: string | null;
  heading?: string | null;
  unsupported?: string | null;
  source?: string;
  identifier?: string;
  align?: (string | null)[] | null;
  children?: MdNode[];
};

/** Where a reply's links go. */
export type ReplyLinks = {
  /** The page a wikilink means, at the heading it names, or null when it stays its text. */
  page: (node: MdNode) => { spaceId: string; pageId: string; heading?: string } | null;
  openPage: (page: { spaceId: string; pageId: string; heading?: string }) => void;
  openUrl: (url: string) => void;
  /** The reply's link definitions, by identifier, for reference-style links. */
  definitions?: ReadonlyMap<string, string>;
};

/** Addresses opened in the browser: the web's, and mail. Anything else is its text. */
const OPENED = /^(https?:|mailto:)/i;

type Look = { styles: ReturnType<typeof useStyles>; parts: ReturnType<typeof useParts> };

export const ReplyMarkdown = memo(function ReplyMarkdown({
  root,
  links: given,
}: {
  /** The reply as read (`readComment`). */
  root: MdNode;
  links: ReplyLinks;
}) {
  const look: Look = { styles: useStyles(), parts: useParts() };
  // Reference-style links (`[text][id]`) take their address from the reply's definitions.
  const definitions = new Map<string, string>();
  const collect = (node: MdNode) => {
    if (node.type === 'definition' && node.identifier && node.url !== undefined) {
      if (!definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
    }
    node.children?.forEach(collect);
  };
  collect(root);
  const links = { ...given, definitions };
  return (
    <View style={look.styles.blocks}>
      {(root.children ?? []).map((node, index) => block(node, index, links, look))}
    </View>
  );
});

function block(node: MdNode, key: number, links: ReplyLinks, look: Look): ReactNode {
  const { styles, parts } = look;
  const children = node.children ?? [];
  switch (node.type) {
    case 'heading':
      return (
        <Text key={key} style={[parts.line, parts.bold]} accessibilityRole="header">
          {inline(children, links, look)}
        </Text>
      );
    case 'paragraph':
      return (
        <Text key={key} style={parts.line} selectable>
          {inline(children, links, look)}
        </Text>
      );
    case 'blockquote':
      return (
        <View key={key} style={styles.quote}>
          {children.map((child, at) => block(child, at, links, look))}
        </View>
      );
    case 'list':
      return (
        <View key={key} style={styles.list}>
          {children.map((item, index) => (
            <View key={index} style={styles.item}>
              <Text style={parts.line}>
                {item.checked === true
                  ? '☑'
                  : item.checked === false
                    ? '☐'
                    : node.ordered
                      ? `${(node.start ?? 1) + index}.`
                      : '•'}
              </Text>
              <View style={styles.itemBody}>
                {(item.children ?? []).map((child, at) => block(child, at, links, look))}
              </View>
            </View>
          ))}
        </View>
      );
    case 'code':
      return (
        <ScrollView key={key} horizontal style={styles.code}>
          <Text selectable style={[parts.mono, styles.codeText]}>
            {node.value ?? ''}
          </Text>
        </ScrollView>
      );
    case 'thematicBreak':
      return <View key={key} style={styles.rule} />;
    case 'table':
      return (
        <ScrollView key={key} horizontal>
          <View style={styles.table}>
            {children.map((row, at) => (
              <View key={at} style={styles.tableRow}>
                {(row.children ?? []).map((cell, column) => (
                  <View key={column} style={[styles.cell, at === 0 && styles.headCell]}>
                    <Text style={[parts.line, at === 0 && parts.bold]} selectable>
                      {inline(cell.children, links, look)}
                    </Text>
                  </View>
                ))}
              </View>
            ))}
          </View>
        </ScrollView>
      );
    case 'html':
      return (
        <Text key={key} style={parts.line} selectable>
          {node.value ?? ''}
        </Text>
      );
    case 'definition':
      return null;
    case 'footnoteDefinition':
      return (
        <View key={key} style={styles.item}>
          <Text style={parts.small}>{`[${node.label ?? ''}]`}</Text>
          <View style={styles.itemBody}>
            {children.map((child, at) => block(child, at, links, look))}
          </View>
        </View>
      );
    default:
      return node.children ? (
        <Text key={key} style={parts.line} selectable>
          {inline(children, links, look)}
        </Text>
      ) : node.value ? (
        <Text key={key} style={parts.line} selectable>
          {node.value}
        </Text>
      ) : null;
  }
}

function inline(nodes: MdNode[] | undefined, links: ReplyLinks, look: Look): ReactNode[] {
  const { styles, parts } = look;
  return (nodes ?? []).map((node, index) => {
    switch (node.type) {
      case 'text':
      case 'html':
        return node.value ?? '';
      case 'inlineCode':
        return (
          <Text key={index} style={styles.inlineCode}>
            {node.value}
          </Text>
        );
      case 'strong':
        return (
          <Text key={index} style={parts.bold}>
            {inline(node.children, links, look)}
          </Text>
        );
      case 'emphasis':
        return (
          <Text key={index} style={styles.italic}>
            {inline(node.children, links, look)}
          </Text>
        );
      case 'delete':
        return (
          <Text key={index} style={styles.struck}>
            {inline(node.children, links, look)}
          </Text>
        );
      case 'break':
        return '\n';
      case 'link': {
        const url = node.url ?? '';
        const text = inline(node.children, links, look);
        if (!OPENED.test(url)) return <Text key={index}>{text}</Text>;
        return (
          <Text
            key={index}
            style={styles.link}
            accessibilityRole="link"
            onPress={() => links.openUrl(url)}
          >
            {text}
          </Text>
        );
      }
      case 'linkReference': {
        const url = node.identifier ? links.definitions?.get(node.identifier) : undefined;
        if (url === undefined) return <Text key={index}>{inline(node.children, links, look)}</Text>;
        return (
          <Text key={index}>
            {inline([{ type: 'link', url, children: node.children ?? [] }], links, look)}
          </Text>
        );
      }
      case 'wikilink': {
        const shown = node.value ?? '';
        // A page embed or block reference stays its text, as the reader keeps it.
        if (node.unsupported) return node.source ?? shown;
        const page = links.page(node);
        if (!page) return shown;
        return (
          <Text
            key={index}
            style={styles.link}
            accessibilityRole="link"
            onPress={() => links.openPage(page)}
          >
            {shown}
          </Text>
        );
      }
      case 'image':
      case 'imageReference':
        return node.alt ?? '';
      case 'footnoteReference':
        return `[${node.label ?? ''}]`;
      default:
        return node.value ?? inline(node.children, links, look);
    }
  });
}

const useStyles = themed((colors) => ({
  blocks: { gap: space.small },
  quote: {
    gap: space.small,
    borderLeftWidth: 2,
    borderLeftColor: colors.border,
    paddingLeft: space.small,
  },
  list: { gap: 4 },
  item: { flexDirection: 'row', gap: space.small },
  itemBody: { flex: 1, gap: 4 },
  code: {
    borderRadius: 8,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
  codeText: { padding: space.small },
  inlineCode: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 14,
    backgroundColor: colors.card,
  },
  italic: { fontStyle: 'italic' },
  struck: { textDecorationLine: 'line-through' },
  link: { color: colors.primary, textDecorationLine: 'underline' },
  rule: { height: 1, backgroundColor: colors.border },
  table: { borderWidth: 1, borderColor: colors.border },
  tableRow: { flexDirection: 'row' },
  // One width for every cell, so each column lines up under its header.
  cell: {
    width: 160,
    padding: 6,
    borderWidth: 0.5,
    borderColor: colors.border,
  },
  headCell: { backgroundColor: colors.card },
}));
