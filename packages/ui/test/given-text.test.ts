import { describe, expect, it } from 'vite-plus/test';
import { parseMarkdown } from '@wikistow/client/markdown';
import { GivenText } from '../src/page/editor/given-text.ts';

// What the person writes in the visual editor while text it's to be given
// is checked, merged into that text by block (#1602).

const LONG = 'From the session, long';
/** `written` in an editor that showed `shown`, merged into `given`. */
const merged = (shown: string, written: string, given: string) => {
  const text = new GivenText(given, shown);
  expect(text.text).toBe(given);
  text.write(written);
  // Said again, it isn't written twice.
  expect(text.write(written)).toBe(false);
  return text.text;
};

describe('text given, and what is written meanwhile', () => {
  it.each([
    [
      'at a line’s end',
      'Start\n\nEnd\n',
      'Start!\n\nEnd\n',
      `Start\n\n${LONG}\n\nEnd\n`,
      `Start!\n\n${LONG}\n\nEnd\n`,
    ],
    [
      'at both ends',
      'Start\n\nEnd\n',
      'XStart\n\nEndY\n',
      `Start\n\n${LONG}\n\nEnd\n`,
      `XStart\n\n${LONG}\n\nEndY\n`,
    ],
    [
      'at the end of a page with no last line break',
      'Start',
      'Start!',
      `Start\n\n${LONG}`,
      `Start!\n\n${LONG}`,
    ],
    [
      'beside a code block given at the end',
      'Start',
      'Start!',
      'Start\n\n```\ncode\n```',
      'Start!\n\n```\ncode\n```',
    ],
    [
      'in a paragraph with more given after',
      'Start\n\nEnd\n',
      'Start!\n\nEnd\n',
      'Start of it\n\nEnd\n',
      'Start! of it\n\nEnd\n',
    ],
    [
      'in a paragraph with more given before',
      'the end\n',
      'the end!\n',
      'This is the end\n',
      'This is the end!\n',
    ],
    [
      'as a new paragraph',
      'Start\n\nEnd\n',
      'Start\n\nnew\n\nEnd\n',
      'Start of it\n\nEnd\n',
      'Start of it\n\nnew\n\nEnd\n',
    ],
    [
      'as a new list item',
      '- a\n- b\n',
      '- a\n- c\n- b\n',
      '- a\n- b more\n',
      '- a\n- b more\n\n* a\n* c\n* b\n',
    ],
    ['over what was taken out', 'A\n\nMine\n', 'A\n\nZ\n', 'A\n', 'A\n\nZ\n'],
    [
      'in a paragraph given more, and others after it',
      'Start\n\nEnd\n',
      'Start!\n\nEnd\n',
      `Start of it\n\n${LONG}\n\nEnd\n`,
      `Start! of it\n\n${LONG}\n\nEnd\n`,
    ],
  ])('keeps what is written %s', (_where, shown, written, given, both) => {
    expect(merged(shown, written, given)).toBe(both);
  });

  const OLD = 'The cat sat on the mat.';
  const NEW = 'A dog stood by the old door, and then it left.';
  it.each([
    ['typed over', 'Z\n', `${NEW}\n\nZ\n\n${LONG}\n`],
    ['taken out', '', `${NEW}\n\n${LONG}\n`],
    [
      'typed in',
      `${OLD.replace('cat', 'cart')}\n`,
      `${NEW}\n\n${OLD.replace('cat', 'cart')}\n\n${LONG}\n`,
    ],
  ])('leaves a paragraph given anew whole, the old one %s', (_how, written, both) => {
    // With another after it, so each is told from what was added.
    const [shown, given] = [`${OLD}\n\nEnd\n`, `${NEW}\n\nEnd\n`];
    const end = (page: string) => (page === '' ? 'End\n' : `${page}\nEnd\n`);
    expect(merged(shown, end(written), given)).toBe(both.replace(`\n\n${LONG}\n`, '\n\nEnd\n'));
  });

  it.each([
    ['a line', `${LONG}\n`, `${LONG}\n\nabc\n`],
    ['a line with no line break', LONG, `${LONG}\n\nabc`],
    ['a code block', '```\ncode\n```\n', '```\ncode\n```\n\nabc\n'],
  ])('puts what is typed key by key into an empty page after %s given', (_what, given, both) => {
    const text = new GivenText(given, '');
    for (const typed of ['a', 'ab', 'abc']) text.write(typed);
    expect(text.text).toBe(both);
  });

  // What the review of merging by letters and words found broken (#1813).
  it.each([
    [
      'an item, those after it starting alike',
      '1. cat sat\n2. cow ran\n',
      '1. cow ran\n',
      '1. cat sat down\n2. cow ran\n',
      ['cat sat down', 'cow ran'],
    ],
    [
      'an item both took out',
      '1. tea ran red\n2. ten men\n',
      '1. ten men\n',
      '1. ten men\n',
      ['1. ten men'],
    ],
    [
      'an item given anew before the next',
      '1. sat\n2. the sat ten\n',
      '1. sat\n2. tea big\n3. the sat ten\n',
      '1. sat\n',
      ['1. sat', 'tea big'],
    ],
    [
      'a paragraph before a rule',
      'Old text here.\n\n---\n\nEnd\n',
      '---\n\nEnd\n',
      'Old text here, more.\n\n---\n\nEnd\n',
      ['Old text here, more.\n\n---\n'],
    ],
    [
      'a paragraph before a code block',
      'Old text.\n\n```\ncode\n```\n\nEnd\n',
      '```\ncode\n```\n\nEnd\n',
      'New start. Old text.\n\n```\ncode\n```\n\nEnd\n',
      ['New start. Old text.\n\n```\ncode\n```\n\nEnd\n'],
    ],
    [
      'a code block put in before a paragraph',
      'Old text.\n',
      '```\ncode\n```\n\nOld text.\n',
      'New start. Old text.\n',
      ['```\ncode\n```\n', 'New start. Old text.\n'],
    ],
    [
      'words typed where a table is given',
      'Old text.\n\nEnd\n',
      'Hi Old text.\n\nEnd\n',
      '| Name | Role |\n| --- | --- |\n| Ann | Dev |\n\nEnd\n',
      ['| Name | Role |\n| --- | --- |\n| Ann | Dev |\n', 'Hi Old text.\n'],
    ],
    [
      'a list item that is gone',
      '- a\n- b\n- c\n',
      '- a\n- bX\n- c\n',
      '- a\n- c\n',
      ['- a\n', 'bX\n', '- c\n'],
    ],
  ])('keeps the blocks around whole: %s', (_what, shown, written, given, parts) => {
    const page = merged(shown, written, given);
    for (const part of parts) expect(page).toContain(part);
  });

  // What its third round found, of merging by block.
  it.each([
    ['math', '$$E$$', '$$\na\n- b\n$$'],
    ['code', '```npm install```', '```\nnpm i\n\nThen run\n```'],
  ])('leaves a block after a line of inline %s whole', (_what, line, block) => {
    const page = (words: string) => `${line}\n\nText\n\n${block}\n\n${words}\n\nRest\n`;
    expect(merged(page('Para old words'), page('Para old words typed'), page(LONG))).toBe(
      page(`${LONG}\n\nPara old words typed`),
    );
  });

  describe('in one of two blocks that read the same (#1830)', () => {
    const LIST = '- [ ] milk\n- [ ] eggs\n';
    const TICKED = '- [ ] milk\n- [x] eggs\n';
    const two = (one: string, first: string, other: string, second: string) =>
      `${one}\n\n${first}\n${other}\n\n${second}`;

    it.each([
      [
        'the second',
        two('# A', LIST, '# B', TICKED),
        two('# B', LIST, '# A', LIST),
        two('# B', TICKED, '# A', LIST),
      ],
      [
        'the first',
        two('# A', TICKED, '# B', LIST),
        two('# B', LIST, '# A', LIST),
        two('# B', LIST, '# A', TICKED),
      ],
      [
        'the second, with text given between them',
        two('# A', LIST, '# B', TICKED),
        two('# B', LIST, `${LONG}\n\n# A`, LIST),
        two('# B', TICKED, `${LONG}\n\n# A`, LIST),
      ],
    ])(
      'keeps what was written in %s under its heading, both moved',
      (_which, mine, given, page) => {
        expect(merged(two('# A', LIST, '# B', LIST), mine, given)).toBe(page);
      },
    );

    it.each([
      ['headings above theirs', '# Monday\n\n## To do', '# Tuesday\n\n## To do'],
      ['headings underlined', 'A\n=', 'B\n='],
    ])('tells them apart by %s', (_what, one, other) => {
      expect(
        merged(
          two(one, LIST, other, LIST),
          two(one, LIST, other, TICKED),
          two(other, LIST, one, LIST),
        ),
      ).toBe(two(other, TICKED, one, LIST));
    });

    it('keeps a change under its heading, whatever order the sections are given in', () => {
      let seed = 5;
      const pick = (most: number) => (seed = (seed * 16807) % 2147483647) % most;
      const kinds = [
        [LIST, TICKED],
        ['To be done\n', 'To be done soon\n'],
        ['> None yet\n', '> None yet, sorry\n'],
      ] as const;
      type Section = { name: string; blocks: string[] };
      const page = (sections: readonly Section[]) =>
        sections.map(({ name, blocks }) => [`# ${name}\n`, ...blocks].join('\n')).join('\n');
      for (let run = 0; run < 3000; run++) {
        const own = kinds.filter(() => pick(3) > 0);
        if (own.length === 0) continue;
        const sections = Array.from({ length: 2 + pick(4) }, (_, i) => ({
          name: `Part ${i}`,
          blocks: own.map(([block]) => block),
        }));
        const [where, which] = [pick(sections.length), pick(own.length)];
        const written = sections.map((section, i) => ({
          ...section,
          blocks: section.blocks.map((block, k) =>
            i === where && k === which ? (own[k]?.[1] ?? block) : block,
          ),
        }));
        const order = sections.map((_, i) => i);
        for (let i = order.length - 1; i > 0; i--) {
          const j = pick(i + 1);
          [order[i], order[j]] = [order[j] ?? 0, order[i] ?? 0];
        }
        const moved = (all: readonly Section[]) => page(order.flatMap((i) => all[i] ?? []));
        const said = JSON.stringify({ order, where, which, own });
        expect(merged(page(sections), page(written), moved(sections)), said).toBe(moved(written));
      }
    });

    it.each([
      [
        'a section',
        two('# A', LIST, '# B', LIST),
        `Typed\n\n# A\n\n${LIST}`,
        `Intro\n\n# A\n\n${LIST}`,
      ],
      [
        'a section, the two moved',
        two('# A', LIST, '# B', LIST),
        `Typed\n\n# A\n\n${LIST}`,
        two('# B', LIST, '# A', LIST),
      ],
      [
        'a section and a paragraph',
        two('Title\n\n# A\n\nText', LIST, '# B', LIST),
        `Title\n\n# A\n\n${LIST}`,
        `Title given\n\n# A\n\nText\n\n${LIST}`,
      ],
    ])('keeps the other as they delete %s', (_what, shown, written, given) => {
      expect(merged(shown, written, given)).toContain(`# A\n\n`);
      expect(
        merged(shown, written, given).slice(merged(shown, written, given).indexOf('# A')),
      ).toContain(LIST);
    });

    it('goes by order where a heading is further in, which may be in the list before it', () => {
      const page = (...sections: string[]) => sections.join('\n');
      const [a, c] = [`# A\n\n${LIST}`, `# C\n\n${LIST}`];
      const b = (list: string) => `  # B\n\nText\n\n${list}`;
      const given = page(b(LIST), c, a);
      expect(merged(page(a, b(LIST), c), page(a, b(TICKED), c), given)).toBe(page(b(TICKED), c, a));
    });

    it('leaves those under one heading that what’s above them tells apart', () => {
      const page = (...sections: string[]) => sections.join('\n');
      const [one, two] = [(list: string) => `One\n\n${list}`, (list: string) => `Two\n\n${list}`];
      const b = `# B\n\n${LIST}`;
      expect(
        merged(
          page('# A\n', one(LIST), two(LIST), b),
          page('# A\n', one(LIST), two(TICKED), b),
          page(b, '# A\n', two(LIST), one(LIST)),
        ),
      ).toBe(page(b, '# A\n', two(TICKED), one(LIST)));
    });

    it('goes by order where an underlined heading has text right under it', () => {
      const page = (...sections: string[]) => sections.join('\n');
      const [a, c] = [`# A\n\n${LIST}`, `# C\n\n${LIST}`];
      const [b, d] = ['B', 'D'].map(
        (name) => (list: string) => `${name}\n===\nIntro ${name}\n\n${list}`,
      ) as [(list: string) => string, (list: string) => string];
      expect(
        merged(
          page(a, b(LIST), c, d(LIST)),
          page(a, b(TICKED), c, d(LIST)),
          page(b(LIST), a, d(LIST)),
        ),
      ).toBe(page(b(TICKED), a, d(LIST)));
    });

    const MILK = '- [x] milk\n- [ ] eggs\n';
    const shop = (today: string, other: string) =>
      `# Shop\n\nToday\n\n${today}\nOther\n\n${other}# B\n\n${LIST}`;
    it.each([
      [
        'the list was changed there and one like it put in',
        shop(LIST, ''),
        shop(MILK, ''),
        shop(TICKED, `${LIST}\n`),
        shop('- [x] milk\n- [x] eggs\n', `${LIST}\n`),
      ],
      [
        'no heading is over them',
        two('One', LIST, 'Two', LIST),
        two('One', LIST, 'Two', MILK),
        `New\n\n${LIST}\n${two('One', LIST, 'Two', TICKED)}`,
        `New\n\n${LIST}\n${two('One', LIST, 'Two', '- [x] milk\n- [x] eggs\n')}`,
      ],
      [
        'an underlined one starts with a mark',
        two('# A', LIST, '#b\n===', `${LIST}\n${two('# C', LIST, '#d\n===', LIST)}`),
        two('# A', LIST, '#b\n===', `${TICKED}\n${two('# C', LIST, '#d\n===', LIST)}`),
        two('#b\n===', LIST, '# A', `${LIST}\n#d\n===\n\n${LIST}`),
        two('#b\n===', TICKED, '# A', `${LIST}\n#d\n===\n\n${LIST}`),
      ],
    ])('goes by order where %s', (_what, shown, written, given, page) => {
      expect(merged(shown, written, given)).toBe(page);
    });

    it('puts both parts of a paragraph made two in one place', () => {
      const call = 'Call the shop today\n';
      const parts = 'Call\n\nthe shop today\n';
      expect(
        merged(
          two('# A', call, '# B', call),
          two('# A', parts, '# B', call),
          two('# B', call, '# A', call),
        ),
      ).toBe(`${parts}\n${two('# B', call, '# A', call)}`);
    });

    it('goes by order where a heading is right under a line of HTML', () => {
      const note = '<b>Note</b> this\n';
      const page = (one: string, list: string, other: string) =>
        two(one, `${note}# B\n\n${list}`, other, `${note}# D\n\n${LIST}`);
      expect(
        merged(page('# A', LIST, '# C'), page('# A', TICKED, '# C'), page('# C', LIST, '# A')),
      ).toBe(page('# C', TICKED, '# A'));
    });

    it('goes by order where the list moved was changed, and one like it put in further down', () => {
      const given = two('# B', `${LIST}\nOne\n`, '# A', `${MILK}\nOther\n\n${LIST}`);
      const page = merged(
        two('# A', LIST, '# B', `${LIST}\nOne\n`),
        two('# A', TICKED, '# B', `${LIST}\nOne\n`),
        given,
      );
      // Theirs is beside it, whole, and the one further down isn't taken for it.
      expect(page).toBe(`${TICKED}\n${given}`);
    });

    it('goes by order once they made one list two', () => {
      const [three, rest] = [`${LIST}- [ ] tea\n`, '- [ ] tea\n'];
      const text = merged(
        two('# A', three, '# B', three),
        two('# A', `${TICKED}\nTyped\n\n${rest}`, '# B', three),
        two('# B', three, '# A', three),
      );
      // Nothing of either list is in one place only under no heading.
      expect(text).toContain(`# B\n\n${three}`);
      expect(text).toContain(`# A\n\n${three}`);
      expect(text).toContain('Typed');
    });

    it('goes by their order where no heading tells', () => {
      const [first, second] = [two('# A', TICKED, '# B', LIST), two('# C', LIST, '# D', LIST)];
      expect(merged(two('# A', LIST, '# B', LIST), first, second)).toBe(
        two('# C', TICKED, '# D', LIST),
      );
    });
  });

  it('makes no image of a link given just after what was written', () => {
    expect(merged('See\n', 'See!\n', 'See[photo](https://a.test)\n')).not.toContain('![');
  });

  // What its tenth round found, of putting blocks beside the one they were written after.
  it.each([
    [
      'after an item given a second paragraph',
      '- aa\n- bb\n- cc\n',
      '- aa\n- bb\n- mine\n- cc\n',
      '- aa\n- bb more\n\n  second para\n- cc\n',
      '- aa\n- bb more\n\n  second para\n- cc\n\n* aa\n* bb\n* mine\n* cc\n',
    ],
    [
      'after an item given one under it',
      '- aa\n- bb\n- cc\n',
      '- aa\n- bb\n- mine\n- cc\n',
      '- aa\n- bb more\n  - child\n- cc\n',
      '- aa\n- bb more\n  - child\n- cc\n\n* aa\n* bb\n* mine\n* cc\n',
    ],
    [
      'after a quote given a second paragraph',
      '> qq\n\nEnd\n',
      '> qq\n\nmine\n\nEnd\n',
      '> qq more\n>\n> second\n\nEnd\n',
      '> qq more\n>\n> second\n\nmine\n\nEnd\n',
    ],
    [
      'after a list whose last item was changed, and given more',
      '- a\n- b\n',
      '- a\n- b\n\nmine\n',
      '- a\n- b more\n- c new\n',
      '- a\n- b more\n- c new\n\nmine\n',
    ],
    [
      'after a paragraph given another before it',
      'Start\n\nEnd\n',
      'Start\n\nmine\n\nEnd\n',
      'Intro\n\nStart more\n\nEnd\n',
      'Intro\n\nStart more\n\nmine\n\nEnd\n',
    ],
    [
      'after a paragraph given others either side of it',
      'Start\n\nEnd\n',
      'Start\n\nmine\n\nEnd\n',
      'Intro\n\nStart more\n\nLater\n\nEnd\n',
      'Intro\n\nStart more\n\nmine\n\nLater\n\nEnd\n',
    ],
  ])('puts what is written %s in its place', (_where, shown, written, given, page) => {
    expect(merged(shown, written, given)).toBe(page);
  });

  it('ends the page as the text given does', () => {
    const shown = 'Top\n\nOld one\n\nOld two\n';
    const given = `Top\n\n${'Anew. '.repeat(4_000)}\n\nNew two`;
    const page = merged(shown, 'Top\n\nOld one mine\n\nOld two\n', given);
    expect(page).toContain('Old one mine');
    expect(page).not.toMatch(/\n$/);
  });

  // Far more than is read again as someone types.
  const PARAGRAPHS = Array.from({ length: 1_500 }, (_, i) => `Given paragraph number ${i}.`);
  const FENCED = ['```', ...PARAGRAPHS.slice(0, 5), '```', '', ...PARAGRAPHS];
  it.each([
    ['in a paragraph given more', 'Start hi\n', ' more.', PARAGRAPHS, 'Start hi more.\n\nGiven'],
    ['in a new paragraph', 'Start\n\nhi\n', '', PARAGRAPHS, 'Start\n\nhi\n\nGiven'],
    [
      'in a new one, the last given more',
      'Start\n\nhi\n',
      ' more.',
      PARAGRAPHS,
      'Start more.\n\nhi\n\nGiven',
    ],
    ['over all of it', 'hi\n', ' more.', PARAGRAPHS, 'Start more.\n\nhi\n\nGiven'],
    ['before a code block given', 'Start\n\nhi\n', '', FENCED, 'Start\n\nhi\n\n```\n\nGiven'],
  ])(
    'keeps what is written %s by it, however much is given after',
    (_how, written, more, all, starts) => {
      const rest = `${all.join('\n\n')}\n`;
      for (const end of ['', '\nEnd\n']) {
        const page = merged(`Start\n${end}`, `${written}${end}`, `Start${more}\n\n${rest}${end}`);
        // Within the first blocks given, which are all there, in order.
        expect(page.slice(0, 6_000)).toContain(starts);
        expect(page.match(/^Given paragraph number \d+\.$/gm)?.length).toBe(
          rest.match(/^Given paragraph number \d+\.$/gm)?.length,
        );
        expect(page.match(/^Start/gm)).toHaveLength(1);
        expect(page.endsWith(end || PARAGRAPHS.at(-1) + '\n')).toBe(true);
      }
    },
  );

  it('leaves HTML whole that both changed', () => {
    const page = (words: string) => `<pre>\nold\n\n${words}\n\nInner b\n</pre>\n\nEnd\n`;
    const both = merged(page('Inner a'), page('Inner a typed'), page('Inner new'));
    expect(both.match(/<pre>/g)?.length).toBe(both.match(/<\/pre>/g)?.length);
    for (const words of ['Inner a typed', 'Inner new']) expect(both).toContain(words);
  });

  it.each([
    [
      'paragraph',
      'A one\n\nB two\n\nC three\n\nEnd\n',
      'A one\n\nB two\n\nA one\n\nC three\n\nEnd\n',
      'Anew\n\nEnd\n',
      'A one\n',
    ],
    [
      'task',
      '- [ ] a\n- [ ] b\n- [ ] c\n',
      '- [ ] a\n- [ ] b\n- [ ] a\n- [ ] c\n',
      '- [ ] new\n',
      '* [ ] b\n* [ ] a\n',
    ],
  ])(
    'keeps a copy of a %s put in where all was given anew',
    (_what, shown, written, given, copy) => {
      expect(merged(shown, written, given)).toContain(copy);
    },
  );

  const HEAD = '| a | b |\n| - | - |\n';
  it.each([
    [
      'a row in its table',
      `${HEAD}| b | x |\n\nNext one\n\nEnd\n`,
      `${HEAD}| b mine | x |\n\nEnd\n`,
      `${HEAD}| b | x |\n\nNext one longer\n\nEnd\n`,
      `${HEAD}| b mine | x |\n\nNext one longer\n\nEnd\n`,
    ],
    [
      'an item under its own',
      '1. a\n   - b\n\nNext one\n\nEnd\n',
      '1. a\n   - b typed\n\nEnd\n',
      '1. a\n   - b\n\nNext one longer\n\nEnd\n',
      '1. a\n   - b typed\n\nNext one longer\n\nEnd\n',
    ],
    [
      'no paragraph twice but those written in',
      'One\n\nTwo\n\nThree\n\nEnd\n',
      'One mine\n\nTwo\n\nThree mine\n\nEnd\n',
      'Une\n\nTwo\n\nnew\n\nTrois\n\nEnd\n',
      'Une\n\nOne mine\n\nTwo\n\nnew\n\nTrois\n\nThree mine\n\nEnd\n',
    ],
  ])('keeps %s, what is beside it given anew', (_what, shown, written, given, page) => {
    expect(merged(shown, written, given)).toBe(page);
  });

  it.each([
    [
      'a table’s cell',
      `${HEAD}| b | x |\n`,
      `${HEAD}| b mine | x |\n`,
      `${HEAD}| Given | x |\n`,
      ['| Given | x |\n', '| b mine | x |\n'],
    ],
    [
      'empty code',
      '```\n```\n\nEnd\n',
      '```\ntyped\n```\n\nEnd\n',
      '```\nbar();\n```\n\nEnd\n',
      ['```\nbar();\n```\n', '```\ntyped\n```\n'],
    ],
  ])('puts no words into others in %s', (_what, shown, written, given, parts) => {
    for (const part of parts) expect(merged(shown, written, given)).toContain(part);
  });

  it.each([
    ['a table', HEAD, (i: number, more: string) => `| Row ${i}${more} | some words of it |`, false],
    [
      'a nested list',
      '',
      (i: number, more: string) => `${i % 3 ? '  ' : ''}- [ ] Task ${i}${more} with some words`,
      false,
    ],
    [
      'paragraphs all given anew',
      '',
      (i: number, more: string) => `[[Page ${i}]] some words of it${more}\n`,
      true,
    ],
  ])('puts words in %s, whatever else is given in it', (_what, lead, line, anew) => {
    const page = (at: number, more: string) =>
      lead + Array.from({ length: 3_000 }, (_, i) => `${line(i, i === at ? more : '')}\n`).join('');
    const shown = page(-1, '');
    const given = anew ? shown.replaceAll('some', 'other') : page(1_200, ' given');
    const both = merged(shown, page(1_500, ' typed'), given);
    expect(both).toContain('typed');
    expect(both.length).toBeLessThan(given.length + 200);
  });

  it('keeps both tables, their columns made wider on both sides', () => {
    const [mine, given] = [
      '| Name      | Role |\n| --------- | ---- |\n| Ann Marie | Dev  |\n| Bob       | Ops  |\n',
      '| Name | Role      |\n| ---- | --------- |\n| Ann  | Dev       |\n| Bob  | Operators |\n',
    ];
    const shown = '| Name | Role |\n| ---- | ---- |\n| Ann  | Dev  |\n| Bob  | Ops  |\n';
    expect(merged(shown, mine, given)).toBe(`${given}\n${mine}`);
  });

  it.each([
    ['ticked in both', '- [ ] one\n', '- [x] one\n', '- [x] one\n', '- [x] one\n'],
    ['unticked in both', '- [x] one\n', '- [ ] one\n', '- [ ] one\n', '- [ ] one\n'],
    [
      'ticked, its words changed',
      '- [ ] one\n',
      '- [x] one\n',
      '- [ ] one more\n',
      '- [x] one more\n',
    ],
  ])('keeps a task a task, %s', (_how, shown, written, given, both) => {
    expect(merged(shown, written, given)).toBe(both);
  });

  it('writes in the line breaks of the text given', () => {
    expect(merged('One\r\n', 'One!\r\n', 'One\n\nTwo\n')).toBe('One!\n\nTwo\n');
    expect(merged('One\n\nTwo\n', 'One\n\nnew\n\nTwo\n', 'One\r\n\r\nTwo more\r\n')).toBe(
      'One\r\n\r\nnew\r\n\r\nTwo more\r\n',
    );
  });

  it('puts words in one paragraph of a long page', () => {
    const lines = Array.from({ length: 4_000 }, (_, i) => `Paragraph number ${i} of a long page.`);
    const shown = `${lines.join('\n\n')}\n`;
    const given = `${lines.map((line, i) => (i % 3 ? line : `${line} More.`)).join('\n\n')}\n`;
    const text = new GivenText(given, shown);
    text.write(shown.replace('number 2001 of', 'number 2001, typed, of'));
    // Paragraph 2001 is one given more words.
    expect(text.text).toBe(given.replace('number 2001 of', 'number 2001, typed, of'));
  });

  it('merges into text given after it', () => {
    const text = new GivenText('One\n\nTwo\n', 'One\n');
    text.write('One!\n');
    const next = text.replaced('One!\n\nTwo more\n');
    expect(next.write('One!\n')).toBe(false);
    next.write('One!?\n');
    expect(next.text).toBe('One!?\n\nTwo more\n');
  });

  it('says where a place in what was written is, in a line both have', () => {
    const text = new GivenText(
      'New\n\nOpen the app.\n\nIts end, more\n',
      'Open the app.\n\nIts end\n',
    );
    const written = 'Open the approved app.\n\nIts end\n';
    text.write(written);
    const place = text.placeOf(written, written.indexOf('app.'));
    expect(place).toBe(text.text.indexOf('app.'));
    expect(text.placeOf(written, written.indexOf('Its') + 2)).toBe(text.text.indexOf('Its') + 2);
    expect(text.placeOf('Another\n', 2)).toBe(null);
  });

  it('says so on a page whose line breaks are of both kinds', () => {
    const shown = 'First\n\nOpen the app.\r\n\r\nEnd\r\n';
    const text = new GivenText(`${shown}\r\nMore\r\n`, shown);
    const written = shown.replace('the app', 'the approved app');
    text.write(written);
    expect(text.placeOf(written, written.indexOf('app.'))).toBe(text.text.indexOf('app.'));
  });

  it('writes nothing while the editor is being made', () => {
    const text = new GivenText('One\n', null);
    expect(text.unshown).toBe(true);
    expect(text.write('Two\n')).toBe(false);
    text.shows('One\n');
    text.write('One!\n');
    expect(text.text).toBe('One!\n');
  });

  it('says whether the lines shown are all there still', () => {
    const shown = 'A\n\nMine\n\nYours 1\n\nLast\n';
    const text = new GivenText('A more\n\nMine\n\nYours 2\n\nnew\n\nLast\n', shown);
    const keeps = (part: string) =>
      text.keeps(shown, shown.indexOf(part), shown.indexOf(part) + part.length);
    expect(keeps('Mine')).toBe(true);
    expect(keeps('A')).toBe(false);
    expect(keeps('Yours')).toBe(false);
    expect(keeps('Last')).toBe(true);
    expect(keeps('Mine\n\nYours')).toBe(false);
  });

  it('says so of their own version of a list, whichever marker it has', () => {
    const text = new GivenText('- a\n- given\n', '- a\n');
    const written = '- a one\n- mine\n';
    text.write(written);
    expect(text.text).toBe('- a\n- given\n\n* a one\n* mine\n');
    expect(text.keeps(written, 4, 7)).toBe(true);
  });

  describe('whatever is written and given', () => {
    let seed = 5;
    const next = (most: number) => (seed = (seed * 16807) % 2147483647) % most;
    // Words that start and end alike, so letters could be taken for others.
    const words = ['the', 'cat', 'then', 'at', 'a', 'mat', 'he', 'ate', 'tea', 'ten'];
    const line = () => Array.from({ length: 1 + next(4) }, () => words[next(10)]).join(' ');
    const KINDS = [
      'text',
      'items',
      'numbers',
      'nested',
      'table',
      'code',
      'math',
      'inline',
      'quote',
    ] as const;
    type Unit = { kind: (typeof KINDS)[number]; lines: string[] };
    const unit = (): Unit => ({
      kind: KINDS[next(KINDS.length)] ?? 'text',
      lines: Array.from({ length: 1 + next(3) }, line),
    });
    const write = ({ kind, lines }: Unit) => {
      if (kind === 'nested')
        return lines.map((each, i) => `${i ? '   -' : '1.'} ${each}\n`).join('');
      if (kind === 'math') return `$$\n${lines.join('\n')}\n$$\n`;
      // Lines that start as a block of code or math does, and close there.
      if (kind === 'inline') return `\`\`\`${lines[0]}\`\`\` it\n\n$$${lines[0]}$$ it\n`;
      if (kind === 'quote') return lines.map((each) => `> ${each}\n`).join('>\n');
      if (kind === 'items') return lines.map((each) => `- ${each}\n`).join('');
      if (kind === 'numbers') return lines.map((each, i) => `${i + 1}. ${each}\n`).join('');
      if (kind === 'code') return `\`\`\`\n${lines.join('\n')}\n\`\`\`\n`;
      if (kind === 'text') return `${lines[0]}\n`;
      const wide = Math.max(...lines.map((each) => each.length), 3);
      const row = (each: string) => `| ${each.padEnd(wide)} |\n`;
      return row('H') + row('-'.repeat(wide)) + lines.map(row).join('');
    };
    const page = (units: readonly Unit[]) => units.map(write).join('\n');
    /** `units` with a few changes, each word put in `marked` as no other is. */
    const changed = (units: readonly Unit[], marked: () => string) => {
      const out = units.map((each) => ({ ...each, lines: [...each.lines] }));
      for (let i = 1 + next(3); i > 0; i--) {
        const at = next(out.length);
        const one = out[at];
        const k = next(one?.lines.length || 1);
        const now = one?.lines[k] ?? '';
        const what = next(5);
        if (!one) out.push({ kind: 'text', lines: [marked()] });
        else if (what === 0) out.splice(at, 1);
        else if (what === 1) out.splice(at, 0, { ...unit(), lines: [marked()] });
        else if (what === 2) one.lines[k] = `${now} ${marked()}`;
        else if (what === 3) one.lines[k] = `${marked()} ${now}`;
        else one.lines[k] = marked();
      }
      return out;
    };
    const counting = (letter: string) => {
      let count = 0;
      return () => `${words[next(10)]}${letter}${count++}${letter}`;
    };

    it('loses and cuts no word of either, and no table or code block', () => {
      for (let run = 0; run < 600; run++) {
        const units = Array.from({ length: 1 + next(4) }, unit);
        const shown = page(units);
        const written = page(changed(units, counting('W')));
        const theirs = changed(units, counting('G'));
        // Now and then with far more given at one place than is read again.
        const many =
          run % 20 ? [] : PARAGRAPHS.map((each): Unit => ({ kind: 'text', lines: [each] }));
        theirs.splice(next(theirs.length + 1), 0, ...many);
        const given = page(theirs);
        const text = new GivenText(given, shown);
        text.write(written);
        const said = JSON.stringify({ shown, written, given, text: text.text }).slice(0, 5_000);
        for (const [word] of `${written} ${given}`.matchAll(/\b[a-z]+([WG])\d+\1/g))
          expect(text.text.match(new RegExp(`\\b${word}\\b`)), said).not.toBe(null);
        // Fences pair up, and each delimiter row is under a row and has the page to its left.
        expect((text.text.match(/^```$/gm) ?? []).length % 2, said).toBe(0);
        expect((text.text.match(/^\$\$$/gm) ?? []).length % 2, said).toBe(0);
        // Each row is still one of a table.
        const rows = (tree: ReturnType<typeof parseMarkdown>) =>
          tree.children.flatMap((child) => (child.type === 'table' ? child.children : [])).length;
        const piped = text.text.match(/^\|.*\|$/gm) ?? [];
        const under = piped.filter((each) => /^\| *-+ *\|$/.test(each));
        expect(rows(parseMarkdown(text.text)), said).toBe(piped.length - under.length);
        expect(text.text, said).not.toMatch(/[^\n|]+\|\s*-{3,}|-{3,} *\|\|/);
      }
    });

    it('is just what was written, when what was given changed nothing there', () => {
      for (let run = 0; run < 600; run++) {
        const units = [...Array.from({ length: 1 + next(3) }, unit)];
        const [shown, written] = [page(units), page(changed(units, counting('W')))];
        const end = `\nThe end of it.\n`;
        const text = new GivenText(`${shown}${end}\n${LONG}\n`, `${shown}${end}`);
        text.write(`${written}${end}`);
        // But for how wide a table's columns are written.
        const narrow = (each: string) =>
          each.replace(/^\|.*\|$/gm, (row) => row.replace(/ +\|/g, ' |').replace(/-+/g, '-'));
        expect(narrow(text.text)).toBe(narrow(`${written}${end}\n${LONG}\n`));
      }
    });
  });
});
