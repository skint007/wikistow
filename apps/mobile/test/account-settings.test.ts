import { describe, expect, it } from 'vite-plus/test';
import {
  accountMessage,
  emailProblem,
  imageProblem,
  lookSaver,
  nameProblem,
  sizeProblem,
  uploadAvatar,
} from '../src/account-settings.ts';
import type { Session } from '../src/session.ts';
import { wordsFor } from '../src/words.ts';

const words = wordsFor('en');
const SERVER = 'https://wiki.example.com';
const session = (): Session => ({ server: SERVER, cookie: 'better-auth.session_token=s.sig' });
const AVATAR = 'AbCdEfGhIjKlMnOpQrStUv';

/** A server that answers each request with `answer`, noting what it was sent. */
function server(answer: (request: Request) => Response | Promise<Response>) {
  const seen: Request[] = [];
  const send: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    seen.push(request);
    return answer(request);
  };
  return { send, seen };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('nameProblem', () => {
  it('says what’s wrong with a new name, as the web’s form does', () => {
    expect(nameProblem(words, 'Sam Rivers')).toBeNull();
    expect(nameProblem(words, '   ')).toBe(words.you.nameEmpty);
    expect(nameProblem(words, 'x'.repeat(101))).toBe(words.you.nameLong);
    expect(nameProblem(words, 'Sam‮Rivers')).toBe(words.you.namePlain);
  });
});

describe('emailProblem', () => {
  it('asks for an address, and not the one the account has', () => {
    expect(emailProblem(words, ' sam@example.com ', 'old@example.com')).toBeNull();
    expect(emailProblem(words, 'not an address', 'old@example.com')).toBe(words.you.emailInvalid);
    expect(emailProblem(words, 'OLD@example.com', 'old@example.com')).toBe(words.you.emailSame);
  });
});

describe('imageProblem', () => {
  const image = (over: object) => ({
    uri: 'file:///photo',
    mimeType: 'image/jpeg',
    fileName: 'photo.jpg',
    fileSize: 1000,
    ...over,
  });

  it('takes the formats the server takes, up to its size', () => {
    expect(imageProblem(words, image({}))).toBeNull();
    expect(imageProblem(words, image({ mimeType: null, fileName: 'me.PNG' }))).toBeNull();
    expect(imageProblem(words, image({ mimeType: 'image/heic', fileName: 'me.heic' }))).toBe(
      words.you.avatarWrongType,
    );
    expect(imageProblem(words, image({ fileSize: 3 * 1024 * 1024 }))).toBe(
      'That image is 3 MB. Avatars can be up to 2.5 MB.',
    );
    // A picker that doesn't say the size: the bytes are checked before sending.
    expect(imageProblem(words, image({ fileSize: null }))).toBeNull();
    expect(sizeProblem(words, 2.5 * 1024 * 1024)).toBeNull();
  });
});

describe('accountMessage', () => {
  it('says the server’s refusals in the web’s words', async () => {
    const { send } = server(() => json(409, { error: { code: 'name-taken', message: 'Taken' } }));
    const failed = await uploadAvatar(session(), send, new Uint8Array([1])).catch((e) => e);
    expect(accountMessage(words, failed)).toBe(words.you.nameTaken);
    expect(accountMessage(words, new Error('?'))).toBe(words.authErrors.generic);
    const mailOff = server(() => json(503, { error: { code: 'mail-off', message: 'No mail' } }));
    const off = await uploadAvatar(session(), mailOff.send, new Uint8Array([1])).catch((e) => e);
    expect(accountMessage(words, off)).toBe(
      'This server can’t send email yet, so nothing was sent. Its administrator can set up mail in Administration → Settings.',
    );
  });
});

describe('uploadAvatar', () => {
  it('sends the bytes with the session, and answers the new avatar', async () => {
    const { send, seen } = server(() => json(200, { avatar: AVATAR }));
    const bytes = new Uint8Array([137, 80, 78, 71]);
    expect(await uploadAvatar(session(), send, bytes)).toBe(AVATAR);
    const [request] = seen;
    expect(request?.method).toBe('PUT');
    expect(request?.url).toBe(`${SERVER}/api/me/avatar`);
    expect(request?.headers.get('content-type')).toBe('application/octet-stream');
    expect(request?.headers.get('cookie')).toBe('better-auth.session_token=s.sig');
    expect(new Uint8Array(await request!.arrayBuffer())).toEqual(bytes);
  });

  it('says what the server refused, and a server from before avatars', async () => {
    const refused = server(() =>
      json(415, { error: { code: 'unsupported-image', message: 'Not an image' } }),
    );
    await expect(uploadAvatar(session(), refused.send, new Uint8Array([1]))).rejects.toMatchObject({
      code: 'unsupported-image',
      status: 415,
    });
    const old = server(() => new Response('Not found', { status: 404 }));
    await expect(uploadAvatar(session(), old.send, new Uint8Array([1]))).rejects.toMatchObject({
      status: 404,
    });
  });

  it('calls no answer at all the network’s fault', async () => {
    const { send } = server(() => Promise.reject(new TypeError('offline')));
    await expect(uploadAvatar(session(), send, new Uint8Array([1]))).rejects.toMatchObject({
      code: 'network',
    });
  });
});

describe('lookSaver', () => {
  it('reads the account again after a save the server took, and not after one it refused', async () => {
    let saved = 0;
    const ok = server(() => json(200, { theme: 'oled' }));
    await lookSaver(session(), ok.send, 'a', () => (saved += 1)).theme('oled');
    expect(saved).toBe(1);
    expect(ok.seen[0]?.url).toBe(`${SERVER}/api/me/theme`);
    const refused = server(() => json(400, { error: { code: 'invalid-request', message: 'No' } }));
    await lookSaver(session(), refused.send, 'a', () => (saved += 1))
      .theme('oled')
      .catch(() => {});
    expect(saved).toBe(1);
  });
});
