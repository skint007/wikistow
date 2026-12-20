import { describe, expect, it, vi } from 'vite-plus/test';
import { SentIndex } from '../src/sent-index';

describe('the index the app sent', () => {
  it('asks for one not sent yet, and answers once it comes', async () => {
    const sent = new SentIndex<string>();
    const want = vi.fn();
    const read = sent.read(want);
    expect(want).toHaveBeenCalledOnce();
    sent.set('index');
    await expect(read).resolves.toBe('index');
    // One sent answers at once, asking nothing.
    await expect(sent.read(want)).resolves.toBe('index');
    expect(want).toHaveBeenCalledOnce();
  });

  it('waits while the app builds it again, and answers none once a build fails', async () => {
    const sent = new SentIndex<string>();
    sent.set('index');
    sent.set(null);
    const read = sent.read(() => {});
    sent.set('failed');
    await expect(read).resolves.toBeNull();
  });

  it('waits for one that has what is read, as a page’s headings the app reads after its build', async () => {
    const sent = new SentIndex<{ named: boolean }>();
    sent.set({ named: false });
    const read = sent.read(
      () => {},
      (index) => index.named,
    );
    let answered = false;
    void read.then(() => (answered = true));
    await Promise.resolve();
    expect(answered).toBe(false);
    sent.set({ named: true });
    await expect(read).resolves.toEqual({ named: true });
    // None once a build fails, whatever it waited for.
    const failing = sent.read(
      () => {},
      () => false,
    );
    sent.set('failed');
    await expect(failing).resolves.toBeNull();
  });
});
