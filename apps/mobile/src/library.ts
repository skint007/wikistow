// The parts of the shared library the vector tests never call: the Markdown
// reader, the reader's HTML, and the three-way merge, which counts
// characters with `Intl.Segmenter`. Each runs on a small page, and what comes
// out must have what was put in. `test/library.test.ts` holds Node to the
// same, so a check that fails here fails for the phone's reasons.
import { pageMerge } from '@wikistow/client';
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

// One table, changed in a different row on each side: the merge takes both
// and lines the columns up again, by characters as a person counts them. So
// the emoji is one wide here, and an engine that counted it as two would
// write the columns wider.
const TABLE = (peas: string, beans: string) =>
  `| Plant  | Bed |\n| ------ | --- |\n| Peas 🫛 | ${peas}   |\n| Beans  | ${beans}   |\n`;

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

  const merge = pageMerge.mergeBlocks(TABLE('2', '1'), TABLE('3', '1'), TABLE('2', '4'));
  const { body, unfit } = pageMerge.writeBody(merge, new Map());
  if (body !== TABLE('3', '4')) problems.push(`the merge wrote ${JSON.stringify(body)}`);
  if (unfit.length > 0) problems.push(`the merge left ${unfit.length} segments unfit`);

  return problems;
}
