import { describe, expect, test } from 'vite-plus/test';
import { compare, flatten, kept, nests } from '../locales.ts';

// scripts/locales.ts (#918): what it says is wrong with a translation.

const english = flatten({
  title: 'Use {{name}} here',
  link: 'Read <1>the guide</1>',
  pages_one: 'One page',
  pages_other: '{{count}} pages',
});

describe('kept', () => {
  test('lists placeholders by name, nesting and tags', () => {
    expect(kept('{{ name, uppercase }} $t(other) <1>x</1> <br/>')).toEqual([
      '$t(other)',
      '</1>',
      '<1>',
      '<br/>',
      '{{name,uppercase}}',
    ]);
  });
});

describe('nests', () => {
  test('wants each tag closed after it opens, in order', () => {
    expect(nests('Read <1>the <2>guide</2></1> <br/>')).toBe(true);
    expect(nests('Les </1>denne<1>')).toBe(false);
    expect(nests('<1><2>x</1></2>')).toBe(false);
    expect(nests('<1>x')).toBe(false);
  });
});

describe('compare', () => {
  test('passes a whole translation', () => {
    const nb = flatten({
      title: 'Bruk {{name}} her',
      link: 'Les <1>veiledningen</1>',
      pages_one: 'Én side',
      pages_other: '{{count}} sider',
    });
    expect(compare('nb', english, nb)).toEqual({ problems: [], missing: [] });
  });

  test('finds lost placeholders and tags, unknown keys and empty text', () => {
    const nb = flatten({ title: 'Bruk her', link: 'Les veiledningen', extra: 'x', pages_one: '' });
    const { problems } = compare('nb', english, nb);
    expect(problems).toEqual([
      'nb: title keeps nothing; English keeps {{name}}',
      'nb: link keeps nothing; English keeps </1> <1>',
      "nb: extra isn't an English key",
      'nb: pages_one is empty',
      'nb: pages lacks the plural forms other',
    ]);
  });

  test('finds tags out of order and a formatter left out', () => {
    const nb = flatten({ title: 'Bruk {{name}} her', link: 'Les </1>veiledningen<1>' });
    const withFormat = flatten({ shout: '{{name, uppercase}}!' });
    expect(compare('nb', english, nb).problems).toContain("nb: link: its tags don't nest");
    expect(compare('nb', withFormat, flatten({ shout: '{{name}}!' })).problems).toEqual([
      'nb: shout keeps {{name}}; English keeps {{name,uppercase}}',
    ]);
  });

  test('keeps spaces inside a formatter’s options, and lets one leave out a formatted count', () => {
    const money = flatten({ price: '{{price, currency(currency: USD)}}' });
    expect(
      compare('nb', money, flatten({ price: '{{ price ,currency(currency: U SD)}}' })).problems,
    ).toHaveLength(1);
    expect(
      compare('nb', money, flatten({ price: '{{price,currency(currency: USD)}}' })).problems,
    ).toEqual([]);
    const labelled = flatten({ greet: "{{name, label(text: 'Hello, world')}}" });
    expect(
      compare('nb', labelled, flatten({ greet: "{{name, label(text: 'Hello,world')}}" })).problems,
    ).toHaveLength(1);
    const counted = flatten({ pages_one: 'One page', pages_other: '{{count, number}} pages' });
    const de = flatten({ pages_one: 'Eine Seite', pages_other: '{{count, number}} Seiten' });
    expect(compare('de', counted, de).problems).toEqual([]);
  });

  test('wants each plural form the language has, and no other', () => {
    const ru = flatten({ pages_one: '{{count}} страница', pages_other: '{{count}} страницы' });
    expect(compare('ru', english, ru).problems).toEqual([
      'ru: pages lacks the plural forms few, many',
    ]);
    const ja = flatten({ pages_one: '1ページ', pages_other: '{{count}}ページ' });
    expect(compare('ja', english, ja).problems).toEqual(['ja: pages_one: ja has no "one" form']);
  });

  test('lists what is missing, plurals by their base', () => {
    expect(compare('de', english, flatten({ title: '{{name}} hier verwenden' })).missing).toEqual([
      'link',
      'pages',
    ]);
  });
});
