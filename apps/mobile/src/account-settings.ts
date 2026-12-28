// You → Account and Appearance (#1263): the account's name, avatar and
// email, and saving its language and palette, as the web's Settings
// (`packages/ui/src/settings/account.tsx`, `account/avatar-settings.tsx`).
// Kept apart from the screens, so it runs in Node's tests.
import { ApiError } from '@wikistow/client/api';
import { accountRoutes, ApiErrorBody } from '@wikistow/contracts';
import { codeOf, SECURITY_WAIT_MS, securityApi } from './account-security';
import { answerWithin } from './deadline';
import type { LookSaver } from './look';
import { sizeText } from './pages';
import { sessionFetch, type Session } from './session';
import { filled, type Words } from './words';

/** The server's calls for the account's own settings. */
export type AccountApi = ReturnType<typeof securityApi>;

/** What's wrong with `name` as a new name, said in `words`, or null. */
export function nameProblem(words: Words, name: string): string | null {
  const checked = accountRoutes.DisplayName.safeParse(name);
  if (checked.success) return null;
  // `DisplayName`'s checks, by their kind, as the web's form words them.
  const kind = checked.error.issues[0]?.code;
  if (kind === 'too_small') return words.you.nameEmpty;
  if (kind === 'too_big') return words.you.nameLong;
  return words.you.namePlain;
}

/** What's wrong with `email` as the account's new address, or null. */
export function emailProblem(words: Words, email: string, current: string | null): string | null {
  const typed = email.trim();
  if (!accountRoutes.Email.safeParse(typed).success) return words.you.emailInvalid;
  if (current !== null && typed.toLowerCase() === current.toLowerCase()) return words.you.emailSame;
  return null;
}

/** The words for what a change of the account threw. */
export function accountMessage(words: Words, error: unknown): string {
  const code = codeOf(error);
  if (code === 'name-taken') return words.you.nameTaken;
  if (code === 'email-taken') return words.you.emailTaken;
  if (code === 'payload-too-large') return words.you.tooLarge;
  if (code === 'unsupported-image') return words.you.avatarDamaged;
  // Retrying can't help: the server has no mail to send the link with.
  if (code === 'mail-off')
    return filled(words.you.mailOff, {
      administration: words.you.administration,
      adminSettings: words.you.adminSettings,
    });
  const said = (words.authErrors as Record<string, string | undefined>)[code];
  return said ?? words.authErrors.generic;
}

/** The name saved, as the server keeps it. */
export const saveName = (api: AccountApi, name: string) =>
  api.call(accountRoutes.setName, { body: { name } }).then((saved) => saved.name);

/** Shows the account in the list of people others pick from, or leaves it out. */
export const saveListed = (api: AccountApi, listed: boolean) =>
  api.call(accountRoutes.setListed, { body: { listed } });

/** Asks for the account's address to move to `email`; nothing changes until its link is opened. */
export const requestEmail = (api: AccountApi, email: string) =>
  api.call(accountRoutes.requestEmailChange, { body: { email: email.trim() } });

export const removeAvatar = (api: AccountApi) => api.call(accountRoutes.removeAvatar);

/**
 * How the account saves its language and palette (`Look`). `saved` is told
 * after each save the server took, to read the account again.
 */
export function lookSaver(
  session: Session,
  send: typeof fetch,
  accountId: string,
  saved: () => void = () => {},
): LookSaver {
  const api = securityApi(session, send);
  const then = <T>(answer: T) => {
    saved();
    return answer;
  };
  return {
    accountId,
    language: (body) => api.call(accountRoutes.setLanguage, { body }).then(then),
    theme: (theme) => api.call(accountRoutes.setTheme, { body: { theme } }).then(then),
  };
}

/** An image picked from the phone, as the picker describes it. */
export interface PickedImage {
  uri: string;
  mimeType: string | null;
  fileName: string | null;
  /** In bytes; null where the picker doesn't say. */
  fileSize: number | null;
}

const EXTENSION = /\.(jpe?g|png|gif|svg)$/i;
const TYPES: readonly string[] = ['image/jpeg', 'image/png', 'image/gif', 'image/svg+xml'];
const LIMIT = sizeText(accountRoutes.MAX_AVATAR_BYTES);

/** A quick look before uploading, as the web's: the server checks the bytes themselves. */
export function imageProblem(words: Words, image: PickedImage): string | null {
  const typed = image.mimeType !== null && TYPES.includes(image.mimeType);
  if (!typed && !EXTENSION.test(image.fileName ?? '')) return words.you.avatarWrongType;
  return sizeProblem(words, image.fileSize);
}

/** Too large to send, or null. */
export function sizeProblem(words: Words, size: number | null): string | null {
  if (size === null || size <= accountRoutes.MAX_AVATAR_BYTES) return null;
  return filled(words.you.avatarTooLarge, { size: sizeText(size), limit: LIMIT });
}

/** The formats and size an avatar can be, for under its row. */
export const avatarFormats = (words: Words) => filled(words.you.avatarFormats, { limit: LIMIT });

/**
 * Sends `bytes` as the account's avatar: its new ID. The wait for the
 * server's answer grows with the size, as for a page's files.
 */
export async function uploadAvatar(
  session: Session,
  send: typeof fetch,
  bytes: Uint8Array,
): Promise<accountRoutes.AvatarId> {
  const put = answerWithin(sessionFetch(session, send), SECURITY_WAIT_MS);
  let response: Response;
  try {
    response = await put(new URL(accountRoutes.AVATAR_UPLOAD_PATH, session.server).toString(), {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream' },
      // `fetch` reads a view of an ArrayBuffer; the file's bytes are one.
      body: bytes as Uint8Array<ArrayBuffer>,
    });
  } catch {
    throw new ApiError(0, 'network', 'No answer from the server');
  }
  const json: unknown = await response.json().catch(() => undefined);
  if (response.ok) {
    const parsed = accountRoutes.AvatarUpload.safeParse(json);
    if (parsed.success) return parsed.data.avatar;
    throw new ApiError(response.status, 'unreadable-response', 'Unexpected response');
  }
  const refused = ApiErrorBody.safeParse(json);
  throw refused.success
    ? new ApiError(response.status, refused.data.error.code, refused.data.error.message)
    : new ApiError(response.status, 'unreadable-response', 'Unexpected response');
}

/** Where the phone loads an avatar from: it needs no session. */
export const avatarAddress = (server: string, avatar: accountRoutes.AvatarId) =>
  new URL(accountRoutes.avatarUrl(avatar), server).toString();
