// The AI provider's models, as Administration → Settings lists them for
// its Model field (#1376), on the web and the phone: when the form can ask
// for them, and a listing tied to the form's values it was fetched with,
// so a list or error for other values never shows, and the latest request
// is the one that counts.
import type { adminRoutes } from '@wikistow/contracts';
import type { z } from 'zod';

export type AiModel = z.output<typeof adminRoutes.AiModel>;
type ModelsBody = z.input<typeof adminRoutes.listAiModels.body>;
type ModelsAnswer = z.output<typeof adminRoutes.listAiModels.response>;

/**
 * What to ask the server for, from the form's values, or null when the
 * models can't be listed yet: a style and a base URL are needed, each
 * given or set by the server's environment (`fixed`), and a base URL typed
 * must look like one. The key is the form's, or the saved one when null.
 */
export function modelsRequest(
  form: { style: ModelsBody['style']; baseUrl: string; apiKey: string | null | undefined },
  fixed: { style: boolean; baseUrl: boolean },
): ModelsBody | null {
  const baseUrl = form.baseUrl.trim();
  if (!fixed.style && !form.style) return null;
  if (!fixed.baseUrl && baseUrl === '') return null;
  if (baseUrl !== '' && !/^https?:\/\/[^\s/]+/i.test(baseUrl)) return null;
  return { style: form.style, baseUrl: baseUrl || null, apiKey: form.apiKey };
}

/** The values a listing was fetched with, to compare with the form's now; no key given means the saved one. */
export const modelsKey = (body: ModelsBody) =>
  JSON.stringify([
    body.style ?? null,
    body.baseUrl ?? null,
    body.apiKey === undefined ? { saved: true } : body.apiKey,
  ]);

/**
 * The models whose ID or name has `typed` in it, ignoring case, at most
 * `limit` of them, and how many matched; every model while nothing is typed.
 */
export function modelsMatching(
  models: readonly AiModel[],
  typed: string,
  limit: number,
): { shown: AiModel[]; matched: number | null } {
  const needle = typed.trim().toLowerCase();
  if (needle === '') return { shown: models.slice(0, limit), matched: null };
  const found = models.filter(
    (model) =>
      model.id.toLowerCase().includes(needle) || !!model.name?.toLowerCase().includes(needle),
  );
  return { shown: found.slice(0, limit), matched: found.length };
}

/** What a listing shows for the form's values now (`ModelListing.for`). */
export type ModelsShown = {
  /** A request for these values is under way. */
  pending: boolean;
  /** The provider's models, once listed for these values. */
  models: AiModel[] | null;
  /** Why the provider's list couldn't be had, as the server says it. */
  reason: string | null;
  /** The request itself failed. */
  error: unknown;
};

const NOTHING: ModelsShown = { pending: false, models: null, reason: null, error: null };

/**
 * The provider's models, listed for one set of the form's values at a
 * time. A new request drops the list and error before it, and only the
 * latest request's answer is kept; what shows is only ever what was
 * fetched for the values the form holds now (`for`).
 */
export class ModelListing {
  #key: string | null = null;
  #shown: ModelsShown = NOTHING;
  #run = 0;
  readonly #listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  #set(key: string | null, shown: ModelsShown) {
    this.#key = key;
    this.#shown = shown;
    for (const listener of this.#listeners) listener();
  }

  /** What shows for `body`, the form's values now: nothing for any other values. */
  for(body: ModelsBody | null): ModelsShown {
    return body && this.#key === modelsKey(body) ? this.#shown : NOTHING;
  }

  /**
   * List the models for `body` with `fetch`, unless they were listed, or
   * are being listed, for the same values and this isn't asked `again`.
   */
  async list(
    body: ModelsBody,
    fetch: (body: ModelsBody) => Promise<ModelsAnswer>,
    { again = false }: { again?: boolean } = {},
  ): Promise<void> {
    const key = modelsKey(body);
    if (!again && key === this.#key) return;
    const run = ++this.#run;
    this.#set(key, { ...NOTHING, pending: true });
    let shown: ModelsShown;
    try {
      const answer = await fetch(body);
      shown = answer.ok
        ? { ...NOTHING, models: answer.models }
        : { ...NOTHING, reason: answer.reason };
    } catch (error) {
      shown = { ...NOTHING, error };
    }
    if (run === this.#run) this.#set(key, shown);
  }

  /** Forget what was listed, and any answer still to come. */
  clear() {
    this.#run++;
    this.#set(null, NOTHING);
  }
}
