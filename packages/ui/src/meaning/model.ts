import { MEANING_MODEL } from '@wikistow/client/meaning-search';

export { MEANING_MODEL };

/**
 * The embedding worker's cache of the model, its tokenizer and the
 * runtime's WebAssembly: named for the model's hash, and not starting
 * `wikistow-app-`, so a new build's service worker leaves it alone.
 */
export const MEANING_CACHE_PREFIX = 'wikistow-meaning-';
export const MEANING_CACHE = `${MEANING_CACHE_PREFIX}${MEANING_MODEL.files.model.sha256.slice(0, 16)}`;
