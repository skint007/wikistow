import { ApiError } from '@wikistow/client/api';
import { describe, expect, it } from 'vite-plus/test';
import {
  definitelyRefused,
  finishLanded,
  HeldRotation,
  sameKeyring,
  sendRotation,
  type LandedSteps,
  type RotationSteps,
} from '../src/replace-keys.ts';
import { LockedMeanwhile } from '../src/vault-keys.ts';

/** The steps of a send, each answering as told, and what was done. */
function steps(over: Partial<RotationSteps> = {}) {
  const done: string[] = [];
  const all: RotationSteps = {
    statementHash: 'hash',
    keepSent: async (hash) => void done.push(hash === null ? 'forget sent' : `keep sent ${hash}`),
    send: async () => void done.push('send'),
    isLocked: (error) => error instanceof LockedMeanwhile,
    landed: async () => {
      done.push('landed?');
      return false;
    },
    finish: async () => void done.push('finish'),
    drop: () => void done.push('drop'),
    ...over,
  };
  return { all, done };
}

describe('sending a rotation', () => {
  it('keeps its statement as sent before it goes, then finishes', async () => {
    const { all, done } = steps();
    expect(await sendRotation(all)).toEqual({ kind: 'done' });
    expect(done).toEqual(['keep sent hash', 'send', 'finish']);
  });

  it('sends nothing when the phone can’t note the statement first', async () => {
    const { all, done } = steps({
      keepSent: () => Promise.reject(new Error('Storage full')),
    });
    expect(await sendRotation(all)).toEqual({ kind: 'again', why: 'notKept' });
    expect(done).not.toContain('send');
  });

  it('finishes when a lost answer turns out to have landed', async () => {
    const { all, done } = steps({
      send: () => Promise.reject(new ApiError(0, 'network', 'No answer')),
      landed: async () => true,
    });
    expect(await sendRotation(all)).toEqual({ kind: 'done' });
    expect(done).toEqual(['keep sent hash', 'finish']);
  });

  it('sends the same again when there was no clear answer, dropping nothing', async () => {
    const { all, done } = steps({
      send: () => Promise.reject(new ApiError(0, 'network', 'No answer')),
    });
    expect(await sendRotation(all)).toEqual({ kind: 'again', why: 'noAnswer' });
    expect(done).not.toContain('drop');
    // Nor when the server can't say whether it landed.
    const unsure = steps({
      send: () => Promise.reject(new ApiError(409, 'stale-head', 'Moved')),
      landed: () => Promise.reject(new ApiError(0, 'network', 'No answer')),
    });
    expect(await sendRotation(unsure.all)).toEqual({ kind: 'again', why: 'noAnswer' });
    expect(unsure.done).not.toContain('drop');
  });

  it('drops the keys only on one of the rotation’s own refusals, once the server says it didn’t land', async () => {
    const refusal = new ApiError(409, 'stale-head', 'Moved');
    const { all, done } = steps({ send: () => Promise.reject(refusal) });
    expect(await sendRotation(all)).toEqual({ kind: 'dropped', why: 'refused', error: refusal });
    expect(done).toEqual(['keep sent hash', 'landed?', 'forget sent', 'drop']);
    const exists = steps({
      send: () => Promise.reject(new ApiError(409, 'rotation-exists', 'Already')),
    });
    expect(await sendRotation(exists.all)).toEqual({ kind: 'dropped', why: 'exists' });
  });

  it('sends again after a recent sign-in the person didn’t give', async () => {
    const { all } = steps({
      send: () => Promise.reject(new ApiError(403, 'reauth-required', 'Sign in')),
    });
    expect(await sendRotation(all)).toEqual({ kind: 'again', why: 'reauth' });
  });

  it('says nothing went when the vault locked before it was sent', async () => {
    const { all, done } = steps({ send: () => Promise.reject(new LockedMeanwhile()) });
    expect(await sendRotation(all)).toEqual({ kind: 'dropped', why: 'locked' });
    expect(done).not.toContain('landed?');
  });

  it('counts as landed whatever finishing came to', async () => {
    const { all } = steps({ finish: () => Promise.reject(new Error('No session')) });
    expect(await sendRotation(all)).toEqual({ kind: 'done' });
  });
});

describe('after a rotation landed', () => {
  /** The landed steps, noting each, with whether the old vault is open then. */
  function landed(over: Partial<LandedSteps> = {}) {
    const done: string[] = [];
    let open = true;
    let remembering = true;
    const all: LandedSteps = {
      closeOld: async () => {
        remembering = false;
        done.push('close');
      },
      keepEdits: async () => void done.push(remembering ? 'edits, remembering' : 'edits'),
      lock: async (after) => {
        open = false;
        done.push('lock');
        await after();
        done.push('ask passphrase');
      },
      keepRotated: async () => void done.push(open ? 'anchor, old open' : 'anchor'),
      ...over,
    };
    return { all, done };
  }

  it('closes the old vault at once, then saves edits, locks, and only then takes the new keys', async () => {
    const { all, done } = landed();
    await finishLanded(all);
    expect(done).toEqual(['close', 'edits', 'lock', 'anchor', 'ask passphrase']);
  });

  it('still locks when a step before fails, and asks for the passphrase when keeping the keys fails', async () => {
    const { all, done } = landed({
      closeOld: () => Promise.reject(new Error('Keystore')),
      keepEdits: () => Promise.reject(new Error('Editor')),
      keepRotated: () => Promise.reject(new Error('Storage full')),
    });
    await finishLanded(all);
    expect(done).toEqual(['lock', 'ask passphrase']);
  });
});

describe('a rotation held', () => {
  it('sends once at a time, and counts as sent from its first try', async () => {
    let answer!: () => void;
    const held = new HeldRotation({ id: 'prepared' }, true);
    const { all } = steps({
      send: () =>
        new Promise<void>((resolve) => {
          answer = resolve;
        }),
    });
    const first = held.send(all);
    expect(held.send(all)).toBe(first);
    // Kept as sent first, then it goes.
    for (let i = 0; i < 5 && !held.sent; i++) await Promise.resolve();
    expect(held.sent).toBe(true);
    answer();
    expect(await first).toEqual({ kind: 'done' });
    expect(held.ended).toEqual({ kind: 'done' });
    expect(held.running).toBeNull();
  });

  it('isn’t ended by an unclear answer, so the same one is sent again', async () => {
    const held = new HeldRotation({ id: 'prepared' }, false);
    const { all } = steps({
      send: () => Promise.reject(new ApiError(0, 'network', 'No answer')),
    });
    expect(await held.send(all)).toEqual({ kind: 'again', why: 'noAnswer' });
    expect(held.ended).toBeNull();
    expect(held.sent).toBe(true);
  });

  it('asks a silent server nothing more once given up as the app is left, and asks again next time (#1911)', async () => {
    const held = new HeldRotation({ id: 'prepared' }, false);
    let giveUp = () => {};
    let asked = 0;
    const { all } = steps({
      send: () =>
        new Promise<void>((_, reject) => {
          giveUp = () => reject(new ApiError(0, 'network', 'No answer'));
        }),
      landed: async () => {
        asked += 1;
        return true;
      },
    });
    const left = held.send(all);
    while (!held.sent) await Promise.resolve();
    held.leave();
    giveUp();
    expect(await left).toEqual({ kind: 'again', why: 'noAnswer' });
    expect(asked).toBe(0);
    // Left with nothing under way says nothing of the next send.
    held.leave();
    const again = held.send(all);
    await new Promise<void>((resolve) => setImmediate(resolve));
    giveUp();
    expect(await again).toEqual({ kind: 'done' });
    expect(asked).toBe(1);
  });
});

describe('the parts', () => {
  it('tells the rotation’s own refusals from answers that say nothing of it', () => {
    expect(definitelyRefused(new ApiError(409, 'stale-head', 'x'))).toBe(true);
    expect(definitelyRefused(new ApiError(403, 'reauth-required', 'x'))).toBe(false);
    expect(definitelyRefused(new ApiError(429, 'rate-limited', 'x'))).toBe(false);
    expect(definitelyRefused(new ApiError(503, 'network', 'x'))).toBe(false);
    expect(definitelyRefused(new Error('x'))).toBe(false);
  });

  it('knows the rotation’s keyring in a wrapper served', () => {
    const sent = { keyring: { nonce: 'n', ciphertext: 'c' } };
    expect(
      sameKeyring({ format: 2, keyring: { nonce: 'n', ciphertext: 'c' } } as never, sent),
    ).toBe(true);
    expect(
      sameKeyring({ format: 2, keyring: { nonce: 'n', ciphertext: 'd' } } as never, sent),
    ).toBe(false);
    expect(sameKeyring({ format: 1 }, sent)).toBe(false);
  });
});
