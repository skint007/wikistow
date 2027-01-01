import { ChangesHeld, QueueReadFailed, SendsFirst } from '@wikistow/client';
// The assistant on the phone (#1274): the chat kept for the session, the
// person's own edits saved before an approved one, and the chat said in
// the phone's words.
import type { ClientContext } from '@wikistow/client';
import {
  ACTIVITY_TOOLS,
  matchMentions,
  proposalLabel,
  refusalOf,
  toolActivityOf,
  type Mention,
} from '@wikistow/client/assistant';
import { describe, expect, it } from 'vite-plus/test';
import {
  activityText,
  assistantStore,
  beforeEdit,
  heldChange,
  diffLines,
  failureText,
  labelText,
  mentionChoices,
  mentionLabel,
  mentionPath,
  mentionRow,
  mentionsChanged,
  outputText,
  pieces,
  placeText,
  stateText,
  type Chat,
} from '../src/assistant.ts';
import { wordsFor } from '../src/words.ts';

const words = wordsFor('en');
const w = words.assistant;

/** A chat that says when it is closed or revoked. */
function fakeChat(agentId = 'helper') {
  const said: string[] = [];
  const chat = {
    state: () => ({ agent: { agentId, name: 'Helper' } }),
    close: () => void said.push('closed'),
    revoked: () => void said.push('revoked'),
  } as unknown as Chat;
  return { chat, said };
}

describe('the chat kept for the session', () => {
  it('is the session’s alone, and starting another ends the one before', () => {
    const one = {} as ClientContext;
    const other = {} as ClientContext;
    const first = fakeChat();
    assistantStore.start(one, first.chat);
    expect(assistantStore.chatOf(one)).toBe(first.chat);
    expect(assistantStore.chatOf(other)).toBeNull();
    const second = fakeChat();
    assistantStore.start(one, second.chat);
    expect(first.said).toEqual(['closed']);
    // Another session's end leaves it be; its own ends it.
    assistantStore.endFor(other);
    expect(assistantStore.chatOf(one)).toBe(second.chat);
    assistantStore.endFor(one);
    expect(second.said).toEqual(['closed']);
    expect(assistantStore.chatOf(one)).toBeNull();
  });

  it('gives up the ended chat’s agent requests, whether a lock or another chat ends it', () => {
    const ctx = {} as ClientContext;
    const first = new AbortController();
    assistantStore.start(ctx, fakeChat().chat, first);
    const second = new AbortController();
    assistantStore.start(ctx, fakeChat().chat, second);
    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(false);
    assistantStore.endFor(ctx);
    expect(second.signal.aborted).toBe(true);
  });

  it('ends a chat with an agent revoked here', () => {
    const ctx = {} as ClientContext;
    const { chat, said } = fakeChat('helper');
    assistantStore.start(ctx, chat);
    assistantStore.agentRevoked(ctx, 'someone-else');
    expect(said).toEqual([]);
    assistantStore.agentRevoked(ctx, 'helper');
    expect(said).toEqual(['revoked']);
    assistantStore.endFor(ctx);
  });
});

describe('before an approved edit', () => {
  const ways = (over: Partial<Parameters<typeof beforeEdit>[1]> = {}) => ({
    saveEditors: async () => false,
    live: () => true,
    waiting: async () => 0,
    ...over,
  });

  it('goes once the person’s own edits are saved, online, with nothing waiting', async () => {
    expect(await beforeEdit(words, ways())).toBeNull();
  });

  it('saves an open editor first, and waits while its text isn’t saved', async () => {
    let saved = false;
    const held = await beforeEdit(
      words,
      ways({
        saveEditors: async () => {
          saved = true;
          return true;
        },
      }),
    );
    expect(saved).toBe(true);
    expect(held).toBe(w.ownEditUnsaved);
  });

  it('waits for the connection, and for a change of the page waiting on this phone', async () => {
    expect(await beforeEdit(words, ways({ live: () => false }))).toBe(
      words.pagePublish.needsConnection,
    );
    expect(await beforeEdit(words, ways({ waiting: async () => 1 }))).toBe(w.chatSendsFirst);
    // A queue that can't be read holds it too.
    expect(await beforeEdit(words, ways({ waiting: async () => null }))).toBe(w.chatSendsFirst);
  });
});

describe('the chat in the phone’s words', () => {
  it('has a line for every tool the client names, in every language', () => {
    for (const language of ['en', 'de', 'ja', 'pt-BR']) {
      const said = wordsFor(language).assistant;
      for (const tool of ACTIVITY_TOOLS) {
        const text = activityText(said, toolActivityOf(tool, { query: 'q', title: 't' }), tool);
        expect(text).not.toBe(tool);
        expect(text).not.toContain('{{');
      }
    }
  });

  it('says a tool missing what it names, and shows an unknown tool by name', () => {
    expect(activityText(w, toolActivityOf('read_file', {}), 'read_file')).toBe(
      w.toolUnnamed_read_file,
    );
    expect(activityText(w, toolActivityOf('search', { query: 'soup' }), 'search')).toBe(
      'Searched for “soup”',
    );
    expect(activityText(w, toolActivityOf('mystery', {}), 'mystery')).toBe('mystery');
  });

  it('labels proposals, states and places', () => {
    const proposal = {
      id: 1,
      summary: '',
      kind: 'create-folder' as const,
      spaceId: 's' as never,
      parentId: null,
      where: 'Notes',
      shareId: null,
      name: 'Ideas',
    };
    expect(labelText(w, proposalLabel(proposal))).toBe('New folder “Ideas”');
    expect(stateText(w, 'stale')).toBe(w.state_notApplied);
    expect(stateText(w, 'revoked')).toBe(w.state_dropped);
    expect(placeText(w, { name: null, access: 'editor' })).toBe('an unnamed folder (editor)');
  });

  it('says the chat’s own refusals in its words, and anyone else’s as given', () => {
    const answer =
      '10 proposals are already waiting for review. Wait for the person to review them.';
    expect(outputText(w, refusalOf(answer), answer, 10)).toBe(
      w.refusal_pending.replace('{{number}}', '10'),
    );
    expect(outputText(w, refusalOf('No such page'), 'No such page', 10)).toBe('No such page');
  });

  it('adds the provider’s own words after a failure', () => {
    expect(failureText(w, 'network', null)).toBe(w['failure_network']);
    expect(failureText(w, 'failed', 'Overloaded')).toContain('“Overloaded”');
  });

  it('puts parts in a line where its template names them', () => {
    expect(pieces('Changed: {{pages}}.', { pages: 1 })).toEqual(['Changed: ', 1, '.']);
    expect(pieces('{{a}} and {{b}}', { a: 'A' })).toEqual(['A', ' and {{b}}']);
  });

  it('prefixes a diff’s lines, and counts what it folded', () => {
    expect(
      diffLines(w, [
        { kind: 'fold', count: 3 },
        { kind: 'added', text: 'x' },
        { kind: 'removed', text: 'y' },
      ]),
    ).toEqual([
      { kind: 'fold', text: w.diffUnchanged.replace('{{count}}', '3') },
      { kind: 'added', text: '+ x' },
      { kind: 'removed', text: '− y' },
    ]);
  });
});

describe('before any other approved change (#1655)', () => {
  it('says the person’s own change goes first, or why it couldn’t be told', () => {
    expect(heldChange(words, new SendsFirst())).toBe(w.chatChangeFirst);
    expect(heldChange(words, new QueueReadFailed())).toBe(w.chatChangeFirst);
    expect(heldChange(words, new ChangesHeld())).toBe(words.offlineChanges.heldFirst);
    expect(heldChange(words, new Error('no answer'))).toBe(words.pagePublish.generic);
  });
});

describe('pages and folders referred to with @', () => {
  const page = {
    kind: 'page',
    id: 'soup',
    spaceId: 'space',
    name: 'Soup',
    path: ['Recipes'],
    above: ['Home'],
    look: { emoji: '🍲', icon: null, symbol: null },
  } as unknown as Mention;
  const untitled = { ...page, name: '' } as Mention;
  const unreadable = { ...page, name: 'So\nup\u202e' } as Mention;
  const library = { matchMentions };

  it('shows each by its own name and look, and its whole path, safe to show', () => {
    expect(mentionRow(page, words)).toMatchObject({ kind: 'page', name: 'Soup', emoji: '🍲' });
    expect(mentionPath(page, words)).toEqual(['Home', 'Recipes', 'Soup']);
    expect(mentionLabel(untitled, words)).toBe('@Untitled');
    expect(mentionLabel(unreadable, words)).toBe('@So[U+000A]up[U+202E]');
    const folder = { ...page, kind: 'folder', name: 'Stock', look: null } as unknown as Mention;
    expect(mentionRow(folder, words)).toMatchObject({ kind: 'folder', name: 'Stock' });
  });

  it('offers what matches, or says why nothing does, and lets go of what is only text', () => {
    const choices = (query: string, all: Mention[] | null = [page], failed = false) =>
      mentionChoices(library, words, query, { all, failed });
    expect(choices('so')).toEqual({ options: [page], status: null });
    expect(choices('so', null)?.status).toBe(w.mentionLoading);
    expect(choices('so', null, true)?.status).toBe(w.mentionFailed);
    // A list read before serves, though reading it again failed.
    expect(choices('so', [page], true)?.options).toEqual([page]);
    expect(choices('stew')?.status).toContain('“stew”');
    expect(choices('', [])?.status).toBe(w.mentionEmpty);
    expect(choices('stew is good')).toBeNull();
  });

  it('says which changed since they were chosen, and that nothing was sent', () => {
    expect(
      mentionsChanged(words, [
        { was: page, now: null },
        { was: page, now: 'Broth' },
      ]),
    ).toBe(
      `“Soup” was deleted, or moved where this assistant can’t read it. “Soup” is now called “Broth”. ${w.mentionNotSent}`,
    );
  });
});
