import type { Nodes } from 'hast';
import { taskItems } from '@wikistow/client';
import { pageHtml, sanitizedPage, taskLabels, taskMarks } from '@wikistow/client/reader';
import { toHtml } from 'hast-util-to-html';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';
import { describe, expect, it } from 'vite-plus/test';
import { markdownJobs } from '../src/page/markdown-jobs.ts';

/**
 * A body as the reader renders it, before React: read as the worker does,
 * its tasks marked as starting `start` into the page, then `pageHtml`.
 */
function render(body: string, start = 0): string {
  const tree = markdownJobs.body(body);
  const processor = unified()
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(taskMarks, start, taskLabels(tree))
    .use(pageHtml);
  return toHtml(processor.runSync(tree));
}

describe('a page’s HTML', () => {
  it('renders as HTML, Markdown in it too, with nothing that runs or loads', () => {
    const html = render(
      [
        '<details>',
        '<summary>More</summary>',
        '',
        '- **item**',
        '',
        '</details>',
        '',
        'Press <kbd>Ctrl</kbd> + <kbd>K</kbd>.',
        '',
        '<div id="top" name="n" style="color: red" onclick="run()">Box</div>',
        '',
        '<img src="https://example.com/x.png" onerror="run()" alt="x">',
        '<a href="javascript:run()">bad</a> <a href="attachment:a1">file</a>',
        '',
        '<picture><source srcset="https://example.com/y.png"><img src="attachment:i1"></picture>',
        '',
        '<script>run()</script>',
        '',
        '<iframe src="https://example.com"></iframe><form><button>Go</button></form>',
      ].join('\n'),
    );
    expect(html).toContain(
      '<details>\n<summary>More</summary>\n<ul>\n<li><strong>item</strong></li>',
    );
    expect(html).toContain('Press <kbd>Ctrl</kbd> + <kbd>K</kbd>.');
    expect(html).toContain('<div id="top" name="user-content-n">Box</div>');
    expect(html).toContain('<img src="https://example.com/x.png" alt="x">');
    expect(html).toContain('<a>bad</a> <a href="attachment:a1">file</a>');
    expect(html).toContain('<img src="attachment:i1">');
    // GitHub's tag filter: shown as text, never run.
    expect(html).toContain('&#x3C;script>run()&#x3C;/script>');
    expect(html).toContain('&#x3C;iframe src="https://example.com">&#x3C;/iframe>Go');
    expect(html).not.toMatch(
      /<(script|iframe|form|button|picture|source)\b|style=|onclick|onerror/,
    );
  });

  // The first clients could write half a character, and such a page still opens.
  it('renders with broken characters side by side in it', () => {
    const html = render('<div>Cut \udc00\udc00 off</div>\n');
    expect(html).toContain('<div>Cut ');
    expect(html).toContain(' off</div>');
  });
});

describe('a hard break', () => {
  /** The values of the text right after each `<br>` in the body as rendered. */
  function afterBreaks(body: string): string[] {
    const tree = markdownJobs.body(body);
    const processor = unified()
      .use(remarkRehype, { allowDangerousHtml: true })
      .use(taskMarks, 0, taskLabels(tree))
      .use(pageHtml);
    const after: string[] = [];
    const stack: Nodes[] = [processor.runSync(tree) as Nodes];
    for (let node = stack.pop(); node; node = stack.pop()) {
      if (!('children' in node)) continue;
      node.children.forEach((child, i) => {
        const next = node.children[i + 1];
        if (child.type === 'element' && child.tagName === 'br')
          after.push(next?.type === 'text' ? next.value : '');
        stack.push(child);
      });
    }
    return after;
  }

  it('keeps its line break apart from the text after it with raw HTML on the page (#908)', () => {
    const page = 'One\\\nTwo *three*\\\n`four`\\\n**five**\n';
    const raw = `<details>\n<summary>More</summary>\n\nHidden\n\n</details>\n\n${page}`;
    // The raw pass would join each `\n` to the text after it, where it reads as a space.
    expect(afterBreaks(page)).toEqual(['\n', '\n', '\n']);
    expect(afterBreaks(raw)).toEqual(['\n', '\n', '\n']);
    // And the HTML is as it was.
    expect(render(raw)).toContain(
      '<p>One<br>\nTwo <em>three</em><br>\n<code>four</code><br>\n<strong>five</strong></p>',
    );
  });

  it('keeps its line break in raw HTML that shows it, and one written after a `<br>` written as HTML', () => {
    expect(render('Intro <pre>One\\\nTwo</pre>\n')).toContain('<pre>One<br>\nTwo</pre>');
    // The visual editor reads this `\n` as a space too.
    expect(afterBreaks('One<br>\nTwo\n')).toEqual(['\nTwo']);
  });
});

describe('a page’s highlights and colours', () => {
  const PAGE = [
    'A ==highlight==, <span data-color="red">red **text**</span> and <mark data-color="blue">a blue highlight</mark>.',
    '',
    '<span data-color="pink">no colour</span> <span data-color="red" style="color: #f00" onclick="run()">red</span> <mark data-color="url(x)" style="background: red">plain</mark> <span data-color=" red">x</span>',
    '',
    '<div data-color="red">box</div> <b data-color="red">bold</b>',
  ].join('\n');

  it('render as `<mark>` and the theme’s colours, and only those, in the app', () => {
    const html = render(PAGE);
    expect(html).toContain(
      'A <mark>highlight</mark>, <span data-color="red">red <strong>text</strong></span> and <mark data-color="blue">a blue highlight</mark>.',
    );
    // HTML the reader doesn't read as colour keeps a colour from the list, on a span or a mark, and nothing else.
    expect(html).toContain(
      '<span>no colour</span> <span data-color="red">red</span> <mark>plain</mark> <span>x</span>',
    );
    expect(html).toContain('<div>box</div> <b>bold</b>');
    expect(html).not.toMatch(/style=|onclick/);
    // A page with no other HTML isn't parsed again, and keeps them too.
    expect(render('==a== <span data-color="green">b</span>\n')).toBe(
      '<p><mark>a</mark> <span data-color="green">b</span></p>',
    );
  });

  it('render the same on a public page, which is always sanitized', () => {
    const processor = unified().use(remarkRehype, { allowDangerousHtml: true });
    const tree = processor.runSync(markdownJobs.body(PAGE));
    const html = toHtml(sanitizedPage(tree));
    expect(html).toContain(
      'A <mark>highlight</mark>, <span data-color="red">red <strong>text</strong></span> and <mark data-color="blue">a blue highlight</mark>.',
    );
    expect(html).toContain(
      '<span>no colour</span> <span data-color="red">red</span> <mark>plain</mark>',
    );
    expect(html).not.toMatch(/style=|onclick|<div data-color/);
  });
});

describe('a page’s tasks', () => {
  it('mark each checkbox with where its item starts in the whole page, and label it', () => {
    const frontmatter = '---\ntitle: List\n---\n';
    const body = '- [ ] milk *now*\n  - [x] nested\n\n1. [X] loose\n\n   more\n';
    // With raw HTML in the page too, which is parsed and sanitized after.
    for (const html of ['', '\n<b>bold</b>\n']) {
      const out = render(body + html, frontmatter.length);
      const offsets = taskItems(frontmatter + body).map(({ offset }) => offset);
      expect(offsets).toHaveLength(3);
      expect(out).toContain(
        `<input type="checkbox" disabled data-task="${offsets[0]}" aria-label="milk now">`,
      );
      expect(out).toContain(
        `<input type="checkbox" checked disabled data-task="${offsets[1]}" aria-label="nested">`,
      );
      expect(out).toContain(`data-task="${offsets[2]}" aria-label="loose">`);
    }
  });

  it('are labelled by their links’ text and their references as written', () => {
    const out = render(
      '- [ ] [[Dentist]]\n- [ ] [[Car service|the car]]\n- [ ] Call [[Mum]] about `=servings` <b>now</b>\n',
    );
    expect(out).toContain('aria-label="Dentist"');
    expect(out).toContain('aria-label="the car"');
    expect(out).toContain('aria-label="Call Mum about =servings now"');
  });

  it('leave a checkbox the page’s HTML holds unmarked, and a public page’s too', () => {
    const out = render('<ul><li class="task-list-item"><input type="checkbox"> mine</li></ul>\n');
    expect(out).toContain('<input type="checkbox" disabled>');
    expect(out).not.toContain('data-task');
    const processor = unified().use(remarkRehype, { allowDangerousHtml: true });
    const tree = processor.runSync(markdownJobs.body('- [ ] milk\n'));
    expect(toHtml(sanitizedPage(tree))).toContain('<input type="checkbox" disabled> milk');
  });
});

describe('an alert', () => {
  it('starts its body with a line break written after its marker’s, which only the marker’s goes with', () => {
    const alert = (body: string) =>
      `<div class="markdown-alert markdown-alert-note">\n${body}\n</div>`;
    for (const [page, shown] of [
      ['> [!NOTE]\n> One\n', '<p>One</p>'],
      ['> [!NOTE]\\\n> One\n', '<p>One</p>'],
      ['> [!NOTE]  \n> One\n', '<p>One</p>'],
      // A break of the body's own, as the visual editor's Shift+Enter writes it (#892).
      ['> [!NOTE]\n> \\\n> One\n', '<p><br>\nOne</p>'],
      ['> [!NOTE]\\\n> \\\n> One\n', '<p><br>\nOne</p>'],
      ['> [!NOTE]\n>\n> One\n', '<p>One</p>'],
    ] as const)
      expect(render(page), page).toBe(alert(shown));
  });
});
