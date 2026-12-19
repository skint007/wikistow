// Agents → Setup guide (#1266), as the web's `agents/guide` page: how to
// set up a CLI agent from nothing, for Linux, macOS or Windows. The steps
// are the web's own Markdown, in the phone's language where it has them,
// with this server's address in place of `{{server}}`, drawn natively with
// a Copy button on each command.
import { useQuery } from '@tanstack/react-query';
import { parseMarkdown } from '@wikistow/client/markdown';
import { Asset } from 'expo-asset';
import * as Clipboard from 'expo-clipboard';
import { File } from 'expo-file-system';
import { useState, type ReactNode } from 'react';
import { Linking, Platform, ScrollView, Text, View } from 'react-native';
import { GUIDE_FILES, GUIDE_SYSTEMS, type GuideSystem } from '../agent-guide';
import { space, themed } from '../theme';
import { catalogFor, filled, useShownLanguage } from '../words';
import { useAgentTools, useCopied } from './agent-parts';
import { Heading, Line, SmallButton, useStyles as useParts } from './sharing-parts';

const LABELS: Record<GuideSystem, string> = { linux: 'Linux', macos: 'macOS', windows: 'Windows' };

/** A system's steps in the phone's language, or in English where it has none. */
async function stepsFor(language: string, system: GuideSystem): Promise<string> {
  const files = GUIDE_FILES[language] ?? GUIDE_FILES['en'];
  const module = files?.[system] ?? GUIDE_FILES['en']![system];
  const asset = Asset.fromModule(module);
  await asset.downloadAsync();
  if (!asset.localUri) throw new Error('The guide is missing');
  return new File(asset.localUri).text();
}

export function AgentGuideScreen() {
  const styles = useStyles();
  const parts = useParts();
  const { pages: tools } = useAgentTools();
  const { words } = tools;
  const w = words.agents;
  // A phone isn't the computer the agent runs on, so it starts on Linux, as
  // the web does for a system it doesn't know.
  const [system, setSystem] = useState<GuideSystem>('linux');
  // The language the app is shown in, the account's or the phone's.
  const language = catalogFor(useShownLanguage());
  const steps = useQuery({
    queryKey: ['agents', 'guide', language, system],
    queryFn: () => stepsFor(language, system),
    staleTime: Number.POSITIVE_INFINITY,
  });
  const origin = useQuery({
    queryKey: ['agents', 'origin'],
    queryFn: () => tools.library.links.origin(tools.ctx),
    staleTime: Number.POSITIVE_INFINITY,
  });
  const server = origin.data ?? tools.server;
  return (
    <ScrollView contentContainerStyle={parts.screen} testID="agent-guide-screen">
      <Heading>{w.guideTitle}</Heading>
      <Line muted>{w.guideTime}</Line>
      <View style={parts.note}>
        <Text style={[parts.line, parts.bold]}>{w.guideNeedTitle}</Text>
        <Line>{`• ${w.guideNeedComputer}`}</Line>
        <Line>{`• ${w.guideNeedSignIn}`}</Line>
        <Line>{`• ${w.guideNeedFolders}`}</Line>
      </View>
      <View style={parts.chips} accessibilityRole="radiogroup" accessibilityLabel={w.guideSystem}>
        {GUIDE_SYSTEMS.map((each) => (
          <Text
            key={each}
            testID={`guide-${each}`}
            accessibilityRole="radio"
            accessibilityState={{ checked: each === system }}
            onPress={() => setSystem(each)}
            style={[styles.system, each === system && styles.chosen]}
          >
            {LABELS[each]}
          </Text>
        ))}
      </View>
      {steps.data !== undefined ? (
        <View
          style={parts.stack}
          accessibilityLabel={filled(w.guideStepsFor, { system: LABELS[system] })}
        >
          <Markdown
            source={steps.data.replaceAll('{{server}}', server)}
            copy={w.enrollCopy}
            copied={w.enrollCopied}
          />
        </View>
      ) : steps.isError ? (
        <Line muted>{words.security.loadFailed}</Line>
      ) : (
        <Line muted>{words.security.loading}</Line>
      )}
      <View style={parts.note}>
        <Text style={[parts.line, parts.bold]}>{w.guideCommentsTitle}</Text>
        <Line>{w.guideCommentsWhat}</Line>
        <Line>{w.guideCommentsTrust}</Line>
      </View>
    </ScrollView>
  );
}

type Node = {
  type: string;
  value?: string;
  depth?: number;
  ordered?: boolean | null;
  start?: number | null;
  url?: string;
  children?: Node[];
};

/** The guide's Markdown, drawn with the few kinds of block it has. */
function Markdown({ source, copy, copied }: { source: string; copy: string; copied: string }) {
  const root = parseMarkdown(source) as unknown as Node;
  const look: Look = { styles: useStyles(), parts: useParts() };
  return (
    <>{(root.children ?? []).map((node, index) => block(node, index, { copy, copied }, look))}</>
  );
}

/** The sheets a palette draws the guide with, handed down to the plain functions below. */
type Look = { styles: ReturnType<typeof useStyles>; parts: ReturnType<typeof useParts> };

function block(
  node: Node,
  key: number,
  labels: { copy: string; copied: string },
  look: Look,
): ReactNode {
  const { styles, parts } = look;
  switch (node.type) {
    case 'heading':
      return (
        <Text key={key} style={styles.heading} accessibilityRole="header">
          {inline(node.children, look)}
        </Text>
      );
    case 'paragraph':
      return (
        <Text key={key} style={parts.line}>
          {inline(node.children, look)}
        </Text>
      );
    case 'code':
      // Keyed by its command too, so another system's guide never shows this one's Copied.
      return <CodeBlock key={`${key} ${node.value ?? ''}`} code={node.value ?? ''} {...labels} />;
    case 'list':
      return (
        <View key={key} style={styles.list}>
          {(node.children ?? []).map((item, index) => (
            <View key={index} style={styles.item}>
              <Text style={parts.line}>{node.ordered ? `${(node.start ?? 1) + index}.` : '•'}</Text>
              <View style={styles.itemBody}>
                {(item.children ?? []).map((child, at) => block(child, at, labels, look))}
              </View>
            </View>
          ))}
        </View>
      );
    default:
      return node.children ? (
        <Text key={key} style={parts.line}>
          {inline(node.children, look)}
        </Text>
      ) : null;
  }
}

function inline(nodes: Node[] | undefined, look: Look): ReactNode[] {
  const { styles, parts } = look;
  return (nodes ?? []).map((node, index) => {
    switch (node.type) {
      case 'text':
        return node.value;
      case 'inlineCode':
        return (
          <Text key={index} style={styles.inlineCode}>
            {node.value}
          </Text>
        );
      case 'strong':
        return (
          <Text key={index} style={parts.bold}>
            {inline(node.children, look)}
          </Text>
        );
      case 'emphasis':
        return (
          <Text key={index} style={styles.italic}>
            {inline(node.children, look)}
          </Text>
        );
      case 'link':
        return (
          <Text
            key={index}
            style={styles.link}
            accessibilityRole="link"
            onPress={() => node.url && void Linking.openURL(node.url)}
          >
            {inline(node.children, look)}
          </Text>
        );
      case 'break':
        return '\n';
      default:
        return node.value ?? inline(node.children, look);
    }
  });
}

/** A command to run, with a button that copies it, as the web's reader gives code blocks. */
function CodeBlock({ code, copy, copied }: { code: string; copy: string; copied: string }) {
  const styles = useStyles();
  const parts = useParts();
  const [done, setDone] = useCopied();
  return (
    <View style={styles.code}>
      <ScrollView horizontal>
        <Text selectable style={parts.mono}>
          {code}
        </Text>
      </ScrollView>
      <SmallButton
        label={done ? copied : copy}
        onPress={() =>
          void Clipboard.setStringAsync(code).then(
            () => setDone(true),
            () => setDone(false),
          )
        }
      />
    </View>
  );
}

const useStyles = themed((colors) => ({
  heading: { fontSize: 18, fontWeight: '800', color: colors.foreground, marginTop: space.small },
  list: { gap: 6 },
  item: { flexDirection: 'row', gap: space.small },
  itemBody: { flex: 1, gap: 6 },
  inlineCode: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 14,
    backgroundColor: colors.background,
  },
  italic: { fontStyle: 'italic' },
  link: { color: colors.primary, textDecorationLine: 'underline' },
  code: {
    gap: space.small,
    padding: space.medium,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    alignItems: 'flex-start',
  },
  system: {
    minHeight: 36,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    fontSize: 15,
    fontWeight: '600',
    color: colors.foreground,
    overflow: 'hidden',
  },
  chosen: { backgroundColor: colors.primary, borderColor: colors.primary, color: colors.onPrimary },
}));
