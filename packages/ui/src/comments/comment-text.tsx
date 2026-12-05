import type { LinkablePage, PageId, SpaceId } from '@wikistow/client';
import { readComment } from '@wikistow/client/reader';
import { Link } from '@tanstack/react-router';
import type { Nodes as HastNodes, Root as HastRoot } from 'hast';
import type { Nodes, Root, RootContent } from 'mdast';
import { useId, useMemo } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import { cn } from '@/lib/utils';
import { linkHint } from '../desktop';
import { BodyLink } from '../page/body-link';
import { wikilinkView } from '../page/wikilink-model';
import { useT } from '../i18n';

// The app's own address of a page, which a wikilink becomes.
const IN_APP = /^\/s\/[^/]+\/p\/[^/#]+(?:#.*)?$/;

/**
 * Where a text's wikilinks may go: the pages the viewer can open, by title,
 * since a comment or a reply has no link table; the page the text is on, if
 * any, for a link to one of its own headings; and the space each page is in.
 */
export type ReadingLinks = {
  /** The pages the viewer can open, or null until known (each link stays its text). */
  pages: readonly LinkablePage[] | null;
  /** The page the text is on, or '' for none. */
  selfId: string;
  spaceOf: (pageId: string) => SpaceId | undefined;
};

/**
 * The tree with wikilinks made links to the pages they name among
 * `links.pages`, or their text; raw HTML made the text it is.
 */
function resolved(tree: Root, links: ReadingLinks): Root {
  const map = (node: RootContent): RootContent => {
    if (node.type === 'html') return { type: 'text', value: node.value };
    if (node.type === 'wikilink') {
      const view = wikilinkView(node, {
        pages: links.pages,
        links: new Map(),
        selfId: links.selfId,
        attachments: [],
        editor: false,
      });
      const spaceId =
        view.kind === 'page' ? (view.spaceId ?? links.spaceOf(view.pageId)) : undefined;
      if (view.kind !== 'page' || !spaceId) return { type: 'text', value: view.text };
      const hash = view.hash ? `#${view.hash}` : '';
      return {
        type: 'link',
        url: `/s/${spaceId}/p/${view.pageId}${hash}`,
        title: view.name,
        children: [{ type: 'text', value: view.text }],
      };
    }
    if ('children' in node) {
      const parent: Nodes = node;
      return { ...parent, children: parent.children.map(map) } as RootContent;
    }
    return node;
  };
  return { ...tree, children: tree.children.map(map) };
}

// A remark plugin: the tree read above, in place of the empty one parsed here.
const readTree = (tree: Root) => () => tree;

const LABEL = 'footnote-label';

// A rehype plugin: the footnotes' heading, whose ID is always `footnote-label`, and the
// references it describes, with the reading's own prefix, as each note has.
const labelled = (prefix: string) => () => (tree: HastRoot) => {
  const walk = (node: HastNodes) => {
    if (node.type === 'element') {
      if (node.properties.id === LABEL) node.properties.id = prefix + LABEL;
      const described = node.properties.ariaDescribedBy;
      if (Array.isArray(described)) {
        node.properties.ariaDescribedBy = described.map((id) =>
          id === LABEL ? prefix + LABEL : id,
        );
      }
    }
    if ('children' in node) for (const child of node.children) walk(child);
  };
  walk(tree);
};

/** An image in a comment, as its words, or the catalog's word for an image without any. */
function ImageWords({ alt }: { alt: string | undefined }) {
  const { t } = useT('sharing');
  return <span className="text-muted-foreground">[{alt || t('comments.markdown.image')}]</span>;
}

const components: Components = {
  // Nothing in a comment loads: an image shows as its words.
  img: ({ alt }) => <ImageWords alt={alt} />,
  a: ({ href, title, children, node, ...rest }) => {
    if (!href) return <span>{children}</span>;
    // A footnote and its way back, in this text: scroll there, keeping the IDs they go between.
    const footnote =
      node && ('dataFootnoteRef' in node.properties || 'dataFootnoteBackref' in node.properties);
    if (footnote && href.startsWith('#')) {
      return (
        <a
          id={rest.id}
          href={href}
          aria-label={rest['aria-label']}
          aria-describedby={rest['aria-describedby']}
          onClick={(event) => {
            event.preventDefault();
            document.getElementById(href.slice(1))?.scrollIntoView({
              block: 'nearest',
            });
          }}
          className="text-primary underline"
        >
          {children}
        </a>
      );
    }
    if (IN_APP.test(href)) {
      return (
        <Link to={href} {...linkHint(title ?? href)} className="text-primary underline">
          {children}
        </Link>
      );
    }
    return <BodyLink href={href}>{children}</BodyLink>;
  },
  // A wide table scrolls sideways in its own box, not the column it is in.
  table: ({ children }) => (
    <div className="max-w-full overflow-x-auto">
      <table>{children}</table>
    </div>
  ),
};

/**
 * Markdown read as a comment is (`CommentText`), in a box whose classes
 * `className` adds to: what a comment and an assistant's reply share.
 */
export function MarkdownReading({
  text,
  links,
  className,
}: {
  text: string;
  links: ReadingLinks;
  className?: string;
}) {
  const tree = useMemo(() => resolved(readComment(text), links), [text, links]);
  // Footnote IDs of their own, so `[^1]` in two texts on screen goes to its own note.
  const prefix = `user-content-${useId().replace(/[^\w-]/g, '')}-`;
  const { t } = useT('sharing');
  return (
    <div
      className={cn(
        'grid gap-2 text-sm break-words [&_code]:rounded-sm [&_code]:bg-muted [&_code]:px-1 [&_li]:ms-5 [&_ol]:list-decimal [&_pre]:overflow-x-auto [&_pre]:rounded-control [&_pre]:bg-muted [&_pre]:p-2 [&_ul]:list-disc [&>*]:min-w-0',
        className,
      )}
    >
      <ReactMarkdown
        remarkPlugins={[[readTree, tree]]}
        remarkRehypeOptions={{
          clobberPrefix: prefix,
          footnoteLabel: t('comments.markdown.footnotes'),
          // As mdast-util-to-hast numbers them: "1", or "1-2" for a second reference.
          footnoteBackLabel: (reference, again) =>
            t('comments.markdown.backToReference', {
              n: `${reference + 1}${again > 1 ? `-${again}` : ''}`,
            }),
        }}
        rehypePlugins={[labelled(prefix)]}
        urlTransform={defaultUrlTransform}
        components={components}
      />
    </div>
  );
}

/**
 * A comment's text (ADR 0014, decision 4): Markdown read as the reader
 * reads a page, without raw HTML, images, embeds, plugin blocks, query
 * tables or diagrams. Task boxes are drawn but never live; property
 * references and claimed inline code are the plain code they are. Links
 * work, and a wikilink resolves by title among the pages the viewer can
 * open (`pages`).
 */
export function CommentText({
  text,
  spaceId,
  pageId,
  pages,
}: {
  text: string;
  spaceId: SpaceId;
  pageId: PageId;
  pages: readonly LinkablePage[] | null;
}) {
  const links = useMemo<ReadingLinks>(
    () => ({ pages, selfId: pageId, spaceOf: () => spaceId }),
    [pages, pageId, spaceId],
  );
  return <MarkdownReading text={text} links={links} className="comment-text" />;
}
