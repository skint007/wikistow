import { readComment } from '@wikistow/client/reader';
import { useQuery } from '@tanstack/react-query';
import type { Nodes, Root, RootContent } from 'mdast';
import { useMemo } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import { pluginRoutes } from '@wikistow/contracts';
import { api } from '../api';
import { BodyLink } from '../page/body-link';
import type { LibraryVersion } from './library';

/** The README a version carries: at its top, or in its source; null if none. */
export const readmeOf = (version: LibraryVersion) =>
  ['README.md', 'source/README.md'].find((path) => version.files.includes(path)) ?? null;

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
  a: ({ href, children }) =>
    href ? <BodyLink href={href}>{children}</BodyLink> : <span>{children}</span>,
};

/**
 * A library version's README, read as a comment is (`readComment`): no
 * raw HTML, images, embeds or plugin blocks, so nothing in it loads or
 * runs; links open as a page's do. Fetched through the API when shown,
 * at most 64 K characters of it.
 */
export function Readme({ pluginId, version }: { pluginId: string; version: LibraryVersion }) {
  const path = readmeOf(version);
  const { data, error } = useQuery({
    queryKey: ['plugin-readme', pluginId, version.hash],
    enabled: path !== null,
    staleTime: Infinity,
    queryFn: () =>
      api.call(pluginRoutes.versionReadme, { params: { pluginId, hash: version.hash } }),
  });
  const text = data?.readme;
  const tree = useMemo(() => (text == null ? null : plain(readComment(text))), [text]);
  if (path === null) return null;
  if (error || data?.readme === null) {
    return <p className="text-sm text-muted-foreground">The README couldn’t be read.</p>;
  }
  if (!tree) return <p className="text-sm text-muted-foreground">Reading…</p>;
  return (
    <div className="grid gap-2 text-sm break-words [&_code]:rounded-sm [&_code]:bg-muted [&_code]:px-1 [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold [&_li]:ms-5 [&_ol]:list-decimal [&_pre]:overflow-x-auto [&_pre]:rounded-control [&_pre]:bg-muted [&_pre]:p-2 [&_ul]:list-disc">
      <ReactMarkdown
        remarkPlugins={[[readTree, tree]]}
        urlTransform={defaultUrlTransform}
        components={components}
      />
      {data?.cut && <p className="text-muted-foreground">The rest is too long to show here.</p>}
    </div>
  );
}
