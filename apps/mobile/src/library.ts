// The parts of the shared library the vector tests never call: the Markdown
// reader, the reader's HTML, the tree's order, and the three-way merge, which counts
// characters with `Intl.Segmenter`. Each runs on a small page, and what comes
// out must have what was put in. `test/library.test.ts` holds Node to the
// same, so a check that fails here fails for the phone's reasons.
import { childrenInOrder, pageMerge } from '@wikistow/client';
import { markdownNodes, parseMarkdown } from '@wikistow/client/markdown';
import { bodyHtml } from '@wikistow/client/reader';

const PAGE = `# Plan

See [[Budget]], $x^2$ and ==the marked part==.

| Plant | Bed |
| --- | --- |
| Peas 🫛 | 2 |

- [x] sow
- [ ] water

<b>raw</b>
`;

// One table, changed on both sides: yours changes a number in the emoji's
// row, as written in the narrow table, and theirs renames a plant to a longer
// name and widens every row to fit. The merge takes both, so it has to pad
// your row out to the new width, counting characters as a person does. The
// emoji is one, though it is two in the string's own count, and an engine
// that counted it as two would write that row one space short.
export const MERGE = {
  base: '| Plant  | Bed |\n| ------ | --- |\n| Peas 🫛 | 2   |\n| Beans  | 1   |\n',
  yours: '| Plant  | Bed |\n| ------ | --- |\n| Peas 🫛 | 3   |\n| Beans  | 1   |\n',
  theirs:
    '| Plant        | Bed |\n| ------------ | --- |\n| Peas 🫛       | 2   |\n| Runner beans | 1   |\n',
  merged:
    '| Plant        | Bed |\n| ------------ | --- |\n| Peas 🫛       | 3   |\n| Runner beans | 1   |\n',
};

type Tagged = { type: string; tagName?: string; children?: readonly Tagged[] };

function* tagsOf(node: Tagged): Generator<string> {
  if (node.tagName) yield node.tagName;
  for (const child of node.children ?? []) yield* tagsOf(child);
}

/** What went wrong, or nothing if all three ran and gave what they should. */
export function libraryProblems(): string[] {
  const problems: string[] = [];
  const missing = (what: string, wanted: readonly string[], found: ReadonlySet<string>) => {
    const absent = wanted.filter((each) => !found.has(each));
    if (absent.length > 0) problems.push(`${what} has no ${absent.join(', ')}`);
  };

  const tree = parseMarkdown(PAGE);
  const nodes = [...markdownNodes(tree)];
  missing(
    'Markdown',
    ['heading', 'wikilink', 'inlineMath', 'highlight', 'table', 'tableCell', 'listItem', 'html'],
    new Set(nodes.map((node) => node.type)),
  );
  const ticks = nodes.flatMap((node) => (node.type === 'listItem' ? [node.checked] : []));
  if (ticks.join() !== 'true,false') problems.push(`Markdown read the tasks as ${ticks.join()}`);

  const html = bodyHtml(tree, (link) => ({
    type: 'element',
    tagName: 'a',
    properties: { href: '#' },
    children: [{ type: 'text', value: link.value }],
  }));
  // `code` is the math, which the reader's HTML holds as its TeX.
  missing('HTML', ['h1', 'a', 'code', 'mark', 'table', 'td', 'li', 'b'], new Set(tagsOf(html)));

  // The tree's order sorts a copy (`toSorted`), which Hermes lacks (polyfills.ts).
  const order = childrenInOrder(
    {
      folders: [{ id: 'f', parentId: null, position: 'a1' }],
      pages: [
        { id: 'p', parentId: null, position: 'a2' },
        { id: 'q', parentId: null, position: 'a0' },
      ],
    },
    null,
    { folder: () => 'Folder', page: (page) => page.id },
  ).map((child) => child.node.id);
  if (order.join() !== 'q,f,p') problems.push(`the tree's order is ${order.join()}`);

  const merge = pageMerge.mergeBlocks(MERGE.base, MERGE.yours, MERGE.theirs);
  const { body, unfit } = pageMerge.writeBody(merge, new Map());
  if (body !== MERGE.merged) problems.push(`the merge wrote ${JSON.stringify(body)}`);
  if (unfit.length > 0) problems.push(`the merge left ${unfit.length} segments unfit`);

  return problems;
}
