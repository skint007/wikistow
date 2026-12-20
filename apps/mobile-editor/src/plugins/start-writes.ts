// A plugin's start makes its writes once a session on the phone (#1469).
// The web's runtime runs a plugin's `activate` once a session, so what it
// writes as it starts (a page made, its settings set) is written once. A
// phone page runs it again in every document that shows the plugin, and
// again in each view's own frame. So only one start of each version in the
// session makes its writes: the first home frame (`home`) to write as it
// starts, as the app decides for the version (`start.writes`); in the
// workshop, the workshop's runtime. Every other start runs, and what it
// writes as it starts is refused (`madeOnce`), without being made: a view's
// frame never asks, as the web never starts a plugin to draw a view.
import { PluginError } from '@wikistow/plugin-sdk';

/** What a plugin's frames ask that changes something: page writes and its settings. */
const WRITES = new Set([
  'pages.create',
  'pages.createFolder',
  'pages.saveDraft',
  'pages.saveDrafts',
  'pages.move',
  'pages.trash',
  'pages.relink',
  'settings.set',
  'settings.update',
]);

/** Whether `call` changes something, as a start makes it once a session. */
export const isWrite = (call: string) => WRITES.has(call);

/** A write this start doesn't make: another start of the version made the session's. */
export const madeOnce = () =>
  new PluginError(
    'unsupported',
    'Its start makes its changes once a session, where it first started, not here',
  );

/** A page or settings call of a frame's, asked of the page (`ask`). */
type Go = () => Promise<unknown>;

/**
 * The page and settings calls of one frame's start: `claim` asks, once,
 * as it first writes while it starts, whether this start makes those
 * writes (none for a view's frame). A write made as it starts that it
 * doesn't make is refused. Every page and settings call it asks after
 * that first write, as it starts or after, waits for the answer, so they
 * go in the order it asked them: a write it starts can never land after a
 * later one, a command's included. `starting`: whether its frame was in
 * its `activate` as the call came.
 */
export function startWrites(claim: (() => Promise<boolean>) | null) {
  let answer: Promise<boolean> | null = null;
  return (call: string, starting: boolean, go: Go): Promise<unknown> => {
    const write = starting && isWrite(call);
    if (write && !claim) return Promise.reject(madeOnce());
    if (write) answer ??= claim!().then((made) => made === true);
    if (!answer) return go();
    return answer.then(
      (made) => {
        if (write && !made) throw madeOnce();
        return go();
      },
      (error: unknown) => {
        // Not asked, as the plugin was turned off meanwhile: its write isn't made.
        if (write) throw error;
        return go();
      },
    );
  };
}

/** A number for each start of a plugin in this document, and the document's own, so no two in a session share one. */
export function startIds() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const document = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  let next = 0;
  return () => `${document}-${(next += 1)}`;
}
