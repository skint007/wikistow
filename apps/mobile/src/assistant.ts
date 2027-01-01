// The assistant on the phone (#1274), as the web's page chat decides it
// (`packages/ui/src/ai`): the chat itself is the client library's
// (`@wikistow/client/assistant`), and this keeps it for the session, says
// it in the phone's words, and saves the person's own edits before an
// approved one. Pure, so it runs in Node's tests.
import type {
  AiFailureCode,
  AiSession,
  AiSessionOptions,
  appAgentOperations,
  ClientContext,
  createAiSession,
  linkablePages,
  listAppAgents,
  resolveLinked,
} from '@wikistow/client';
import type * as assistant from '@wikistow/client/assistant';
import type { headingId, readComment, streamingMarkdown } from '@wikistow/client/reader';
import { folderRow, pageRow, shown, type NodeRow, type Unnamed } from './pages';
import { heldText } from './publishing';
import { filled, type Words } from './words';

type AssistantWords = Words['assistant'];

/** The client library's chat and what it shows, once libsodium is ready (`device.ts`). */
export type AssistantLibrary = {
  AssistantChat: typeof assistant.AssistantChat;
  ChatUnreadable: typeof assistant.ChatUnreadable;
  ChatMentionsChanged: typeof assistant.ChatMentionsChanged;
  ChatMentionsUnchecked: typeof assistant.ChatMentionsUnchecked;
  matchMentions: typeof assistant.matchMentions;
  trimMessage: typeof assistant.trimMessage;
  draftOf: typeof assistant.draftOf;
  messageOfDraft: typeof assistant.messageOfDraft;
  editDraft: typeof assistant.editDraft;
  written: typeof assistant.written;
  typedInDraft: typeof assistant.typedInDraft;
  chooseInDraft: typeof assistant.chooseInDraft;
  createAiSession: typeof createAiSession;
  listAppAgents: typeof listAppAgents;
  proposalLabel: typeof assistant.proposalLabel;
  refusalOf: typeof assistant.refusalOf;
  lineDiff: typeof assistant.lineDiff;
  foldDiff: typeof assistant.foldDiff;
  toolResults: typeof assistant.toolResults;
  toolActivityOf: typeof assistant.toolActivityOf;
  failureDetail: typeof assistant.failureDetail;
  sessionFailureDetail: typeof assistant.sessionFailureDetail;
  streamingMarkdown: typeof streamingMarkdown;
  /** A reply read as a comment is, to draw natively (`ReplyMarkdown`). */
  readComment: typeof readComment;
  linkablePages: typeof linkablePages;
  headingId: typeof headingId;
  resolveLinked: typeof resolveLinked;
  MAX_PENDING: number;
  /** Noting on this phone that it is being added (`AddingHere`). */
  beginLocalEnrollment: (ctx: ClientContext) => Promise<appAgentOperations.LocalEnrollment>;
  finishLocalEnrollment: typeof appAgentOperations.finishLocalEnrollment;
  abandonLocalEnrollment: typeof appAgentOperations.abandonLocalEnrollment;
};

export type Chat = assistant.AssistantChat;
export type ChatState = assistant.ChatState;
export type ProposalItem = assistant.ProposalItem;
export type PageRef = assistant.PageRef;
export type Proposal = ProposalItem['proposal'];

/**
 * The chat open in this session, as the web keeps it across pages
 * (`chatStore`): one at a time, and only for the session (`ctx`) it was
 * started in. Starting another ends it; so does the session going, as at
 * a lock (`endFor`), which forgets the conversation and closes the agent's
 * own session.
 */
class AssistantStore {
  #held: { ctx: ClientContext; chat: Chat; ended?: AbortController } | null = null;
  readonly #listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  #changed() {
    for (const listener of this.#listeners) listener();
  }

  /** The chat of the session `ctx`, if one is open. */
  chatOf(ctx: ClientContext): Chat | null {
    return this.#held?.ctx === ctx ? this.#held.chat : null;
  }

  /** Start `chat`, ending any other. */
  start(ctx: ClientContext, chat: Chat, ended?: AbortController) {
    this.#end();
    this.#held = { ctx, chat, ...(ended && { ended }) };
    this.#changed();
  }

  // The chat ends, and with it any request its agent still has under way (`ended`).
  #end() {
    this.#held?.chat.close();
    this.#held?.ended?.abort();
  }

  /** End the chat of `ctx`: New conversation, or the session going. */
  endFor(ctx: ClientContext) {
    if (this.#held?.ctx !== ctx) return;
    this.#end();
    this.#held = null;
    this.#changed();
  }

  #shown = 0;

  /** How many times Merge… was asked to show again (`showMerge`), which draws it afresh. */
  mergeShown = () => this.#shown;

  /**
   * Show the open Merge… again, as when the system didn't present it over
   * another sheet (iOS presents one at a time): its host draws it afresh.
   */
  showMerge() {
    this.#shown += 1;
    this.#changed();
  }

  /** One of this person's agents was revoked here: a chat with it ends at once, as on the web. */
  agentRevoked(ctx: ClientContext, agentId: string) {
    const chat = this.chatOf(ctx);
    if (chat?.state().agent.agentId === agentId) chat.revoked();
  }
}

export const assistantStore = new AssistantStore();

/**
 * The AI conversation for the session's server, streamed through the
 * session's own `fetch` (`sessionFetch`, given up at a lock), as the web's
 * `openAiSession` goes through the browser's.
 */
export function aiSessionOpener(
  library: Pick<AssistantLibrary, 'createAiSession'>,
  server: string,
  send: typeof fetch,
): (options: AiSessionOptions) => AiSession {
  return (options) =>
    library.createAiSession({
      ...options,
      baseUrl: server,
      fetch: (url, init) => send(url, init),
    });
}

/**
 * Before an assistant's approved edit to a page, as the web's
 * `saveOpenDraft`: the person's own edits there are saved first, so the
 * edit merges onto them. Why it can't go now, or null: an editor's text
 * that still isn't saved, no connection, or a change of the page waiting
 * on this phone, which would come back as a conflict with this edit.
 */
export async function beforeEdit(
  words: Words,
  {
    saveEditors,
    live,
    waiting,
  }: {
    /** Save editors open on the page; true if some of it still isn't saved. */
    saveEditors: () => Promise<boolean>;
    live: () => boolean;
    /** How many changes of the page wait on this phone; null if that can't be read. */
    waiting: () => Promise<number | null>;
  },
): Promise<string | null> {
  if (await saveEditors()) return words.assistant.ownEditUnsaved;
  if (!live()) return words.pagePublish.needsConnection;
  const count = await waiting();
  // Read strictly: one that can't be read for now holds it too.
  if (count === null || count > 0) return words.assistant.chatSendsFirst;
  return null;
}

/**
 * Why a change of an assistant's that was approved can't go now, as the web
 * says it (`AssistantChatOptions.held`): a change made offline goes first,
 * or can't be read for now, told by their names, as the client's root loads
 * only once libsodium is ready; else that something went wrong.
 */
export function heldChange(words: Words, error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  if (name === 'SendsFirst' || name === 'QueueReadFailed') return words.assistant.chatChangeFirst;
  return heldText(words, error) ?? words.pagePublish.generic;
}

const unnamed = (words: Words): Unnamed => ({
  space: words.pages.space,
  folder: words.pages.unreadableFolder,
  page: words.assistant.untitled,
});

/** A page or folder referred to with `@` (#1982), by its name and look, as its row in the tree has them. */
export const mentionRow = (mention: assistant.Mention, words: Words): NodeRow =>
  mention.kind === 'page'
    ? pageRow({ ...mention.look, id: mention.id, title: mention.name } as never, unnamed(words))
    : {
        ...folderRow({ id: mention.id, metadata: mention.look } as never, unnamed(words)),
        name: shown(mention.name),
      };

/** Its whole path for the person: the space, the folders, then its own name. */
export const mentionPath = (mention: assistant.Mention, words: Words): string[] => [
  ...[...mention.above, ...mention.path].map(shown),
  mentionRow(mention, words).name,
];

/** How a mention is written in the message box, which holds only text. */
export const mentionLabel = (mention: assistant.Mention, words: Words): string =>
  `@${mentionRow(mention, words).name}`;

/**
 * What an `@` with `query` typed after it offers, of `listed`, or why
 * nothing (`status`); null where it is only text, as once it goes on past
 * any name. As the web's box has it.
 */
export function mentionChoices(
  library: Pick<AssistantLibrary, 'matchMentions'>,
  words: Words,
  query: string,
  listed: { all: readonly assistant.Mention[] | null; failed: boolean },
): { options: assistant.Mention[]; status: string | null } | null {
  const w = words.assistant;
  if (listed.all === null && !listed.failed) return { options: [], status: w.mentionLoading };
  const options = listed.all ? library.matchMentions(listed.all, query, w.untitled) : [];
  if (options.length > 0) return { options, status: null };
  if (/\s/u.test(query)) return null;
  const status = !listed.all
    ? w.mentionFailed
    : query
      ? filled(w.mentionNone, { query: shown(query) })
      : w.mentionEmpty;
  return { options, status };
}

/** Why a message with pages or folders in it wasn't sent (`ChatMentionsChanged`), and what to do. */
export function mentionsChanged(words: Words, changed: readonly assistant.MentionChanged[]) {
  const w = words.assistant;
  const named = (name: string) => shown(name.trim() ? name : w.untitled);
  return [
    ...changed.map(({ was, now }) =>
      now === null
        ? filled(w.mentionGone, { name: named(was.name) })
        : filled(w.mentionRenamed, { was: named(was.name), now: named(now) }),
    ),
    w.mentionNotSent,
  ].join(' ');
}

/** What a proposal does, in a few words (`proposalLabel`), in the phone's words. */
export function labelText(
  w: AssistantWords,
  label: ReturnType<AssistantLibrary['proposalLabel']>,
): string {
  return filled(w[`label_${label.key}`], label.values);
}

/** A tool call's activity line (`toolActivityOf`); a tool the words don't know shows its name. */
export function activityText(
  w: AssistantWords,
  activity: ReturnType<AssistantLibrary['toolActivityOf']>,
  name: string,
): string {
  if (!activity) return name;
  const { tool, unnamed, values } = activity;
  const without = `toolUnnamed_${tool}`;
  if (unnamed && without in w) return w[without as keyof AssistantWords];
  return filled(w[`tool_${tool}`], values);
}

/**
 * A tool's answer as a failed call's line shows it: the chat's own
 * refusals (`refusalOf`) in the phone's words, anyone else's as given,
 * which is the model's, in English.
 */
export function outputText(
  w: AssistantWords,
  refusal: ReturnType<AssistantLibrary['refusalOf']>,
  output: string,
  maxPending: number,
): string {
  return refusal ? filled(w[`refusal_${refusal}`], { number: String(maxPending) }) : output;
}

/** An AI failure in the phone's words, with the provider's own words where it gives them. */
export function failureText(w: AssistantWords, code: AiFailureCode, detail: string | null): string {
  const text = w[`failure_${code}`];
  return detail ? filled(w.failure_said, { text, detail }) : text;
}

/** The words for each state a proposal can be in, as the web's `STATE_LABELS`. */
const STATE_LABELS = {
  pending: 'pending',
  applying: 'applying',
  merging: 'merging',
  done: 'done',
  rejected: 'rejected',
  dropped: 'dropped',
  stale: 'notApplied',
  refused: 'notApplied',
  failed: 'notApplied',
  revoked: 'dropped',
} as const satisfies Record<ProposalItem['state'], string>;

export const stateText = (w: AssistantWords, state: ProposalItem['state']) =>
  w[`state_${STATE_LABELS[state]}`];

/** A place the assistant works in, and its access there, as the web's About line names it. */
export function placeText(
  w: AssistantWords,
  place: { name: string | null; access: string },
): string {
  const access =
    place.access === 'reader'
      ? w.accessReader
      : place.access === 'editor'
        ? w.accessEditor
        : place.access;
  return filled(w.aboutPlace, { name: place.name ?? w.aboutUnnamed, access });
}

/**
 * `template` split at its `{{name}}`s, each given in `parts` put in its
 * place, as the web's `Trans` puts elements in: for links inside a line.
 * Names not given stay as written.
 */
export function pieces<T>(template: string, parts: Record<string, T>): (string | T)[] {
  const out: (string | T)[] = [];
  let at = 0;
  for (const match of template.matchAll(/\{\{\s*(\w+)\s*\}\}/g)) {
    const name = match[1] ?? '';
    if (!(name in parts)) continue;
    if (match.index > at) out.push(template.slice(at, match.index));
    out.push(parts[name] as T);
    at = match.index + match[0].length;
  }
  if (at < template.length) out.push(template.slice(at));
  return out;
}

/** The diff's lines, prefixed as the web's `LineDiff` draws them, folds said in the phone's words. */
export function diffLines(
  w: AssistantWords,
  diff: ReturnType<AssistantLibrary['foldDiff']>,
): { kind: 'same' | 'removed' | 'added' | 'fold'; text: string }[] {
  return diff.map((line) =>
    line.kind === 'fold'
      ? { kind: 'fold', text: filled(w.diffUnchanged, { count: String(line.count) }) }
      : {
          kind: line.kind,
          text: `${line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '− ' : '  '}${line.text}`,
        },
  );
}
