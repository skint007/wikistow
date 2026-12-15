import { describe, expect, it } from 'vite-plus/test';
import { ApiError } from '../src/api/client.ts';
import { confirmNewPassphrase, MIN_PASSPHRASE, passphraseProblem } from '../src/index.ts';

const passphrase = 'correct horse battery staple';
const fields = { passphrase, repeat: passphrase, accountPassword: 'a long account password' };

describe('a new vault passphrase', () => {
  it('names what is wrong with it', () => {
    expect(passphraseProblem({ ...fields, passphrase: 'x'.repeat(MIN_PASSPHRASE - 1) })).toBe(
      'tooShort',
    );
    expect(passphraseProblem({ ...fields, repeat: `${passphrase}!` })).toBe('mismatch');
    expect(passphraseProblem({ ...fields, accountPassword: '' })).toBe('needPassword');
    expect(passphraseProblem({ ...fields, accountPassword: ` ${passphrase.toUpperCase()} ` })).toBe(
      'samePassword',
    );
    expect(passphraseProblem(fields)).toBeNull();
  });

  it('sends only the account password, and only once the two differ', async () => {
    const sent: string[] = [];
    const verify = async (password: string) => void sent.push(password);
    expect(await confirmNewPassphrase({ ...fields, accountPassword: passphrase }, verify)).toEqual({
      problem: 'samePassword',
    });
    expect(sent).toEqual([]);
    expect(await confirmNewPassphrase(fields, verify)).toEqual({ value: passphrase });
    expect(sent).toEqual([fields.accountPassword]);
  });

  it('says a wrong account password, and passes on anything else', async () => {
    const wrong = () => Promise.reject(new ApiError(401, 'wrong-password', 'No'));
    expect(await confirmNewPassphrase(fields, wrong)).toEqual({ problem: 'wrongPassword' });
    const down = new ApiError(0, 'network', 'No answer');
    await expect(confirmNewPassphrase(fields, () => Promise.reject(down))).rejects.toBe(down);
  });
});
