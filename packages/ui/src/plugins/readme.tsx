import { readComment } from '@wikistow/client/reader';
import { useQuery } from '@tanstack/react-query';
import type { Nodes, Root, RootContent } from 'mdast';
import { useMemo } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import { pluginRoutes } from '@wikistow/contracts';
import { api } from '../api';
import { useT } from '../i18n';
import { BodyLink } from '../page/body-link';
import type { LibraryVersion } from './library';

/** The README a version carries: at its top, or in its source; null if none. */
export const readmeOf = (version: LibraryVersion) =>
  ['README.md', 'source/README.md'].find((path) => version.files.includes(path)) ?? null;

/** How deep a README's blocks and spans may nest before it shows as plain text. */
const MAX_DEPTH = 32;

/** Whether `tree` nests deeper than `MAX_DEPTH`, found without recursion. */
function tooDeep(tree: Root) {
  const stack: [Nodes, number][] = [[tree, 0]];
  for (let next = stack.pop(); next; next = stack.pop()) {
    const [node, depth] = next;
    if (depth > MAX_DEPTH) return true;
    if ('children' in node) for (const child of node.children) stack.push([child, depth + 1]);
  }
  return false;
}

/** A link with a scheme; anything else, relative to the plugin's repository or to a heading, is text. */
const linkable = (href: string) => /^[a-z][a-z0-9+.-]*:/i.test(href);

/** The tree with wikilinks and raw HTML made the text they are: a README has no pages. */
function plain(tree: Root): Root {
  const map = (node: RootContent): RootContent => {
    if (node.type === 'html') return { type: 'text', value: node.value };
    if (node.type === 'wikilink') return { type: 'text', value: node.source };
    if ('children' in node) {
      const parent: Nodes = node;
      return { ...parent, children: parent.children.map(map) } as RootContent;
    }
    return node;
  };
  return { ...tree, children: tree.children.map(map) };
}

const readTree = (tree: Root) => () => tree;

const components: Components = {
  // Nothing in a README loads: an image shows as its words.
  img: ({ alt }) => <span className="text-muted-foreground">[{alt || 'image'}]</span>,
  // A relative link points into the plugin's repository, not this app: its words only.
  a: ({ href, children }) =>
    href && linkable(href) ? <BodyLink href={href}>{children}</BodyLink> : <span>{children}</span>,
};

/**
 * A library version's README, read as a comment is (`readComment`): no
 * raw HTML, images, embeds or plugin blocks, so nothing in it loads or
 * runs; links open as a page's do. Fetched through the API when shown,
 * at most 64 K characters of it.
 */
export function Readme({ pluginId, version }: { pluginId: string; version: LibraryVersion }) {
  const { t } = useT('plugins');
  const path = readmeOf(version);
  const { data, error } = useQuery({
    queryKey: ['plugin-readme', pluginId, version.hash],
    enabled: path !== null,
    staleTime: Infinity,
    queryFn: () =>
      api.call(pluginRoutes.versionReadme, { params: { pluginId, hash: version.hash } }),
  });
  const text = data?.readme;
  const tree = useMemo(() => {
    if (text == null) return null;
    try {
      const read = readComment(text);
      return tooDeep(read) ? 'deep' : plain(read);
    } catch {
      // Nested past what the reader takes.
      return 'deep';
    }
  }, [text]);
  if (path === null) return null;
  if (error || data?.readme === null) {
    return <p className="text-sm text-muted-foreground">{t('readme.unread')}</p>;
  }
  if (!tree) return <p className="text-sm text-muted-foreground">{t('readme.reading')}</p>;
  const cut = data?.cut && <p className="text-sm text-muted-foreground">{t('readme.cut')}</p>;
  if (tree === 'deep') {
    return (
      <div className="grid gap-2">
        <pre className="overflow-x-auto text-sm whitespace-pre-wrap">{text}</pre>
        {cut}
      </div>
    );
  }
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2 text-sm wrap-anywhere [&_code]:rounded-sm [&_code]:bg-muted [&_code]:px-1 [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold [&_li]:ms-5 [&_ol]:list-decimal [&_pre]:overflow-x-auto [&_pre]:rounded-control [&_pre]:bg-muted [&_pre]:p-2 [&_ul]:list-disc">
      <ReactMarkdown
        remarkPlugins={[[readTree, tree]]}
        urlTransform={defaultUrlTransform}
        components={components}
      />
      {cut}
    </div>
  );
}
