// A space tree's read signs the phone out when the server says the session
// ended (#1422), as the assistant's links read the trees too.
import { ApiError } from '@wikistow/client/api';
import { describe, expect, it } from 'vite-plus/test';
import { hearsSignOut } from '../src/hears-sign-out.ts';

describe('a read that hears the session end', () => {
  it('signs out when the server says the session ended, and still fails the read', async () => {
    let signedOut = 0;
    const read = hearsSignOut(
      () => signedOut++,
      async () => {
        throw new ApiError(401, 'unauthenticated', 'Sign in again.');
      },
    );
    await expect(read()).rejects.toBeInstanceOf(ApiError);
    expect(signedOut).toBe(1);
  });

  it('leaves the session for any other failure, and answers what was read', async () => {
    let signedOut = 0;
    const failing = hearsSignOut(
      () => signedOut++,
      async () => {
        throw new ApiError(403, 'forbidden', 'No.');
      },
    );
    await expect(failing()).rejects.toThrow();
    expect(
      await hearsSignOut(
        () => signedOut++,
        async () => 'tree',
      )(),
    ).toBe('tree');
    expect(signedOut).toBe(0);
  });
});
