import { ApiError } from '@wikistow/client/api';
import { describe, expect, it, vi } from 'vite-plus/test';
import {
  sharedReauth,
  accountActions,
  accountMarks,
  adminMessage,
  aiFailure,
  aiForm,
  countOf,
  invitationEmail,
  mailForm,
  portOf,
  secretFrom,
  secretValue,
  urlInvalid,
  type AdminAccount,
  type AdminApi,
} from '../src/admin.ts';
import { wordsFor } from '../src/words.ts';

const words = wordsFor('en');
const w = words.admin;

const account = (over: Partial<AdminAccount> = {}): AdminAccount => ({
  id: '00000000-0000-4000-8000-000000000001',
  email: 'fern@example.com',
  name: 'Fern',
  role: 'user',
  emailVerified: true,
  twoFactorEnabled: false,
  suspended: false,
  createdAt: '2026-12-01T00:00:00.000Z',
  sessionCount: 1,
  lastSeenAt: null,
  ...over,
});

/** An admin API that records what was called, with which route path, params and body. */
function recording() {
  const calls: { path: string; input: unknown }[] = [];
  const api = {
    call: vi.fn(async (route: { path: string }, input?: unknown) => {
      calls.push({ path: route.path, input });
      return { ok: true };
    }),
  } as unknown as AdminApi;
  return { api, calls };
}

describe('accountActions', () => {
  it('offers the web menu in its order, and asks before revoking', async () => {
    const actions = accountActions(w, account(), 'someone-else');
    expect(actions.map((a) => a.label)).toEqual([w.makeAdmin, w.suspend, w.revoke]);
    expect(actions.map((a) => a.confirm === undefined)).toEqual([true, true, false]);
    expect(actions[2]?.confirm?.body).toContain('Fern');

    const { api, calls } = recording();
    for (const action of actions) await action.run(api);
    expect(calls).toEqual([
      {
        path: '/api/admin/accounts/:id/role',
        input: { params: { id: account().id }, body: { role: 'admin' } },
      },
      { path: '/api/admin/accounts/:id/suspend', input: { params: { id: account().id } } },
      { path: '/api/admin/accounts/:id/revoke-sessions', input: { params: { id: account().id } } },
    ]);
  });

  it('turns an administrator back, reactivates, and resends a verification', async () => {
    const actions = accountActions(
      w,
      account({ role: 'admin', suspended: true, emailVerified: false }),
      null,
    );
    expect(actions.map((a) => a.label)).toEqual([w.removeAdmin, w.reactivate, w.revoke, w.resend]);
    const { api, calls } = recording();
    await actions[0]?.run(api);
    await actions[1]?.run(api);
    await actions[3]?.run(api);
    expect(calls.map((c) => c.path)).toEqual([
      '/api/admin/accounts/:id/role',
      '/api/admin/accounts/:id/reactivate',
      '/api/admin/accounts/:id/resend-verification',
    ]);
    expect(calls[0]?.input).toMatchObject({ body: { role: 'user' } });
    expect(actions[3]?.done).toBe('Sent a new link to \u2068fern@example.com\u2069.');
  });

  it('gives the administrator nothing to do to their own account', () => {
    expect(accountActions(w, account(), account().id)).toEqual([]);
  });

  it('names an account not set up by its address, shown safely', () => {
    const [role] = accountActions(w, account({ name: '', email: 'a‮b@example.com' }), null);
    expect(role?.done).toBe('\u2068a[U+202E]b@example.com\u2069 is now an administrator.');
  });
});

describe('accountMarks', () => {
  it('marks what the web badges', () => {
    expect(accountMarks(w, account())).toEqual([]);
    expect(
      accountMarks(
        w,
        account({ role: 'admin', suspended: true, emailVerified: false, twoFactorEnabled: true }),
      ),
    ).toEqual([w.adminBadge, w.suspendedBadge, w.unverifiedBadge, w.twoFactorBadge]);
  });
});

describe('invitationEmail', () => {
  it('takes an empty address as a link anyone can use, and refuses what is not one', () => {
    expect(invitationEmail('')).toBe('');
    // As the web's form: spaces alone are no address, and no empty one either.
    expect(invitationEmail('  ')).toBeNull();
    expect(invitationEmail('a..b@example.com')).toBeNull();
    expect(invitationEmail(' sam@example.com ')).toBe('sam@example.com');
    expect(invitationEmail('sam')).toBeNull();
    expect(invitationEmail('sam@example')).toBeNull();
  });
});

describe('secrets', () => {
  it('keeps a saved one, removes it, or sends what was typed', () => {
    expect(secretFrom(true)).toEqual({ kind: 'keep' });
    expect(secretFrom(false)).toEqual({ kind: 'enter', value: '' });
    expect(secretValue({ kind: 'keep' })).toBeUndefined();
    expect(secretValue({ kind: 'remove' })).toBeNull();
    expect(secretValue({ kind: 'enter', value: '' })).toBeUndefined();
    expect(secretValue({ kind: 'enter', value: 'hunter2' })).toBe('hunter2');
  });
});

describe('numbers and addresses', () => {
  it('reads a port and a count as the web does', () => {
    expect(portOf('')).toBeNull();
    expect(portOf('587')).toBe(587);
    expect(portOf('0')).toBeUndefined();
    expect(portOf('65536')).toBeUndefined();
    expect(portOf('5.5')).toBeUndefined();
    expect(countOf(' ')).toBeNull();
    expect(countOf('4096')).toBe(4096);
    expect(countOf('0')).toBeUndefined();
    expect(countOf('2000000')).toBeUndefined();
  });

  it('wants an http or https base URL', () => {
    expect(urlInvalid('')).toBe(false);
    expect(urlInvalid('https://api.example.com/v1')).toBe(false);
    expect(urlInvalid('ftp://example.com')).toBe(true);
    expect(urlInvalid('example.com')).toBe(true);
  });
});

describe('forms', () => {
  it('sends empty mail fields as cleared and a kept password as left out', () => {
    expect(
      mailForm({
        host: ' smtp.example.com ',
        port: '587',
        security: 'starttls',
        username: ' ',
        password: { kind: 'keep' },
        from: '',
      }),
    ).toEqual({
      host: 'smtp.example.com',
      port: 587,
      security: 'starttls',
      username: null,
      from: null,
      password: undefined,
    });
  });

  it('sends the AI form as the web does', () => {
    expect(
      aiForm({
        style: 'anthropic',
        baseUrl: 'https://api.anthropic.com ',
        apiKey: { kind: 'remove' },
        model: ' claude ',
        maxOutputTokens: '',
        requestsPerMinute: '30',
      }),
    ).toEqual({
      style: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      apiKey: null,
      model: 'claude',
      maxOutputTokens: null,
      requestsPerMinute: 30,
    });
  });
});

describe('messages', () => {
  it("says a known code in the phone's words, and the server's own message otherwise", () => {
    expect(adminMessage(words, new ApiError(403, 'forbidden', 'Administrators only'))).toBe(
      w.forbidden,
    );
    expect(adminMessage(words, new ApiError(401, 'reauth-required', 'x'))).toBe(
      words.authErrors['reauth-required'],
    );
    expect(
      adminMessage(words, new ApiError(502, 'mail-failed', 'The mail server refused the login.')),
    ).toBe(words.authErrors.generic);
    expect(
      adminMessage(words, new ApiError(400, 'mail-failed', 'The mail server refused the login.')),
    ).toBe('The mail server refused the login.');
    expect(adminMessage(words, new Error('boom'))).toBe(words.authErrors.generic);
    expect(adminMessage(words, new ApiError(409, 'invitation-exists', 'x'))).toBe(
      w.errorInvitationExists,
    );
    expect(adminMessage(words, new ApiError(503, 'mail-off', 'x'))).toBe(
      'This server can’t send email yet, so nothing was sent. Its administrator can set up mail in Administration → Settings.',
    );
  });

  it("adds the provider's own words to a failed check", () => {
    expect(aiFailure(w, 'key-rejected', undefined)).toBe(w.aiFailureKeyRejected);
    expect(aiFailure(w, 'too-long', 'no')).toBe(`${w.aiFailureFailed} The provider said: “no”`);
  });
});

describe('one prompt for changes and lookups (#1376)', () => {
  const refused = new ApiError(403, 'reauth-required', 'Sign in again');
  const needs = (error: unknown) => error instanceof ApiError && error.code === 'reauth-required';
  /** A prompt that counts its asks and answers when told. */
  function prompt() {
    const state = { asks: 0, answer: (_yes: boolean) => {} };
    const withReauth = async <T>(action: () => Promise<T>): Promise<T> => {
      try {
        return await action();
      } catch (error) {
        if (!needs(error)) throw error;
        state.asks++;
        const yes = await new Promise<boolean>((resolve) => (state.answer = resolve));
        if (!yes) throw error;
        return action();
      }
    };
    return { state, shared: sharedReauth(withReauth, needs) };
  }
  /** A request refused until the person has confirmed. */
  const request = (confirmed: { now: boolean }, value: string) => async () => {
    if (!confirmed.now) throw refused;
    return value;
  };

  it('asks once for two requests at the same time, and both go once confirmed', async () => {
    const { state, shared } = prompt();
    const confirmed = { now: false };
    const save = shared(request(confirmed, 'saved'));
    const list = shared(request(confirmed, 'listed'));
    await vi.waitFor(() => expect(state.asks).toBe(1));
    confirmed.now = true;
    state.answer(true);
    expect(await Promise.all([save, list])).toEqual(['saved', 'listed']);
    expect(state.asks).toBe(1);
  });

  it('fails both as refused when the person says no, and asks afresh next time', async () => {
    const { state, shared } = prompt();
    const confirmed = { now: false };
    const save = shared(request(confirmed, 'saved'));
    const list = shared(request(confirmed, 'listed'));
    await vi.waitFor(() => expect(state.asks).toBe(1));
    state.answer(false);
    await expect(save).rejects.toBe(refused);
    await expect(list).rejects.toBe(refused);
    const again = shared(request(confirmed, 'again'));
    await vi.waitFor(() => expect(state.asks).toBe(2));
    confirmed.now = true;
    state.answer(true);
    expect(await again).toBe('again');
  });

  it('sends again unasked a request refused late, for a prompt confirmed while it went', async () => {
    const { state, shared } = prompt();
    const confirmed = { now: false };
    // The lookup reaches the server before the confirmation, its refusal comes after.
    let refuseLookup!: () => void;
    let lookups = 0;
    const lookup = shared(async () => {
      lookups++;
      if (lookups === 1) {
        await new Promise<void>((resolve) => (refuseLookup = resolve));
        throw refused;
      }
      return 'listed';
    });
    const save = shared(request(confirmed, 'saved'));
    await vi.waitFor(() => expect(state.asks).toBe(1));
    confirmed.now = true;
    state.answer(true);
    expect(await save).toBe('saved');
    refuseLookup();
    expect(await lookup).toBe('listed');
    expect(state.asks).toBe(1);
  });

  it('fails a request refused late as the prompt it overlapped was cancelled, asking nothing more', async () => {
    const { state, shared } = prompt();
    const confirmed = { now: false };
    let refuseSave!: () => void;
    let saves = 0;
    const save = shared(async () => {
      saves++;
      if (saves === 1) {
        await new Promise<void>((resolve) => (refuseSave = resolve));
        throw refused;
      }
      return 'saved';
    });
    const lookup = shared(request(confirmed, 'listed'));
    await vi.waitFor(() => expect(state.asks).toBe(1));
    state.answer(false);
    await expect(lookup).rejects.toBe(refused);
    // A Refresh after the cancel asks afresh, and is confirmed.
    const refresh = shared(request(confirmed, 'refreshed'));
    await vi.waitFor(() => expect(state.asks).toBe(2));
    confirmed.now = true;
    state.answer(true);
    expect(await refresh).toBe('refreshed');
    // Save's refusal comes now: it was under the cancelled prompt, so it fails, unsent again.
    refuseSave();
    await expect(save).rejects.toBe(refused);
    expect(saves).toBe(1);
    expect(state.asks).toBe(2);
  });

  it('passes other failures straight on', async () => {
    const { state, shared } = prompt();
    await expect(
      shared(async () => {
        throw new Error('down');
      }),
    ).rejects.toThrow('down');
    expect(state.asks).toBe(0);
  });
});
