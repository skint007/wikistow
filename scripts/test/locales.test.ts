import { describe, expect, test } from 'vite-plus/test';
import {
  clipperFolder,
  compare,
  flatten,
  kept,
  keptMessage,
  messageProblems,
  messageTexts,
  nests,
  taggedAs,
  type Messages,
} from '../locales.ts';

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

describe('the clipper’s catalogs (#926)', () => {
  const englishMessages: Messages = {
    saved: {
      message: 'Saved to $PATH$',
      placeholders: { path: { content: '$1', example: 'Personal' } },
    },
    images_one: { message: '$COUNT$ image', placeholders: { count: { content: '$1' } } },
    images_other: { message: '$COUNT$ images', placeholders: { count: { content: '$1' } } },
    costs: { message: 'Costs $$5 and $1' },
  };
  const english = messageTexts(englishMessages);

  test('keeps named placeholders in any case, numbered ones, and not a dollar sign', () => {
    expect(keptMessage('$Path$ and $1, at $$2')).toEqual(['$1', '$path$']);
    // Read whole, so a `$10` that took a `$1`'s place is a different one.
    expect(keptMessage('$10')).toEqual(['$10']);
  });

  test('passes a whole translation, Russian’s plural forms included', () => {
    const count = { count: { content: '$1' } };
    const ru: Messages = {
      saved: { message: 'Сохранено в $path$', placeholders: { PATH: { content: '$1' } } },
      images_one: { message: '$COUNT$ изображение', placeholders: count },
      images_few: { message: '$COUNT$ изображения', placeholders: count },
      images_many: { message: '$COUNT$ изображений', placeholders: count },
      images_other: { message: '$COUNT$ изображения', placeholders: count },
      costs: { message: 'Стоит $$5 и $1' },
    };
    expect(compare('ru', english, messageTexts(ru), keptMessage)).toEqual({
      problems: [],
      missing: [],
    });
    expect(messageProblems('ru', ru, englishMessages)).toEqual([]);
  });

  test('finds lost placeholders, the count in every plural form included', () => {
    const nb: Messages = {
      saved: { message: 'Lagret', placeholders: { path: { content: '$1' } } },
      images_one: { message: 'Ett bilde', placeholders: { count: { content: '$1' } } },
      images_other: { message: 'bilder', placeholders: { count: { content: '$1' } } },
      costs: { message: 'Koster 5 og $10' },
    };
    // A `one` form may cover more than one (Russian's, 21), so it keeps the count.
    expect(compare('nb', english, messageTexts(nb), keptMessage).problems).toEqual([
      'nb: saved keeps nothing; English keeps $path$',
      'nb: images_one keeps nothing; English keeps $count$',
      'nb: images_other keeps nothing; English keeps $count$',
      'nb: costs keeps $10; English keeps $1',
    ]);
  });

  test('wants each placeholder used defined, and defined as English defines it', () => {
    const de: Messages = {
      saved: { message: 'In $PATH$ gespeichert' },
      images_one: { message: '$COUNT$ Bild', placeholders: { count: { content: '$2' } } },
      'bad-name': { message: 'x' },
    };
    expect(messageProblems('de', de, englishMessages)).toEqual([
      "de: saved uses $path$ but doesn't define it",
      'de: saved defines no placeholders; English defines path=$1',
      'de: images_one defines count=$2; English defines count=$1',
      "de: bad-name isn't a name the browser takes",
    ]);
  });

  test('wants each catalog tagged with its language’s code, which picks plural forms', () => {
    expect(taggedAs('pt-BR', { language: { message: 'pt-BR' } }, 'pt-BR')).toEqual([]);
    // Chrome's folder name isn't a language tag: Intl.PluralRules throws on it.
    expect(taggedAs('pt-BR', { language: { message: 'pt_BR' } }, 'pt-BR')).toEqual([
      'pt-BR: language is "pt_BR", not "pt-BR"',
    ]);
  });

  test('finds message shapes the browser refuses to load', () => {
    const broken = {
      nulled: { message: 'x', placeholders: null },
      emptyOne: { message: '$A$', placeholders: { a: {} } },
      described: { message: 'x', description: 3 },
    } as unknown as Messages;
    expect(messageProblems('de', broken)).toEqual([
      "de: nulled has placeholders that aren't an object",
      'de: emptyOne: placeholder a has no content',
      "de: described has a description that isn't text",
    ]);
  });

  test('names each language’s folder as Chrome does', () => {
    expect(['en', 'pt-BR', 'zh-Hans', 'nb'].map(clipperFolder)).toEqual([
      'en',
      'pt_BR',
      'zh_CN',
      'nb',
    ]);
  });
});
