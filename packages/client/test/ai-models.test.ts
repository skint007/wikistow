// The AI model list in Administration → Settings (#1376): asked only when
// the form can, shown only for the values it was fetched with, and only
// the latest request's answer counts.
import { describe, expect, it } from 'vite-plus/test';
import { ModelListing, modelsKey, modelsMatching, modelsRequest } from '../src/ai-models.ts';

const free = { style: false, baseUrl: false };
const form = (baseUrl: string, apiKey?: string | null) =>
  modelsRequest({ style: 'openai', baseUrl, apiKey }, free)!;

/** A request that answers when told. */
function later<T>() {
  let answer!: (value: T) => void;
  let fail!: (error: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    answer = resolve;
    fail = reject;
  });
  return { promise, answer, fail };
}

describe('asking for the models', () => {
  it('needs a style and a base URL that looks like one, given or set by the environment', () => {
    expect(
      modelsRequest({ style: null, baseUrl: 'https://a.example', apiKey: null }, free),
    ).toBeNull();
    expect(modelsRequest({ style: 'openai', baseUrl: ' ', apiKey: null }, free)).toBeNull();
    expect(modelsRequest({ style: 'openai', baseUrl: 'a.example', apiKey: null }, free)).toBeNull();
    expect(
      modelsRequest(
        { style: null, baseUrl: '', apiKey: undefined },
        { style: true, baseUrl: true },
      ),
    ).toEqual({ style: null, baseUrl: null, apiKey: undefined });
    expect(form(' https://a.example/v1 ')).toMatchObject({ baseUrl: 'https://a.example/v1' });
  });

  it('tells the saved key from none', () => {
    expect(modelsKey(form('https://a.example'))).not.toBe(
      modelsKey(form('https://a.example', null)),
    );
  });
});

describe('the listing', () => {
  it('shows a list only for the values it was fetched with', async () => {
    const listing = new ModelListing();
    const a = form('https://a.example');
    await listing.list(a, async () => ({ ok: true, models: [{ id: 'one', name: null }] }));
    expect(listing.for(a).models).toEqual([{ id: 'one', name: null }]);
    expect(listing.for(form('https://b.example')).models).toBeNull();
    expect(listing.for(null).models).toBeNull();
  });

  it('drops the list and error before it as a new request starts', async () => {
    const listing = new ModelListing();
    const a = form('https://a.example');
    await listing.list(a, async () => {
      throw new Error('down');
    });
    expect(listing.for(a).error).toBeInstanceOf(Error);
    const b = form('https://b.example');
    const asked = later<{ ok: false; reason: string }>();
    const going = listing.list(b, () => asked.promise);
    expect(listing.for(b)).toEqual({ pending: true, models: null, reason: null, error: null });
    expect(listing.for(a).error).toBeNull();
    asked.answer({ ok: false, reason: 'No such host.' });
    await going;
    expect(listing.for(b).reason).toBe('No such host.');
  });

  it('keeps only the latest request’s answer, for provider A after B too', async () => {
    const listing = new ModelListing();
    const a = form('https://a.example');
    const b = form('https://b.example');
    const forA = later<{ ok: true; models: { id: string; name: null }[] }>();
    const forB = later<{ ok: true; models: { id: string; name: null }[] }>();
    const first = listing.list(a, () => forA.promise);
    const second = listing.list(b, () => forB.promise);
    forB.answer({ ok: true, models: [{ id: 'b-model', name: null }] });
    await second;
    forA.answer({ ok: true, models: [{ id: 'a-model', name: null }] });
    await first;
    expect(listing.for(b).models).toEqual([{ id: 'b-model', name: null }]);
    expect(listing.for(a).models).toBeNull();
  });

  it('asks again for the same values only when asked to', async () => {
    const listing = new ModelListing();
    const a = form('https://a.example');
    let asked = 0;
    const fetch = async () => {
      asked++;
      return { ok: true as const, models: [] };
    };
    await listing.list(a, fetch);
    await listing.list(a, fetch);
    expect(asked).toBe(1);
    await listing.list(a, fetch, { again: true });
    expect(asked).toBe(2);
  });
});

describe('matching what is typed', () => {
  const models = [
    { id: 'gpt-large', name: 'Large' },
    { id: 'gpt-small', name: null },
    { id: 'claude', name: 'Claude Model' },
  ];
  it('matches ID or name, ignoring case, and counts what matched', () => {
    expect(modelsMatching(models, '', 2)).toEqual({ shown: models.slice(0, 2), matched: null });
    expect(modelsMatching(models, 'GPT', 1)).toEqual({ shown: [models[0]], matched: 2 });
    expect(modelsMatching(models, 'model', 5).shown).toEqual([models[2]]);
  });
});
