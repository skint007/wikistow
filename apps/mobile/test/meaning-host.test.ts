import { Embedder, type EmbedAnswer, type PageAsk } from '@wikistow/client/meaning-worker';
import { describe, expect, it, vi } from 'vite-plus/test';
import { MeaningHost, READY_MS, vectorOf, type HostFiles } from '../src/meaning-host';

/** Base64url of a vector's bytes, as the page sends them. */
const encoded = (values: number[]) =>
  btoa(String.fromCharCode(...new Uint8Array(new Float32Array(values).buffer)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');

/** Model files that are here, or downloaded on first ask, in two parts each. */
function files({ downloads = false } = {}): HostFiles & { ensured: number } {
  let missing = downloads;
  const kept = {
    ensured: 0,
    ensure: async () => {
      kept.ensured += 1;
      const downloaded = missing;
      missing = false;
      return { downloaded };
    },
    parts: async (
      file: 'model' | 'tokenizer',
      each: (part: string, at: number, size: number, last: boolean) => boolean,
    ) => {
      if (each(`${file}-1`, 0, 6, false)) each(`${file}-2`, 3, 6, true);
    },
  };
  return kept;
}

/** A host with its page drawn: what it was told, and how the page answers. */
function drawn(host: MeaningHost) {
  const said: PageAsk[] = [];
  const key = host.shown()?.key;
  if (key === undefined) throw new Error('Not shown');
  host.attached(key, {
    say: (script) => {
      const json = /wikistowMeaning\((.*)\); true;$/.exec(script)?.[1];
      if (json) said.push(JSON.parse(json) as PageAsk);
    },
  });
  return {
    said,
    key,
    answer: (message: object) => host.heard(key, JSON.stringify(message)),
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('search by meaning’s page on the phone (#1269)', () => {
  it('reads a vector from the base64url of its bytes', () => {
    expect([...vectorOf(encoded([0.5, -1.25, 3]))]).toEqual([0.5, -1.25, 3]);
  });

  it('shows the page when started, hands it the files once it is ready, then asks the load', async () => {
    const model = files();
    const host = new MeaningHost(() => model);
    const answers: EmbedAnswer[] = [];
    const worker = host.start({ answer: (a) => answers.push(a), failed: () => {} });
    const page = drawn(host);
    worker.post({ id: 0, op: 'load', keep: true });
    await settle();
    // Nothing reaches a page that hasn't started.
    expect(page.said).toEqual([]);
    page.answer({ op: 'ready' });
    expect(page.said.map((asked) => (asked.op === 'file' ? asked.part : asked.op))).toEqual([
      'model-1',
      'model-2',
      'tokenizer-1',
      'tokenizer-2',
      'load',
    ]);
    expect(page.said.filter((asked) => asked.op === 'file' && asked.last)).toHaveLength(2);
    page.answer({ id: 0, op: 'load', from: 'files', heap: 1000 });
    expect(answers).toEqual([{ id: 0, op: 'load', from: 'files' }]);
    expect(host.heap).toBe(1000);
  });

  it('says a load that downloaded the files came from the network', async () => {
    const host = new MeaningHost(() => files({ downloads: true }));
    const answers: EmbedAnswer[] = [];
    const worker = host.start({ answer: (a) => answers.push(a), failed: () => {} });
    const page = drawn(host);
    page.answer({ op: 'ready' });
    worker.post({ id: 3, op: 'load', keep: true });
    await settle();
    page.answer({ id: 3, op: 'load', from: 'files' });
    expect(answers).toEqual([{ id: 3, op: 'load', from: 'network' }]);
  });

  it('answers a load whose files couldn’t be had with an error', async () => {
    const host = new MeaningHost(() => ({
      ensure: () => Promise.reject(new Error('Couldn’t download it')),
      parts: async () => {},
    }));
    const answers: EmbedAnswer[] = [];
    const worker = host.start({ answer: (a) => answers.push(a), failed: () => {} });
    worker.post({ id: 1, op: 'load', keep: true });
    await settle();
    expect(answers).toEqual([{ id: 1, op: 'error', message: 'Couldn’t download it' }]);
  });

  it('gives vectors back as numbers, and stops when its page goes', async () => {
    const host = new MeaningHost(() => files());
    const answers: EmbedAnswer[] = [];
    let failed = 0;
    const worker = host.start({ answer: (a) => answers.push(a), failed: () => (failed += 1) });
    const page = drawn(host);
    page.answer({ op: 'ready' });
    worker.post({ id: 2, op: 'embed', kind: 'query', texts: ['soup'] });
    expect(page.said.at(-1)).toEqual({ id: 2, op: 'embed', kind: 'query', texts: ['soup'] });
    page.answer({ id: 2, op: 'embed', vectors: [encoded([1, 2])], tokens: [3] });
    expect(answers).toHaveLength(1);
    const [embedded] = answers;
    expect(embedded?.op === 'embed' && [...(embedded.vectors[0] ?? [])]).toEqual([1, 2]);
    host.gone(page.key);
    expect(failed).toBe(1);
    expect(host.shown()).toBeNull();
    // What a page gone says after is nobody's.
    page.answer({ id: 4, op: 'count', counts: [1] });
    expect(answers).toHaveLength(1);
  });

  it('runs the client library’s Embedder, and hides the page once it stops', async () => {
    const host = new MeaningHost(() => files());
    const embedder = new Embedder({ keep: true, start: host.start });
    const counting = embedder.count(['bean', 'soup']);
    const page = drawn(host);
    page.answer({ op: 'ready' });
    await settle();
    const load = page.said.find((asked) => asked.op === 'load');
    page.answer({ id: load?.op === 'load' ? load.id : -1, op: 'load', from: 'files' });
    await settle();
    const count = page.said.find((asked) => asked.op === 'count');
    expect(count).toMatchObject({ op: 'count', words: ['bean', 'soup'] });
    page.answer({ id: count?.op === 'count' ? count.id : -1, op: 'count', counts: [1, 2] });
    await expect(counting).resolves.toEqual([1, 2]);
    embedder.stop();
    expect(host.shown()).toBeNull();
  });

  it('stops handing a page that went its files, and says nothing to the next page for it', async () => {
    let release = () => {};
    const handed: string[] = [];
    const host = new MeaningHost(() => ({
      ensure: async () => ({ downloaded: false }),
      parts: async (file, each) => {
        handed.push(`${file}-1`);
        if (!each(`${file}-1`, 0, 6, false)) return;
        // The phone reads the next part while the page goes.
        await new Promise<void>((resolve) => (release = resolve));
        handed.push(`${file}-2`);
        each(`${file}-2`, 3, 6, true);
      },
    }));
    let failed = 0;
    const worker = host.start({ answer: () => {}, failed: () => (failed += 1) });
    const page = drawn(host);
    page.answer({ op: 'ready' });
    worker.post({ id: 0, op: 'load', keep: true });
    await settle();
    host.gone(page.key);
    expect(failed).toBe(1);
    // The next start draws a page of its own.
    host.start({ answer: () => {}, failed: () => {} });
    const next = drawn(host);
    next.answer({ op: 'ready' });
    release();
    await settle();
    expect(next.said).toEqual([]);
    expect(handed).toEqual(['model-1', 'model-2']);
    expect(page.said.map((asked) => (asked.op === 'file' ? asked.part : asked.op))).toEqual([
      'model-1',
    ]);
  });

  it('fails a run whose page never says it is ready, so the queue tries again later', () => {
    vi.useFakeTimers();
    try {
      const host = new MeaningHost(() => files());
      let failed = 0;
      host.start({ answer: () => {}, failed: () => (failed += 1) });
      vi.advanceTimersByTime(READY_MS - 1);
      expect(failed).toBe(0);
      vi.advanceTimersByTime(1);
      expect(failed).toBe(1);
      expect(host.shown()).toBeNull();
      // One that says so in time isn't failed.
      host.start({ answer: () => {}, failed: () => (failed += 1) });
      drawn(host).answer({ op: 'ready' });
      vi.advanceTimersByTime(READY_MS * 2);
      expect(failed).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
