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
} from '../src/mention-draft.ts';
import type { ChatMessage, Mention } from '../src/mentions.ts';

const mention = (name: string) => ({ kind: 'page', id: name, name }) as unknown as Mention;
const soup = mention('Soup');
const stew = mention('Stew');
const label = ({ name }: Mention) => `@${name}`;
const drafted = (message: ChatMessage) => draftOf(message, label);
/** The message once the box's text, `from` as shown, became `to`. */
const after = (message: ChatMessage, to: string) => {
  const { draft, cursor } = editDraft(drafted(message), to);
  return { message: messageOfDraft(draft), text: draft.text, cursor };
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
    expect(after(message, 'Please Mix @Soup and @Stew').message).toEqual([
      'Please Mix ',
      soup,
      ' and ',
      stew,
    ]);
    expect(after(message, 'Mix @Soup, then and @Stew')).toMatchObject({
      message: ['Mix ', soup, ', then and ', stew],
      cursor: 'Mix @Soup, then'.length,
    });
    expect(after(message, 'Mix @Soup and @Stew!').message).toEqual([
      'Mix ',
      soup,
      ' and ',
      stew,
      '!',
    ]);
    // Right against its start and its end.
    expect(after([soup], 'x@Soup').message).toEqual(['x', soup]);
    expect(after([soup], '@Soupp').message).toEqual([soup, 'p']);
  });

  it('loses the whole of a mention any of whose name is taken away or replaced', () => {
    const message = ['Mix ', soup, ' and ', stew];
    expect(after(message, 'Mix @Sou and @Stew')).toEqual({
      message: ['Mix  and ', stew],
      text: 'Mix  and @Stew',
      cursor: 4,
    });
    expect(after(message, 'Mix Soup and @Stew').message).toEqual(['Mix  and ', stew]);
    expect(after(message, 'Mix @So-tew').message).toEqual(['Mix -']);
    expect(after(message, '').message).toEqual([]);
  });

  it('puts text typed inside a name after it', () => {
    expect(after(['Mix ', soup, ' now'], 'Mix @Sooup now')).toEqual({
      message: ['Mix ', soup, 'o now'],
      text: 'Mix @Soupo now',
      cursor: 'Mix @Soupo'.length,
    });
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
