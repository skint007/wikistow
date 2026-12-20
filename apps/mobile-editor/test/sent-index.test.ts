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
});
