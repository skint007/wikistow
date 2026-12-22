// Search by meaning in an app (ADR 0016): the model in its worker, the
// queue that embeds the pages, what a search finds, and the phone's page
// that runs the model. The vectors themselves, and how they are cut and
// kept, are the library's own (`meaning.ts`).
export * from './cut-from.ts';
export * from './indexer.ts';
export * from './search.ts';
export * from './worker.ts';
