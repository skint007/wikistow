// A message with mentions in a box that holds only text, as the phone's
// (#1982): each name stays whole, or goes whole.
import { describe, expect, it } from 'vite-plus/test';
import {
  chooseInDraft,
  draftOf,
  editDraft,
  EMPTY_DRAFT,
  messageOfDraft,
  typedInDraft,
  written,
} from '../src/mention-draft.ts';
import type { ChatMessage, Mention } from '../src/mentions.ts';

const mention = (name: string) => ({ kind: 'page', id: name, name }) as unknown as Mention;
const soup = mention('Soup');
const stew = mention('Stew');
const label = ({ name }: Mention) => `@${name}`;
const drafted = (message: ChatMessage) => draftOf(message, label);
/**
 * The message once the box's text became each of `texts` in turn, none
 * drawn back into it between them, with `|` where its cursor then was.
 */
const after = (message: ChatMessage, ...texts: string[]) => {
  let now = written(drafted(message));
  let cursor = 0;
  for (const text of texts) {
    const at = text.indexOf('|');
    const edited = editDraft(now, text.replace('|', ''), at < 0 ? null : at);
    now = edited.written;
    cursor = edited.cursor;
  }
  const { text } = now.draft;
  return {
    message: messageOfDraft(now.draft),
    text: `${text.slice(0, cursor)}|${text.slice(cursor)}`,
  };
};

describe('a draft in a box of text', () => {
  it('is the same message back', () => {
    const message = ['Mix ', soup, stew, ' now'];
    expect(drafted(message).text).toBe('Mix @Soup@Stew now');
    expect(messageOfDraft(drafted(message))).toEqual(message);
    expect(messageOfDraft(EMPTY_DRAFT)).toEqual([]);
  });

  it('keeps each mention through typing before, between and after them', () => {
    const message = ['Mix ', soup, ' and ', stew];
    expect(after(message, 'Please |Mix @Soup and @Stew').message).toEqual([
      'Please Mix ',
      soup,
      ' and ',
      stew,
    ]);
    expect(after(message, 'Mix @Soup, then| and @Stew')).toEqual({
      message: ['Mix ', soup, ', then and ', stew],
      text: 'Mix @Soup, then| and @Stew',
    });
    expect(after(message, 'Mix @Soup and @Stew!|').message).toEqual([
      'Mix ',
      soup,
      ' and ',
      stew,
      '!',
    ]);
    expect(after(message, 'Mix 🍲🍲|@Soup and @Stew').message).toEqual([
      'Mix 🍲🍲',
      soup,
      ' and ',
      stew,
    ]);
    // Right against its start and its end.
    expect(after([soup], 'x|@Soup').message).toEqual(['x', soup]);
    expect(after([soup], '@Soupp|').message).toEqual([soup, 'p']);
  });

  it('tells a change just before a name from one in it, as both may start with the same letters', () => {
    expect(after(['Mix ', soup], 'Mix @|@Soup')).toEqual({
      message: ['Mix @', soup],
      text: 'Mix @|@Soup',
    });
    expect(after([soup], '@home |@Soup').message).toEqual(['@home ', soup]);
    expect(after([soup, ' ', stew], '|@Stew').message).toEqual([stew]);
    expect(after(['Mix ', soup, ' and ', stew, ' now'], 'Mix |@Stew now').message).toEqual([
      'Mix ',
      stew,
      ' now',
    ]);
    // Two of one name: the one left is the one that wasn't cut.
    const other = { ...soup, id: 'other' } as Mention;
    expect(after([soup, ' and ', other], '|@Soup').message).toEqual([other]);
  });

  it('loses the whole of a mention any of whose name is taken away', () => {
    const message = ['Mix ', soup, ' and ', stew];
    expect(after(message, 'Mix @Sou| and @Stew')).toEqual({
      message: ['Mix  and ', stew],
      text: 'Mix | and @Stew',
    });
    expect(after(message, 'Mix |Soup and @Stew').message).toEqual(['Mix  and ', stew]);
    expect(after(message, 'Mix @So|tew').message).toEqual(['Mix ']);
    expect(after(message, '|').message).toEqual([]);
    expect(after(['a', soup, 'b'], 'a@So|b').text).toBe('a|b');
  });

  it('leaves the new words in place of a name written over, as text', () => {
    const message = ['Mix ', soup, ' now'];
    for (const words of ['@Stew', 'Soup', '@Soap', '@Group', '🍳']) {
      expect(after(message, `Mix ${words}| now`)).toEqual({
        message: [`Mix ${words} now`],
        text: `Mix ${words}| now`,
      });
    }
    const pot = mention('🍲');
    expect(after(['a ', pot], 'a @🍳|').message).toEqual(['a @🍳']);
  });

  it('puts text typed inside a name after it', () => {
    expect(after(['Mix ', soup, ' now'], 'Mix @Soo|up now')).toEqual({
      message: ['Mix ', soup, 'o now'],
      text: 'Mix @Soupo| now',
    });
  });

  it('goes on from what the box has, when it isn’t drawn again before the next key', () => {
    const message = ['Mix ', soup, ' now'];
    expect(after(message, 'Mix @Sou| now', 'Mix @So| now')).toEqual({
      message: ['Mix  now'],
      text: 'Mix | now',
    });
    expect(after(message, 'Mix @Sou| now', 'Mix @Soux| now')).toEqual({
      message: ['Mix x now'],
      text: 'Mix x| now',
    });
    expect(after(message, 'Mix @Sox|up now', 'Mix @Soxy|up now')).toEqual({
      message: ['Mix ', soup, 'xy now'],
      text: 'Mix @Soupxy| now',
    });
    // And from the draft once it is drawn, even where the key gives the text it had before.
    expect(after(message, 'Mix @| now', 'Mix @| now', 'Mix @s| now')).toEqual({
      message: ['Mix @s now'],
      text: 'Mix @s| now',
    });
    expect(after(message, 'Mix @Sou| now', 'Mix x| now').message).toEqual(['Mix x now']);
    expect(after(message, 'Mix @Sox|up now', 'Mix @Soupxy| now').message).toEqual([
      'Mix ',
      soup,
      'xy now',
    ]);
  });

  it('reads the name being typed on the cursor’s line, and none from a mention chosen', () => {
    const draft = drafted(['Mix ', soup, '\n(@st on']);
    const typed = draft.text.indexOf('@st');
    expect(typedInDraft(draft, typed + 3)).toEqual({ from: typed, to: typed + 3, query: 'st' });
    expect(typedInDraft(draft, 'Mix @Soup'.length)).toBeNull();
    expect(typedInDraft(draft, 0)).toBeNull();
    expect(typedInDraft(drafted([soup, ' @']), '@Soup @'.length)).toMatchObject({ query: '' });
  });

  it('puts one chosen in the place of what was typed, with a space after it', () => {
    const typed = drafted(['Mix ', soup, ' with @st, please']);
    const at = { from: typed.text.indexOf('@st'), to: typed.text.indexOf(',') };
    const chosen = chooseInDraft(typed, at, stew, '@Stew');
    expect(messageOfDraft(chosen.draft)).toEqual(['Mix ', soup, ' with ', stew, ' , please']);
    expect(chosen.cursor).toBe('Mix @Soup with @Stew '.length);
    // Ahead of another, and where a space follows already.
    const before = drafted(['@s ', soup]);
    const put = chooseInDraft(before, { from: 0, to: 2 }, stew, '@Stew');
    expect(messageOfDraft(put.draft)).toEqual([stew, ' ', soup]);
    expect(put.cursor).toBe('@Stew '.length);
  });
});
